/**
 * 多模型 OpenAI 兼容 Provider 预设与纯内存运行时配置。
 *
 * 设计红线：
 *   1. 默认保持零费用离线回放模式，绝不因存在预设而主动发起网络请求；
 *   2. 用户在界面临时导入的端点与 API Key 只存放在进程内存（runtimeConfig），
 *      绝不写入磁盘或 SQLite，进程重启即清空；
 *   3. 返回给前端的状态永远经过脱敏：只给 hasApiKey 与脱敏前缀，绝不回传明文 Key。
 */

export type ProviderId = 'deepseek' | 'qwen' | 'glm' | 'kimi' | 'ollama' | 'vllm' | 'custom';

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  description: string;
  baseUrl: string;
  defaultModel: string;
  models: readonly string[];
  /** 本地部署（如 Ollama / vLLM）可免 API Key */
  requiresApiKey: boolean;
  /** 本地零 API 费用标记 */
  zeroCost: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek 官方 OpenAI 兼容接口，支持 deepseek-chat 与思考模型 deepseek-reasoner。',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    requiresApiKey: true,
    zeroCost: false,
  },
  {
    id: 'qwen',
    name: '通义千问（DashScope）',
    description: '阿里云百炼 DashScope OpenAI 兼容模式，适合中文简历与多轮质询。',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwq-32b'],
    requiresApiKey: true,
    zeroCost: false,
  },
  {
    id: 'glm',
    name: '智谱 BigModel（GLM）',
    description: '智谱开放平台 OpenAI 兼容接口，支持 GLM-4 系列模型。',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-4-flash', 'glm-4-air'],
    requiresApiKey: true,
    zeroCost: false,
  },
  {
    id: 'kimi',
    name: 'Moonshot（Kimi）',
    description: '月之暗面 Moonshot OpenAI 兼容接口，长文本简历解析友好。',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview'],
    requiresApiKey: true,
    zeroCost: false,
  },
  {
    id: 'ollama',
    name: 'Ollama（本地零费用）',
    description: '本机 Ollama OpenAI 兼容端点，无需 API Key，数据不出本机、全程零费用。',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    models: ['qwen2.5:7b', 'deepseek-r1:8b', 'llama3.1:8b'],
    requiresApiKey: false,
    zeroCost: true,
  },
  {
    id: 'vllm',
    name: 'vLLM（私有化部署）',
    description: '内网或本机 vLLM OpenAI 兼容推理服务，默认免 Key 或支持自配令牌。',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    models: ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B'],
    requiresApiKey: false,
    zeroCost: true,
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容端点',
    description: '接入任意兼容 /chat/completions 协议的第三方网关或自建服务。',
    baseUrl: '',
    defaultModel: '',
    models: [],
    requiresApiKey: false,
    zeroCost: false,
  },
];

export interface RuntimeLlmConfig {
  providerId: ProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: string;
}

export interface RuntimeLlmConfigInput {
  providerId?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface EffectiveLlmConfig {
  source: 'runtime' | 'env' | 'none';
  providerId: ProviderId | null;
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: string | null;
}

export interface PublicLlmConfigStatus {
  source: 'runtime' | 'env' | 'none';
  providerId: ProviderId | null;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyPrefix: string;
  requiresApiKey: boolean;
  ready: boolean;
  missing: string[];
  updatedAt: string | null;
}

const PRESET_IDS = new Set<string>(PROVIDER_PRESETS.map((item) => item.id));

/** 仅存于进程内存，绝不落盘或写 SQLite。 */
let runtimeConfig: RuntimeLlmConfig | null = null;

export function isProviderId(value: string): value is ProviderId {
  return PRESET_IDS.has(value);
}

export function providerPresetById(id: string): ProviderPreset | null {
  const normalized = id.trim().toLowerCase();
  for (const preset of PROVIDER_PRESETS) {
    if (preset.id === normalized) return preset;
  }
  return null;
}

/** 校验是否为合法的 http:// 或 https:// URL。 */
export function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === '') return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname !== '';
  } catch {
    return false;
  }
}

function isLocalhostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * 判断端点是否允许免 API Key：
 * Ollama / vLLM 预设，或指向本机回环地址（127.0.0.1 / localhost / [::1]）的端点均允许免 Key。
 */
export function allowsKeylessEndpoint(baseUrl: string, providerId?: string | null): boolean {
  const preset = typeof providerId === 'string' ? providerPresetById(providerId) : null;
  if (preset !== null && (preset.id === 'ollama' || preset.id === 'vllm')) return true;
  if (baseUrl.trim() !== '' && isLocalhostUrl(baseUrl)) return true;
  return false;
}

/**
 * 脱敏 API Key：仅保留极短前缀加星号，绝不回传明文或完整片段。
 */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed === '') return '';
  if (trimmed.length <= 6) return trimmed.slice(0, 2) + '****';
  return trimmed.slice(0, 4) + '****';
}

function inferProviderId(baseUrl: string): ProviderId | null {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  if (normalized === '') return null;
  for (const preset of PROVIDER_PRESETS) {
    if (preset.baseUrl === '') continue;
    if (preset.baseUrl.replace(/\/+$/, '').toLowerCase() === normalized) return preset.id;
  }
  return 'custom';
}

export function getRuntimeLlmConfig(): RuntimeLlmConfig | null {
  return runtimeConfig === null ? null : { ...runtimeConfig };
}

export function setRuntimeLlmConfig(input: RuntimeLlmConfigInput): RuntimeLlmConfig {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
  if (!isValidHttpUrl(baseUrl)) {
    throw new Error('baseUrl 必须是合法的 http:// 或 https:// 地址。');
  }
  const model = input.model.trim();
  if (model === '') {
    throw new Error('model 不能为空，请填写或选择一个模型名称。');
  }

  const rawProvider = typeof input.providerId === 'string' ? input.providerId.trim().toLowerCase() : '';
  const providerId: ProviderId = isProviderId(rawProvider) ? rawProvider : (inferProviderId(baseUrl) ?? 'custom');
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';

  runtimeConfig = {
    providerId,
    baseUrl,
    model,
    apiKey,
    updatedAt: new Date().toISOString(),
  };
  return { ...runtimeConfig };
}

export function clearRuntimeLlmConfig(): void {
  runtimeConfig = null;
}

/**
 * 计算当前生效配置：优先进程内存临时配置，未设置时回退 .env 环境变量。
 */
export function effectiveLlmConfig(env: Record<string, string | undefined> = process.env): EffectiveLlmConfig {
  if (runtimeConfig !== null) {
    return {
      source: 'runtime',
      providerId: runtimeConfig.providerId,
      baseUrl: runtimeConfig.baseUrl,
      model: runtimeConfig.model,
      apiKey: runtimeConfig.apiKey,
      updatedAt: runtimeConfig.updatedAt,
    };
  }

  const baseUrl = (env['LLM_BASE_URL'] ?? '').trim().replace(/\/+$/, '');
  const apiKey = (env['LLM_API_KEY'] ?? '').trim();
  const model = (env['LLM_MODEL'] ?? '').trim();
  if (baseUrl === '' && apiKey === '' && model === '') {
    return {
      source: 'none',
      providerId: null,
      baseUrl: '',
      model: '',
      apiKey: '',
      updatedAt: null,
    };
  }

  return {
    source: 'env',
    providerId: inferProviderId(baseUrl),
    baseUrl,
    model,
    apiKey,
    updatedAt: null,
  };
}

/**
 * 返回给前端展示的配置状态（严格脱敏，绝不含明文 Key）。
 */
export function publicLlmConfigStatus(env: Record<string, string | undefined> = process.env): PublicLlmConfigStatus {
  const effective = effectiveLlmConfig(env);
  const keyless = allowsKeylessEndpoint(effective.baseUrl, effective.providerId);
  const missing: string[] = [];
  if (effective.baseUrl === '') missing.push('LLM_BASE_URL');
  if (effective.apiKey === '' && !keyless) missing.push('LLM_API_KEY');

  return {
    source: effective.source,
    providerId: effective.providerId,
    baseUrl: effective.baseUrl,
    model: effective.model,
    hasApiKey: effective.apiKey !== '',
    apiKeyPrefix: maskApiKey(effective.apiKey),
    requiresApiKey: !keyless,
    ready: missing.length === 0,
    missing,
    updatedAt: effective.updatedAt,
  };
}
