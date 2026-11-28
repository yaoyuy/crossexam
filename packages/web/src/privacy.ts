export interface PrivacyMaskResult {
  masked: string;
  count: number;
  phones: number;
  emails: number;
  ids: number;
}

/**
 * 纯前端内存级简历隐私脱敏：
 * 将手机号、邮箱、18 位身份证号替换为确定性占位符（[手机1] / [邮箱1] / [证件1]），
 * 同一个敏感串在文中重复出现时复用同一编号，不落盘、不发网络请求。
 */
export function maskResumePrivacy(text: string): PrivacyMaskResult {
  const phoneMap = new Map<string, string>();
  const emailMap = new Map<string, string>();
  const idMap = new Map<string, string>();

  // 1. 18 位身份证号（先于手机号替换，避免 18 位数字中段被误匹配为 11 位手机号）
  let out = text.replace(/(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/g, (match) => {
    const key = match.toUpperCase();
    let tag = idMap.get(key);
    if (tag === undefined) {
      tag = '[证件' + String(idMap.size + 1) + ']';
      idMap.set(key, tag);
    }
    return tag;
  });

  // 2. 邮箱地址
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) => {
    const key = match.toLowerCase();
    let tag = emailMap.get(key);
    if (tag === undefined) {
      tag = '[邮箱' + String(emailMap.size + 1) + ']';
      emailMap.set(key, tag);
    }
    return tag;
  });

  // 3. 中国大陆 11 位手机号（支持 +86 / 86- 前缀或裸号）
  out = out.replace(/(?<!\d)(?:\+?86[-\s]?)?(1[3-9]\d{9})(?!\d)/g, (_full, num: string) => {
    let tag = phoneMap.get(num);
    if (tag === undefined) {
      tag = '[手机' + String(phoneMap.size + 1) + ']';
      phoneMap.set(num, tag);
    }
    return tag;
  });

  return {
    masked: out,
    count: phoneMap.size + emailMap.size + idMap.size,
    phones: phoneMap.size,
    emails: emailMap.size,
    ids: idMap.size,
  };
}
