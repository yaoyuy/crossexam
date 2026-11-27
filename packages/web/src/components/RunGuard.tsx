import { useState } from 'react';
import { LIVE_CONFIG_STEPS } from './Bits.tsx';
import { Icon } from './Icon.tsx';
import type { LlmMode } from '../api.ts';

/**
 * 按需显示的极简模式/兜底提示条：
 * 正常离线回放未触发合成兜底时完全隐藏，避免顶栏下方多出一条常驻噪音横幅；
 * 仅在真正触发合成兜底（synthesized > 0）或联网未就绪告警时，在工作区内优雅呈现一行。
 */
export function ModeBanner(props: {
  /** 还没连上服务端时是 null */
  mode: LlmMode | null;
  /** 本场的合成兜底条数；null = 服务端还没说，不能显示成 0 */
  synthesized: number | null;
  /** 离线模式的卡带目录，只在悬停提示里露出，平时不占地方 */
  cassetteDir?: string;
  /** 联网就绪状态：缺哪个环境变量由服务端点名 */
  live?: { ready: boolean; missing: string[] };
}) {
  const mode = props.mode;
  const hasSynth = props.synthesized !== null && props.synthesized > 0;
  const liveNotReady = mode === 'live' && props.live !== undefined && !props.live.ready;
  if (!hasSynth && !liveNotReady) return null;

  const headline = hasSynth ? '离线兜底提示' : '联网未配置';
  const detail = hasSynth
    ? '当前材料未命中本地录制卡带，部分条目由本地规则确定性合成（非真实模型判断），报告与台账中逐条可查。'
    : '服务端未配置 ' + (props.live?.missing.join('、') ?? '') + '，需配置后方可直连模型。';
  const synthText = '本场含 ' + String(props.synthesized ?? 0) + ' 条合成兜底数据';

  return (
    <div
      className="mb-4 flex items-center gap-2.5 rounded-xl border border-amber-ink/20 bg-[var(--cx-warn-bg)] px-3.5 py-2 text-[12px] text-[var(--cx-warn-fg)]"
      data-shot="mode-banner"
      title={props.cassetteDir ?? ''}
    >
      <Icon name="alert" size={14} className="shrink-0" />
      <span className="shrink-0 font-medium">{headline}</span>
      <span aria-hidden="true" className="h-3 w-px shrink-0 bg-amber-ink/25" />
      <span className="min-w-0 flex-1 truncate text-ink-300" title={detail}>
        {detail}
      </span>
      {hasSynth ? (
        <span
          className="shrink-0 rounded-full bg-white/70 px-2.5 py-0.5 text-[11px] font-medium text-[var(--cx-warn-fg)]"
          data-shot="synth-note"
          title="这些条目不是模型真实产出，是本地规则顶上的兜底数据：报告与台账里逐条可查"
        >
          {synthText}
        </span>
      ) : null}
    </div>
  );
}

/**
 * 开跑前的离线预检闸门。
 */
export function PrecheckGate(props: {
  mode: LlmMode;
  message?: string;
  demoReady: boolean;
  onUseDemo: () => void;
  onRunAnyway: () => void;
  onSwitchLive: (() => void) | null;
}) {
  const [stepsOpen, setStepsOpen] = useState(false);
  const offline = props.mode === 'replay';
  const title = offline ? '离线回放：这一场没有录制卡带' : '这一场按现在的配置跑不起来';
  const fallback = offline
    ? '这台机器现在不联网，只重放仓库里录好的卡带。你这份材料没有卡带，跑下去会用「离线兜底」按提示词确定性合成：那一部分不是真实模型的判断，横幅与报告里会写明条数。想要真结果，就换演示简历，或者配一个 API Key。'
    : '服务端说这一场缺必要的配置。';
  return (
    <div
      className="rounded-2xl border border-amber-ink/25 bg-[var(--cx-warn-bg)] p-4 text-[12px] text-[var(--cx-warn-fg)]"
      data-shot="precheck-gate"
    >
      <div className="flex items-start gap-2">
        <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{title}</p>
          <p className="mt-1 leading-relaxed text-ink-300">{props.message ?? fallback}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-primary px-3 py-1 text-[12px]"
              disabled={!props.demoReady}
              onClick={props.onUseDemo}
              data-shot="gate-use-demo"
              title="换成内置演示简历并立刻跑一遍：它是唯一录过卡带的材料"
            >
              用演示简历跑一遍
            </button>
            <button
              type="button"
              className="btn px-2.5 py-1 text-[12px]"
              onClick={() => setStepsOpen(!stepsOpen)}
              data-shot="gate-live-config"
              title="用你自己的模型跑这一场：三步，五分钟内能配上"
            >
              配一个 API Key 走真实模型
            </button>
            <button
              type="button"
              className="btn btn-quiet px-2.5 py-1 text-[12px] text-ink-300"
              onClick={props.onRunAnyway}
              data-shot="gate-run-anyway"
              title="知道这一场会用离线兜底合成，仍然要跑：预检只是一次快速判断，判错了不该把你锁在原地"
            >
              仍然跑这一场（走离线兜底）
            </button>
          </div>
          {stepsOpen ? (
            <div className="mt-2.5 rounded-lg border border-[var(--cx-hair)] bg-[var(--cx-surface)] p-2.5 text-ink-300" data-shot="gate-live-steps">
              <p className="text-[11.5px] text-ink-400">配好之后这一场就真调模型；README 的「想联网跑真实模型」一节是同一套步骤。</p>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-[11.5px]">
                {LIVE_CONFIG_STEPS.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {props.onSwitchLive === null ? (
                <p className="mt-1.5 text-[11px] text-ink-400">服务端还没读到 Key：重启 npm run dev 之后这个按钮才会出现。</p>
              ) : (
                <button
                  type="button"
                  className="btn mt-2 px-2.5 py-1 text-[12px]"
                  onClick={props.onSwitchLive}
                  data-shot="gate-switch-live"
                >
                  已经配好了，切到联网直连
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
