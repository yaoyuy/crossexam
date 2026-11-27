import { inflateRawSync } from 'node:zlib';

/**
 * 只读的 ZIP 解析：够读 .docx 就行。
 *
 * 为什么不引一个 zip 库：这里要处理的是「用户拖进来的一份 Word 文档」，
 * 需要的只是「按名字取一个条目」（.docx 里我们只关心 word/document.xml），
 * 而 zip 的中央目录格式二十年没变过。为一个函数引一棵依赖树，会让
 * 「npm install 之后就能跑」这条承诺多一个可能失败的点。
 *
 * 支持：store（0）与 deflate（8）两种方法、中央目录定位、UTF-8 文件名。
 * 不支持：Zip64（.docx 不会到 4 GB）、加密、跨卷。
 */

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export const MAX_ZIP_ENTRIES = 500;
export const MAX_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;

export class ZipError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export function looksLikeZip(buffer: Uint8Array): boolean {
  return buffer.length > 4 && readU32(buffer, 0) === SIG_LOCAL;
}

function readU16(buffer: Uint8Array, offset: number): number {
  return buffer[offset]! | (buffer[offset + 1]! << 8);
}

function readU32(buffer: Uint8Array, offset: number): number {
  return (
    (buffer[offset]! | (buffer[offset + 1]! << 8) | (buffer[offset + 2]! << 16)) +
    buffer[offset + 3]! * 0x1000000
  );
}

function findEocd(buffer: Uint8Array): number {
  const min = Math.max(0, buffer.length - 66_000);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (readU32(buffer, i) === SIG_EOCD) return i;
  }
  throw new ZipError('zip-no-eocd', '这个文件不像是 zip 容器（找不到中央目录）');
}

interface CentralEntryMeta {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function parseCentralDirectory(buffer: Uint8Array): CentralEntryMeta[] {
  const eocd = findEocd(buffer);
  const count = readU16(buffer, eocd + 10);
  if (count > MAX_ZIP_ENTRIES) {
    throw new ZipError(
      'zip-too-many-entries',
      '压缩包条目数过多（' + String(count) + ' 个，上限 ' + String(MAX_ZIP_ENTRIES) + ' 个），已拒绝读取。',
    );
  }
  let cursor = readU32(buffer, eocd + 16);
  if (count > 0 && (cursor >= buffer.length || cursor > eocd)) {
    throw new ZipError('zip-bad-central', 'zip 中央目录偏移越界');
  }
  const metas: CentralEntryMeta[] = [];

  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || readU32(buffer, cursor) !== SIG_CENTRAL) {
      throw new ZipError('zip-bad-central', 'zip 中央目录读到一半坏了');
    }
    const method = readU16(buffer, cursor + 10);
    const compressedSize = readU32(buffer, cursor + 20);
    const uncompressedSize = readU32(buffer, cursor + 24);
    const nameLength = readU16(buffer, cursor + 28);
    const extraLength = readU16(buffer, cursor + 30);
    const commentLength = readU16(buffer, cursor + 32);
    const localOffset = readU32(buffer, cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    const nextCursor = nameEnd + extraLength + commentLength;
    if (nameEnd > buffer.length || nextCursor > buffer.length || nextCursor <= cursor) {
      throw new ZipError('zip-bad-central', 'zip 中央目录条目偏移越界');
    }
    const name = new TextDecoder('utf-8').decode(buffer.subarray(cursor + 46, nameEnd));
    cursor = nextCursor;

    if (name.endsWith('/')) continue;
    metas.push({ name, method, compressedSize, uncompressedSize, localOffset });
  }

  return metas;
}

function isBufferTooLargeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (code === 'ERR_BUFFER_TOO_LARGE') return true;
  return err.message.includes('maxOutputLength') || err.message.includes('Cannot create a Buffer larger than');
}

function extractEntry(buffer: Uint8Array, meta: CentralEntryMeta): Uint8Array {
  const { name, method, compressedSize, uncompressedSize, localOffset } = meta;
  if (localOffset + 30 > buffer.length || readU32(buffer, localOffset) !== SIG_LOCAL) {
    throw new ZipError('zip-bad-local', '条目 ' + name + ' 的本地头对不上或越界');
  }
  const localNameLength = readU16(buffer, localOffset + 26);
  const localExtraLength = readU16(buffer, localOffset + 28);
  const start = localOffset + 30 + localNameLength + localExtraLength;
  const end = start + compressedSize;
  if (start < localOffset + 30 || end < start || end > buffer.length) {
    throw new ZipError('zip-bad-local', '条目 ' + name + ' 的压缩数据区间越界');
  }
  if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
    throw new ZipError(
      'zip-too-large',
      '条目 ' + name + ' 声明的解压大小超过 10 MB 上限，疑似异常压缩包，已拒绝读取。',
    );
  }
  const raw = buffer.subarray(start, end);
  if (method === 0) {
    if (raw.byteLength > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new ZipError('zip-too-large', '条目 ' + name + ' 超过 10 MB 上限，已拒绝读取。');
    }
    return raw;
  }
  if (method === 8) {
    try {
      return new Uint8Array(inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED_BYTES }));
    } catch (err) {
      if (isBufferTooLargeError(err)) {
        throw new ZipError(
          'zip-too-large',
          '条目 ' + name + ' 解压后超过 10 MB 上限，疑似异常压缩包，已拒绝读取。',
        );
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new ZipError('zip-bad-deflate', '条目 ' + name + ' 解压失败：' + detail);
    }
  }
  throw new ZipError('zip-method', '不认识的压缩方法：' + String(method));
}

export function readZip(buffer: Uint8Array): ZipEntry[] {
  const metas = parseCentralDirectory(buffer);
  return metas.map((meta) => ({ name: meta.name, data: extractEntry(buffer, meta) }));
}

export function readZipEntry(buffer: Uint8Array, name: string): Uint8Array | null {
  const metas = parseCentralDirectory(buffer);
  for (const meta of metas) {
    if (meta.name === name) return extractEntry(buffer, meta);
  }
  return null;
}
