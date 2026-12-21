import { ProviderConfig, ProviderType, ModelMetadata } from '../types';
import { ProviderAdapter } from '../provider';
import { OpenAIProvider } from './openai';
import { AnthropicProvider } from './anthropic';
import { NineRouterProvider } from './ninerouter';
import { LMStudioProvider } from './lmstudio';
import { CustomProvider, CustomAdapterConfig } from './custom';
import { buildModelMetadata } from './capabilities';

async function fetchJson<T>(url: string, timeout = 3000): Promise<T | null> {
  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(id);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function isOllamaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.includes('ollama');
  } catch {
    return false;
  }
}

function isOllamaOpenAICompatible(url: string): boolean {
  try {
    const u = new URL(url);
    // If the user explicitly uses /v1, they want the OpenAI-compatible API
    // But only use it if we're confident it's available
    return u.pathname.startsWith('/v1');
  } catch {
    return false;
  }
}

export function createProvider(config: ProviderConfig, customConfig?: CustomAdapterConfig): ProviderAdapter {
  switch (config.type) {
    case 'openai':
    case 'mistral':
    case 'openrouter':
    case 'groq':
    case 'together':
    case 'deepseek':
    case 'xai':
    case 'perplexity':
    case 'gemini':
    case 'cohere':
      return new OpenAIProvider(config);
    case 'anthropic':
      return new AnthropicProvider(config);
    case '9router':
      return new NineRouterProvider(config);
    case 'lmstudio':
      return new LMStudioProvider(config);
    case 'ollama':
    case 'custom': {
      // Auto-detect Ollama native API
      const baseUrl = config.baseUrl || '';
      const isOllama = isOllamaUrl(baseUrl) || config.type === 'ollama';
      const isOllamaOpenAI = isOllama && isOllamaOpenAICompatible(baseUrl);
      // Use native API only when user didn't specify /v1
      const useNative = isOllama && !isOllamaOpenAI;
      return new CustomProvider(config, customConfig ?? {
        chatCompletionsPath: useNative ? '/api/chat' : '/chat/completions',
        modelsPath: useNative ? '/api/tags' : '/models',
        ollamaNative: useNative,
      });
    }
    default:
      const exhaustive: never = config.type;
      throw new Error(`Unknown provider type: ${exhaustive}`);
  }
}

export const PROVIDER_TYPES: ProviderType[] = [
  'openai',
  'anthropic',
  'mistral',
  'openrouter',
  'groq',
  'together',
  'deepseek',
  'xai',
  'perplexity',
  'gemini',
  'cohere',
  '9router',
  'lmstudio',
  'ollama',
  'custom',
];

export function getDefaultConfig(type: ProviderType): Partial<ProviderConfig> {
  const defaults: Record<ProviderType, Partial<ProviderConfig>> = {
    openai: { baseUrl: 'https://api.openai.com/v1', timeout: 120000 },
    anthropic: { baseUrl: 'https://api.anthropic.com/v1', timeout: 120000 },
    mistral: { baseUrl: 'https://api.mistral.ai/v1', timeout: 120000 },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', timeout: 120000 },
    groq: { baseUrl: 'https://api.groq.com/openai/v1', timeout: 120000 },
    together: { baseUrl: 'https://api.together.xyz/v1', timeout: 120000 },
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', timeout: 120000 },
    xai: { baseUrl: 'https://api.x.ai/v1', timeout: 120000 },
    perplexity: { baseUrl: 'https://api.perplexity.ai', timeout: 120000 },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', timeout: 120000 },
    cohere: { baseUrl: 'https://api.cohere.com/v2', timeout: 120000 },
    '9router': { baseUrl: 'http://localhost:20128/v1', timeout: 120000 },
    lmstudio: { baseUrl: 'http://localhost:1234/v1', timeout: 120000 },
    ollama: { baseUrl: 'http://localhost:11434', timeout: 120000 },
    custom: { timeout: 120000 },
  };
  return defaults[type];
}

export async function detectOllama(baseUrl = 'http://localhost:11434'): Promise<{
  available: boolean
  models?: string[]
  metadata?: ModelMetadata[]
}> {
  const tags = await fetchJson<{ models: Array<Record<string, unknown>> }>(`${baseUrl}/api/tags`, 5000);
  if (tags?.models?.length) {
    const metadata = tags.models
      .map((m) =>
        buildModelMetadata({
          id: String(m.name || m.model || m.id || ''),
          name: String(m.name || m.model || m.id || ''),
          provider: 'ollama-auto',
          raw: m,
        })
      )
      .filter((model) => model.id);
    if (metadata.length > 0) {
      return { available: true, models: metadata.map((model) => model.id), metadata };
    }
  }
  return { available: false };
}

export async function autoDetectProviders(): Promise<ProviderConfig[]> {
  const configs: ProviderConfig[] = [];

  // Probe Ollama and LM Studio concurrently instead of paying both timeouts serially.
  const [ollama, lmStudio] = await Promise.all([
    detectOllama(),
    fetchJson<{ data: Array<Record<string, unknown>> }>('http://localhost:1234/v1/models', 3000),
  ]);
  if (ollama.available) {
    const models: ModelMetadata[] =
      ollama.metadata ||
      (ollama.models || []).map((name) =>
        buildModelMetadata({ id: name, name, provider: 'ollama-auto', raw: {} })
      );
    configs.push({
      id: 'ollama-auto',
      name: 'Ollama (auto-detected)',
      type: 'ollama',
      baseUrl: 'http://localhost:11434',
      enabled: true,
      models,
      defaultModel: ollama.models?.[0],
      timeout: 120000,
      apiKeyRefs: [],
      allowedFallback: false,
      fallbackPriority: 1,
      maxRetries: 2,
      healthCheckInterval: 300000,
    });
  }

  // Check LM Studio (probed above, concurrently with Ollama)
  if (lmStudio?.data?.length) {
    const models: ModelMetadata[] = lmStudio.data
      .map((m) =>
        buildModelMetadata({
          id: String(m.id || m.name || ''),
          name: String(m.id || m.name || ''),
          provider: 'lmstudio-auto',
          raw: m,
        })
      )
      .filter((model) => model.id);
    if (models.length === 0) return configs;
    configs.push({
      id: 'lmstudio-auto',
      name: 'LM Studio (auto-detected)',
      type: 'lmstudio',
      baseUrl: 'http://localhost:1234/v1',
      enabled: true,
      models,
      defaultModel: models[0].id,
      timeout: 120000,
      apiKeyRefs: [],
      allowedFallback: false,
      fallbackPriority: 2,
      maxRetries: 2,
      healthCheckInterval: 300000,
    });
  }

  return configs;
}

export type { ProviderConfig, ProviderType } from '../types';
export type { ProviderAdapter, StreamCallback } from '../provider';
export type { ModelMetadata, ModelCapability, ModelSlot } from '../types';
export type { ChatCompletionRequest, ChatCompletionResponse, ChatCompletionChunk, ChatMessage } from '../types';
export type { ProviderHealth, ProviderUsage, TokenUsage } from '../types';
export { OpenAIProvider } from './openai';
export { AnthropicProvider } from './anthropic';
export { NineRouterProvider } from './ninerouter';
export { LMStudioProvider } from './lmstudio';
export { CustomProvider, CustomAdapterConfig } from './custom';