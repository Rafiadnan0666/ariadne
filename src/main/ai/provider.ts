import {
  ProviderConfig,
  ProviderType,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatMessage,
  ModelMetadata,
  ProviderHealth,
  ProviderUsage,
  TokenUsage,
  ModelCapability,
  RequestMetadata,
} from './types';
import { getCredential } from './credentials';

export interface StreamCallback {
  (chunk: ChatCompletionChunk): void;
}

export interface ProviderAdapter {
  readonly config: ProviderConfig;

  initialize(): Promise<void>;
  shutdown(): Promise<void>;

  chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse>;
  chatCompletionStream(request: ChatCompletionRequest, onChunk: StreamCallback): Promise<void>;
  cancelActiveRequest?(): void;

  listModels(): Promise<ModelMetadata[]>;
  healthCheck(): Promise<ProviderHealth>;

  estimateTokens(messages: ChatMessage[]): number;
  calculateCost(usage: TokenUsage, model: ModelMetadata): number | undefined;
}

export abstract class BaseProvider implements ProviderAdapter {
  readonly config: ProviderConfig;
  protected apiKeys: string[] = [];
  protected currentKeyIndex = 0;
  protected abortController: AbortController | null = null;
  private abortReason: 'timeout' | 'cancelled' | null = null;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async initialize(): Promise<void> {
    const keyRefs = this.config.apiKeyRefs || (this.config.apiKeyRef ? [this.config.apiKeyRef] : []);
    for (const keyRef of keyRefs) {
      const key = await getCredential(this.config.id, keyRef);
      if (key) this.apiKeys.push(key);
    }
    if (this.apiKeys.length === 0 && this.requiresApiKey()) {
      throw new Error(`No API keys found for provider ${this.config.id}`);
    }
  }

  /** Local or self-hosted providers can run without a key. */
  protected requiresApiKey(): boolean {
    return true;
  }

  getCurrentApiKey(): string | null {
    if (this.apiKeys.length === 0) return null;
    return this.apiKeys[this.currentKeyIndex];
  }

  rotateApiKey(): boolean {
    if (this.apiKeys.length <= 1) return false;
    this.currentKeyIndex = (this.currentKeyIndex + 1) % this.apiKeys.length;
    return true;
  }

  getApiKeyCount(): number {
    return this.apiKeys.length;
  }

  /** True when the last request was aborted by the user (not by a timeout). */
  wasCancelled(): boolean {
    return this.abortReason === 'cancelled';
  }

  /** Clear a stale cancellation so a new run can start fresh. */
  clearCancellation(): void {
    this.abortReason = null;
  }

  async shutdown(): Promise<void> {
    this.abortReason = 'cancelled';
    this.abortController?.abort();
  }

  cancelActiveRequest(): void {
    this.abortReason = 'cancelled';
    this.abortController?.abort();
  }

  abstract chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse>;
  abstract chatCompletionStream(request: ChatCompletionRequest, onChunk: StreamCallback): Promise<void>;
  abstract listModels(): Promise<ModelMetadata[]>;
  abstract healthCheck(): Promise<ProviderHealth>;

  protected getBaseUrl(): string {
    return this.config.baseUrl || this.getDefaultBaseUrl();
  }

  protected abstract getDefaultBaseUrl(): string;
  protected abstract getAuthHeaders(): Record<string, string>;
  protected abstract transformRequest(request: ChatCompletionRequest): Record<string, unknown>;
  protected abstract transformResponse(response: unknown): ChatCompletionResponse;
  protected abstract transformStreamChunk(chunk: unknown): ChatCompletionChunk | null;
  protected abstract transformStreamError(error: unknown): Error;

  estimateTokens(messages: ChatMessage[]): number {
    let total = 0;
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        total += msg.content.length / 4;
      } else {
        for (const part of msg.content) {
          if (part.type === 'text') total += part.text.length / 4;
        }
      }
    }
    return Math.ceil(total);
  }

  calculateCost(usage: TokenUsage, model: ModelMetadata): number | undefined {
    const caps = model.capabilities;
    if (!caps.inputCostPer1k || !caps.outputCostPer1k) return undefined;
    return (usage.promptTokens / 1000) * caps.inputCostPer1k + (usage.completionTokens / 1000) * caps.outputCostPer1k;
  }

  protected async fetchWithTimeout(
    url: string,
    options: RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    // Keep the controller local. Using `this.abortController` inside the
    // timeout meant a slower request A could abort a newer request B when A's
    // timer fired — the exact kind of cross-request abort that crashed long
    // agent runs.
    const controller = new AbortController()
    this.abortController = controller
    this.abortReason = null
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      })
      return response
    } catch (error) {
      // Node/Electron surface an expired AbortController as the raw
      // `AbortError: This operation was aborted`. Translate it before it
      // reaches retry/fallback logic or the renderer: an unclassified abort
      // used to escape a long agent run and crash the UI.
      if (error instanceof Error && error.name === 'AbortError') {
        if (this.abortReason === 'cancelled') throw new Error('CANCELLED')
        if (timedOut) throw new Error('Request timeout')
        throw new Error('Request cancelled')
      }
      throw error
    } finally {
      clearTimeout(timeoutId)
      if (this.abortController === controller) this.abortController = null
    }
  }

  protected async fetchStream(
    url: string,
    options: RequestInit,
    onChunk: StreamCallback,
    timeoutMs: number
  ): Promise<void> {
    const controller = new AbortController()
    this.abortController = controller
    this.abortReason = null
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      })

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP ${response.status}: ${errorText}`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6).trim();
            if (data === '[DONE]') return;
            try {
              const parsed = JSON.parse(data);
              const chunk = this.transformStreamChunk(parsed);
              if (chunk) onChunk(chunk);
            } catch {
              // Ignore parse errors in stream
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || error.message === 'CANCELLED')) {
        if (this.abortReason === 'cancelled' || error.message === 'CANCELLED') throw new Error('CANCELLED');
        if (timedOut) throw new Error('Request timeout');
        throw new Error('Request cancelled');
      }
      throw this.transformStreamError(error);
    } finally {
      clearTimeout(timeoutId);
      if (this.abortController === controller) this.abortController = null;
    }
  }
}