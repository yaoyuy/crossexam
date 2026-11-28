import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { PRIVACY_NOTE } from '../help.ts';
import type { HealthInfo, LlmMode } from '../api.ts';
import { Badge, Pane } from './Bits.tsx';
import { Icon } from './Icon.tsx';
import { THEME_LABEL } from '../theme.ts';
import type { Theme } from '../theme.ts';

interface BackupRestoreIssue {
  path?: string;
  message?: string;
}

interface BackupRestoreResponse {
  ok?: boolean;
  restoredAt?: string;
  restored?: {
    favorites?: boolean;
    companies?: boolean;
    weaknesses?: boolean;
    customBank?: boolean;
  };
  error?: string;
  issues?: BackupRestoreIssue[];
}

interface BackupNotice {
  kind: 'success' | 'error';
  title: string;
  detail: string;
  issues?: string[];
}

function formatBackupStamp(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return iso ?? '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  );
}

function buildBackupFilename(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    'crossexam-backup-' +
    String(safe.getFullYear()) +
    pad(safe.getMonth() + 1) +
    pad(safe.getDate()) +
    '-' +
    pad(safe.getHours()) +
    pad(safe.getMinutes()) +
    '.json'
  );
}

const MODE_NAME: Record<LlmMode, string> = {
  replay: '离线回放（replay）',
  live: '联网直连（live）',
  record: '联网录制（record）',
};

/**
 * 设置页：只管「全局偏好」与「这台机器上的事」。
 *
 * 追问强度、改写风格、运行模式这些是逐场选择（它们决定这一场怎么跑、进契约指纹），
 * 刻意不放在这里——同一个开关出现在两页，迟早会有两套说法。
 */
export function SettingsPage(props: {
  theme: Theme;
  onToggleTheme: () => void;
  onOpenHelp: () => void;
  onOpenWizard: () => void;
  health: HealthInfo | null;
  runMode?: LlmMode;
  onOpenProvider?: () => void;
  onBackupRestored?: () => void;
}) {
  const health = props.health;
  const activeMode = props.runMode ?? health?.mode ?? 'replay';
  const liveReady = health?.live?.ready === true;
  const missingEnv = health?.live?.missing ?? [];
  const cassetteReady = health !== null && health.cassetteDir.trim().length > 0;
  const [backupBusy, setBackupBusy] = useState<'export' | 'restore' | null>(null);
  const [backupNotice, setBackupNotice] = useState<BackupNotice | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportBackup = async () => {
    setBackupBusy('export');
    setBackupNotice(null);
    try {
      const response = await fetch('/api/backup/snapshot', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        let serverMessage = '导出失败（HTTP ' + String(response.status) + '）';
        try {
          const errJson = (await response.json()) as { error?: unknown };
          if (typeof errJson.error === 'string' && errJson.error.trim().length > 0) {
            serverMessage = errJson.error;
          }
        } catch {
          // 忽略非 JSON 错误体
        }
        setBackupNotice({
          kind: 'error',
          title: '全量备份导出失败',
          detail: serverMessage + '，请确认本地服务处于运行状态后重试。',
        });
        return;
      }

      const snapshot = (await response.json()) as {
        exportedAt?: string;
        recentSessions?: unknown[];
      };
      const filename = buildBackupFilename(snapshot.exportedAt);
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        URL.revokeObjectURL(url);
      }

      const sessionTotal = Array.isArray(snapshot.recentSessions) ? snapshot.recentSessions.length : 0;
      setBackupNotice({
        kind: 'success',
        title: '全量备份已导出：' + filename,
        detail:
          '导出时间 ' +
          formatBackupStamp(snapshot.exportedAt) +
          '，已打包收藏夹、目标公司看板、错题本、自定义题库与最近 ' +
          String(sessionTotal) +
          ' 条质询场次摘要。',
      });
    } catch (error) {
      setBackupNotice({
        kind: 'error',
        title: '无法连接本地备份服务',
        detail:
          (error instanceof Error && error.message.trim().length > 0
            ? error.message + '；'
            : '') + '请确认 CrossExam 本地服务已启动后重试。',
      });
    } finally {
      setBackupBusy(null);
    }
  };

  const handleRestoreFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (file === null) return;

    setBackupBusy('restore');
    setBackupNotice(null);

    let parsedPayload: unknown;
    try {
      const rawText = await file.text();
      parsedPayload = JSON.parse(rawText);
    } catch {
      setBackupBusy(null);
      setBackupNotice({
        kind: 'error',
        title: '备份文件解析失败',
        detail: '「' + file.name + '」不是合法的 JSON 文件，请选择通过 CrossExam 导出的 .json 备份文件。',
      });
      return;
    }

    if (typeof parsedPayload !== 'object' || parsedPayload === null || Array.isArray(parsedPayload)) {
      setBackupBusy(null);
      setBackupNotice({
        kind: 'error',
        title: '备份数据结构无效',
        detail: '备份 JSON 顶层必须是对象格式，请确认未误选其他配置文件。',
      });
      return;
    }

    try {
      const response = await fetch('/api/backup/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(parsedPayload),
      });

      let body: BackupRestoreResponse = {};
      try {
        body = (await response.json()) as BackupRestoreResponse;
      } catch {
        // 忽略非 JSON 响应体
      }

      if (!response.ok) {
        const issueList = Array.isArray(body.issues)
          ? body.issues
              .map((issue) => {
                const pathPart = typeof issue.path === 'string' && issue.path.length > 0 ? issue.path + ': ' : '';
                const msgPart = typeof issue.message === 'string' ? issue.message : '字段格式不符合要求';
                return pathPart + msgPart;
              })
              .slice(0, 6)
          : [];
        setBackupNotice({
          kind: 'error',
          title: '备份恢复未通过校验',
          detail:
            typeof body.error === 'string' && body.error.trim().length > 0
              ? body.error
              : '服务端拒绝了该备份文件（HTTP ' + String(response.status) + '），现有本地数据未被改动。',
          ...(issueList.length > 0 ? { issues: issueList } : {}),
        });
        return;
      }

      const restoredLabels: string[] = [];
      if (body.restored?.favorites) restoredLabels.push('收藏夹');
      if (body.restored?.companies) restoredLabels.push('目标公司与批量 JD');
      if (body.restored?.weaknesses) restoredLabels.push('错题本与薄弱闯关');
      if (body.restored?.customBank) restoredLabels.push('自定义题库');

      setBackupNotice({
        kind: 'success',
        title: '本地备份恢复完成',
        detail:
          '已从「' +
          file.name +
          '」恢复' +
          (restoredLabels.length > 0 ? '：' + restoredLabels.join('、') : '（备份文件中未包含可覆盖模块）') +
          ' · 恢复时间 ' +
          formatBackupStamp(body.restoredAt) +
          '。',
      });
      props.onBackupRestored?.();
    } catch (error) {
      setBackupNotice({
        kind: 'error',
        title: '恢复请求发送失败',
        detail:
          (error instanceof Error && error.message.trim().length > 0
            ? error.message + '；'
            : '') + '本地数据库保持原状，请检查本地服务状态后重试。',
      });
    } finally {
      setBackupBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-shot="settings-page">
      <Pane title="外观" dataShot="settings-theme-pane">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn px-3 py-1.5 text-[12.5px]"
            onClick={props.onToggleTheme}
            data-shot="settings-theme"
          >
            配色：{THEME_LABEL[props.theme]}
          </button>
          <span className="text-[11.5px] text-ink-400">深浅两套用的是同一套颜色变量，切换会记住。</span>
        </div>
      </Pane>

      <Pane
        title="系统复现自检台"
        subtitle="实时核验运行模式、本地卡带、多模型接口与安全边界"
        dataShot="settings-repro"
      >
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-ink-400">当前运行模式</span>
              <Badge tone={activeMode === 'replay' ? 'solid' : 'sky'}>
                {health === null ? '未连接' : activeMode}
              </Badge>
            </div>
            <p className="mt-1.5 text-[12.5px] font-medium text-ink-100">
              {health?.modeLabels?.[activeMode] ?? MODE_NAME[activeMode]}
            </p>
            <p className="mt-1 font-mono text-[10.5px] text-ink-400">
              默认模型：{health?.model ?? '—'}
            </p>
          </div>

          <div className="rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-ink-400">卡带复现状态</span>
              <Badge tone={cassetteReady ? 'solid' : 'warn'}>
                {cassetteReady ? '已就绪' : '待检测'}
              </Badge>
            </div>
            <p className="mt-1.5 truncate font-mono text-[11px] text-ink-200" title={health?.cassetteDir ?? ''}>
              {health?.cassetteDir ?? '未连接本地服务'}
            </p>
            <p className="mt-1 text-[11px] text-ink-400">零 Key 离线回放，确保评委机 100% 复现</p>
          </div>

          <div className="rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-ink-400">多模型接口状态</span>
              <Badge tone={liveReady ? 'solid' : 'warn'}>
                {liveReady ? '联网就绪' : '仅离线'}
              </Badge>
            </div>
            <p className="mt-1.5 text-[12px] text-ink-200">
              {liveReady
                ? '环境变量或运行期内存接口已配置'
                : missingEnv.length > 0
                  ? '缺少：' + missingEnv.join('、')
                  : '未配置联网 Key，可按需导入多模型端点'}
            </p>
            {props.onOpenProvider === undefined ? null : (
              <button
                type="button"
                className="btn mt-2 px-2.5 py-1 text-[11.5px]"
                onClick={props.onOpenProvider}
                data-shot="settings-open-provider"
              >
                <Icon name="layers" size={12} />
                前往配置多模型接口
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] px-3 py-2.5">
          <p className="text-[11px] font-semibold text-ink-400">本地安全边界清单</p>
          <ul className="mt-1.5 grid gap-1 text-[11.5px] text-ink-300 sm:grid-cols-2">
            <li className="flex items-center gap-1.5">
              <Icon name="check" size={12} className="text-mint-400" />
              简历与会话记录仅落本地 SQLite，绝不上传第三方云端
            </li>
            <li className="flex items-center gap-1.5">
              <Icon name="check" size={12} className="text-mint-400" />
              PDF / Word 文档在内存内解析，原文件字节不落盘
            </li>
            <li className="flex items-center gap-1.5">
              <Icon name="check" size={12} className="text-mint-400" />
              多模型 API Key 仅驻留进程内存，不写入仓库或 .env
            </li>
            <li className="flex items-center gap-1.5">
              <Icon name="check" size={12} className="text-mint-400" />
              所有模型输出经 Zod Schema + 原文锚点强校验入库
            </li>
          </ul>
        </div>
      </Pane>

      <Pane title="上手" dataShot="settings-help-pane">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn px-3 py-1.5 text-[12.5px]"
            onClick={props.onOpenWizard}
            data-shot="settings-wizard"
          >
            走一遍新手向导
          </button>
          <button
            type="button"
            className="btn px-3 py-1.5 text-[12.5px]"
            onClick={props.onOpenHelp}
            data-shot="settings-help"
          >
            打开教程与常见问题
          </button>
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-400">
          向导只在第一次打开时自动出现一次；教程随时可查，里面还有三种运行模式的对照表。
        </p>
      </Pane>

      <Pane
        title="本地数据备份与恢复"
        subtitle="将收藏、目标公司看板、错题本与自定义题库打包为单份 JSON，支持随时原位恢复"
        dataShot="settings-backup"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="btn-primary px-3.5 py-1.5 text-[12.5px]"
            onClick={() => void handleExportBackup()}
            disabled={backupBusy !== null}
            data-shot="settings-backup-export"
          >
            <Icon name="download" size={14} />
            {backupBusy === 'export' ? '正在导出备份…' : '一键导出全量备份 JSON'}
          </button>
          <button
            type="button"
            className="btn px-3.5 py-1.5 text-[12.5px]"
            onClick={() => restoreInputRef.current?.click()}
            disabled={backupBusy !== null}
            data-shot="settings-backup-restore"
          >
            <Icon name="file" size={14} />
            {backupBusy === 'restore' ? '正在校验并恢复…' : '从备份 JSON 恢复'}
          </button>
          <input
            ref={restoreInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="选择备份 JSON 文件"
            data-shot="settings-backup-file"
            onChange={(event) => void handleRestoreFileChange(event)}
          />
          <span className="text-[11.5px] text-ink-400">
            全程仅在本机 SQLite 读写，支持事务级回滚。
          </span>
        </div>

        {backupNotice !== null && backupNotice.kind === 'success' ? (
          <div
            role="status"
            aria-live="polite"
            data-shot="settings-backup-success"
            className="mt-3 flex items-start justify-between gap-3 rounded-[10px] border border-[var(--cx-ok-border,var(--cx-hair))] bg-[var(--cx-ok-bg)] px-3.5 py-2.5 text-[12px] text-[var(--cx-ok-fg)]"
          >
            <div className="flex min-w-0 items-start gap-2">
              <Icon name="check" size={15} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold">{backupNotice.title}</p>
                <p className="mt-0.5 text-[11.5px] leading-relaxed opacity-90">{backupNotice.detail}</p>
              </div>
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] opacity-80 transition-opacity hover:opacity-100"
              onClick={() => setBackupNotice(null)}
              aria-label="关闭提示"
            >
              关闭
            </button>
          </div>
        ) : null}

        {backupNotice !== null && backupNotice.kind === 'error' ? (
          <div
            role="alert"
            data-shot="settings-backup-error"
            className="mt-3 rounded-[10px] border border-[var(--cx-err-border,var(--cx-hair))] bg-[var(--cx-err-bg,var(--cx-surface-subtle))] px-3.5 py-3 text-[12px] text-[var(--cx-err-fg,var(--cx-ink-100))]"
          >
            <div className="flex items-start gap-2">
              <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{backupNotice.title}</p>
                <p className="mt-0.5 text-[11.5px] leading-relaxed opacity-90">{backupNotice.detail}</p>
                {backupNotice.issues !== undefined && backupNotice.issues.length > 0 ? (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 font-mono text-[11px] opacity-85">
                    {backupNotice.issues.map((item, idx) => (
                      <li key={String(idx)}>{item}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn px-2.5 py-1 text-[11.5px]"
                    onClick={() => restoreInputRef.current?.click()}
                  >
                    重新选择备份文件
                  </button>
                  <button
                    type="button"
                    className="btn px-2.5 py-1 text-[11.5px]"
                    onClick={() => void handleExportBackup()}
                  >
                    重新导出当前快照
                  </button>
                  <button
                    type="button"
                    className="rounded-md px-2 py-1 text-[11.5px] opacity-80 transition-opacity hover:opacity-100"
                    onClick={() => setBackupNotice(null)}
                  >
                    忽略
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </Pane>

      <Pane title="隐私与数据" dataShot="settings-privacy">
        <p className="text-[12px] leading-relaxed text-ink-300">{PRIVACY_NOTE}</p>
        <ul className="mt-2 flex flex-col gap-1 text-[11.5px] text-ink-400">
          <li>数据库：仓库根目录 data/crossexam.db（SQLite，单文件，删掉就等于清空历史）。</li>
          <li>
            卡带目录：
            <span className="font-mono text-[11px] text-ink-300">
              {props.health?.cassetteDir ?? '（还没连上本地服务）'}
            </span>
          </li>
          <li>上传的 PDF / Word 只在本机解析，字节不落盘、不发出去。</li>
        </ul>
      </Pane>

      <Pane title="启动与桌面" dataShot="settings-launch">
        <ul className="flex flex-col gap-1 text-[11.5px] leading-relaxed text-ink-400">
          <li>双击「启动.cmd」即可：它会检查 Node、装依赖、构建界面、起服务，然后开一个没有地址栏的应用窗口。</li>
          <li>「装个快捷方式.cmd」会在桌面放一个「质询室 CrossExam」图标，以后从图标进。</li>
          <li>服务与窗口是两件事：关掉那个黑色命令行窗口就等于关掉服务，页面会连不上。</li>
          <li>换端口：启动前设环境变量 CROSSEXAM_PORT，默认 8787。</li>
        </ul>
      </Pane>

      <Pane title="无障碍现状（如实说明）" dataShot="settings-a11y">
        <p className="text-[11.5px] leading-relaxed text-ink-400">
          界面使用语义化标签、aria 属性与可见焦点环；所有弹层（新手向导、教程、成长档案、面试官工作室）均通过
          <span className="mx-1 font-mono text-[11px] text-ink-300">useModal</span>
          实现了栈式焦点陷阱（Tab / Shift+Tab 循环）、Escape 关闭与关闭后焦点归还至触发元素。
          尚未完成读屏器（NVDA / VoiceOver）逐屏语音核对，仍列在待完善清单中。
        </p>
      </Pane>
    </div>
  );
}
