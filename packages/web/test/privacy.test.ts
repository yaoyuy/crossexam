import { describe, expect, it } from 'vitest';
import { maskResumePrivacy } from '../src/privacy.ts';

describe('maskResumePrivacy', () => {
  it('将手机号、邮箱与 18 位身份证号替换为确定性占位符并统计数量', () => {
    const raw =
      '姓名：张三\n手机：13812345678（备用 +86-13812345678 / 15900001111）\n邮箱：zhangsan@example.com\n身份证：11010119990101123X';
    const res = maskResumePrivacy(raw);
    expect(res.phones).toBe(2);
    expect(res.emails).toBe(1);
    expect(res.ids).toBe(1);
    expect(res.count).toBe(4);
    expect(res.masked).toContain('[手机1]');
    expect(res.masked).toContain('[手机2]');
    expect(res.masked).toContain('[邮箱1]');
    expect(res.masked).toContain('[证件1]');
    expect(res.masked).not.toContain('13812345678');
    expect(res.masked).not.toContain('zhangsan@example.com');
    expect(res.masked).not.toContain('11010119990101123X');
  });

  it('无敏感信息时原样返回且 count 为 0', () => {
    const raw = '负责核心订单服务重构，接口 P99 延迟从 180ms 降至 45ms。';
    const res = maskResumePrivacy(raw);
    expect(res.count).toBe(0);
    expect(res.masked).toBe(raw);
  });
});
