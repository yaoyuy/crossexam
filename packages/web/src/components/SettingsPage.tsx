import { PRIVACY_NOTE } from '../help.ts';
import type { HealthInfo, LlmMode } from '../api.ts';
import { Badge, Pane } from './Bits.tsx';
import { Icon } from './Icon.tsx';
import { THEME_LABEL } from '../theme.ts';
import type { Theme } from '../theme.ts';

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
}) {
  const health = props.health;
  const activeMode = props.runMode ?? health?.mode ?? 'replay';
  const liveReady = health?.live?.ready === true;
  const missingEnv = health?.live?.missing ?? [];
  const cassetteReady = health !== null && health.cassetteDir.trim().length > 0;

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
