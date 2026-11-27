import { useState } from 'react';
import { LIVE_CONFIG_STEPS } from './Bits.tsx';
import { Icon } from './Icon.tsx';
import type { LlmMode } from '../api.ts';

/**
 * 顶部单行模式状态条：轻巧精致，永远说清两件事——这一场怎么跑、里面有没有合成数据。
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
  const offline = mode === 'replay';
  const headline =
    mode === null
      ? '连接服务中'
      : offline
        ? '离线回放'
        : mode === 'record'
          ? '联网录制'
          : '联网直连';
  const detail =
    mode === null
      ? '正在读取服务端的运行模式与卡带目录…'
      : offline
        ? '不联网、免 API Key，重放内置演示卡带；自建简历走离线兜底合成（非真实模型判断）。'
        : mode === 'record'
          ? '真调模型并存成新卡带，下次可离线原样重演。'
          : props.live !== undefined && !props.live.ready
            ? '服务端未配置 ' + props.live.missing.join('、') + '，需配置后方可直连模型。'
            : '真调模型运行，调用次数与 token 实时计入顶栏。';
  const dotTone =
    mode === null
      ? 'bg-ink-500'
      : offline
        ? 'bg-mint-500'
        : props.live !== undefined && !props.live.ready
          ? 'bg-amber-ink'
          : 'bg-ember-500';
  const textTone =
    mode === null
      ? 'text-ink-400'
      : offline
        ? 'text-mint-400'
        : props.live !== undefined && !props.live.ready
          ? 'text-amber-ink'
          : 'text-ember-400';

  const synthText =
    props.synthesized === null
      ? '合成数据：未标注'
      : props.synthesized > 0
        ? '本场含 ' + String(props.synthesized) + ' 条合成兜底数据'
        : '无合成兜底数据';
  const synthTone =
    props.synthesized === null
      ? 'text-ink-400'
      : props.synthesized > 0
        ? 'border-amber-ink/35 bg-amber-ink/10 text-amber-ink'
        : 'border-mint-500/30 bg-mint-500/8 text-mint-400';
  const synthTitle =
    props.synthesized === null
      ? '这一版服务端还没有回报合成条数：界面不替它保证「全是模型真实产出」'
      : props.synthesized > 0
        ? '这些条目不是模型真实产出，是本地规则顶上的兜底数据：报告与台账里逐条可查'
        : '服务端回报这一场没有用到合成兜底数据';

  return (
    <div
      className="flex min-h-[34px] shrink-0 items-center gap-3 border-b border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] px-5 py-1 text-[11.5px]"
      data-shot="mode-banner"
      title={props.cassetteDir ?? ''}
    >
      <span className={'inline-flex shrink-0 items-center gap-1.5 font-medium ' + textTone}>
        <span aria-hidden="true" className={'h-1.5 w-1.5 rounded-full ' + dotTone} />
        {headline}
      </span>
      <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--cx-hair-strong)]" />
      <span className="min-w-0 flex-1 truncate text-ink-400" title={detail}>
        {detail}
      </span>
      {mode === null ? null : (
        <span className={'chip shrink-0 py-0 text-[11px] ' + synthTone} data-shot="synth-note" title={synthTitle}>
          {synthText}
        </span>
      )}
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
