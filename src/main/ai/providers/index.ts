import { ProviderConfig, ProviderType } from '../types';
import { ProviderAdapter } from '../provider';
import { OpenAIProvider } from './openai';
import { AnthropicProvider } from './anthropic';
import { NineRouterProvider } from './ninerouter';
import { LMStudioProvider } from './lmstudio';
import { CustomProvider, CustomAdapterConfig } from './custom';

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
    openai: { baseUrl: 'https://api.openai.com/v1', timeout: 60000 },
    anthropic: { baseUrl: 'https://api.anthropic.com/v1', timeout: 60000 },
    mistral: { baseUrl: 'https://api.mistral.ai/v1', timeout: 60000 },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', timeout: 60000 },
    groq: { baseUrl: 'https://api.groq.com/openai/v1', timeout: 60000 },
    together: { baseUrl: 'https://api.together.xyz/v1', timeout: 60000 },
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', timeout: 60000 },
    xai: { baseUrl: 'https://api.x.ai/v1', timeout: 60000 },
    perplexity: { baseUrl: 'https://api.perplexity.ai', timeout: 60000 },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', timeout: 60000 },
    cohere: { baseUrl: 'https://api.cohere.com/v2', timeout: 60000 },
    '9router': { baseUrl: 'https://api.9router.com/v1', timeout: 60000 },
    lmstudio: { baseUrl: 'http://localhost:1234/v1', timeout: 120000 },
    ollama: { baseUrl: 'http://localhost:11434', timeout: 120000 },
    custom: { timeout: 60000 },
  };
  return defaults[type];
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