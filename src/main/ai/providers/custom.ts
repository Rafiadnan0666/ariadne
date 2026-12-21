import {
  ProviderConfig,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ModelMetadata,
  ProviderHealth,
  ChatMessage,
} from '../types';
import { BaseProvider, StreamCallback } from '../provider';
import { buildModelMetadata, markAuthoritativeModels } from './capabilities';

export interface CustomAdapterConfig {
  chatCompletionsPath: string;
  modelsPath: string;
  requestTransform?: (request: ChatCompletionRequest) => Record<string, unknown>;
  responseTransform?: (response: unknown) => ChatCompletionResponse;
  streamChunkTransform?: (chunk: unknown) => ChatCompletionChunk | null;
  authHeaderBuilder?: (apiKey: string | null) => Record<string, string>;
  healthCheckPath?: string;
  /** If true, use Ollama native API format instead of OpenAI-compatible */
  ollamaNative?: boolean;
}

export class CustomProvider extends BaseProvider {
  readonly config: ProviderConfig;
  private customConfig: CustomAdapterConfig;

  constructor(config: ProviderConfig, customConfig: CustomAdapterConfig) {
    super(config);
    this.config = config;
    this.customConfig = customConfig;
  }

  protected getDefaultBaseUrl(): string {
    return this.config.baseUrl || '';
  }

  protected requiresApiKey(): boolean {
    // Generic OpenAI-compatible endpoints are often self-hosted and keyless.
    // Ollama native also typically doesn't require a key.
    return false;
  }

  protected getAuthHeaders(): Record<string, string> {
    const key = this.getCurrentApiKey();
    if (this.customConfig.authHeaderBuilder) {
      return this.customConfig.authHeaderBuilder(key);
    }
    return key ? { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
  }

  async rotateKey(): Promise<boolean> {
    return this.rotateApiKey();
  }

  private convertToOllamaMessages(messages: ChatMessage[]): any[] {
    return messages.map((m) => {
      const out: Record<string, unknown> = { role: m.role };
      if (typeof m.content === 'string') {
        out.content = m.content;
      } else {
        // Ollama supports images in content array
        out.content = m.content.map((part) =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'image_url', image_url: part.image_url }
        );
        // Also add images at top level for some Ollama versions
        const images = m.content.filter(p => p.type === 'image_url').map(p => p.image_url.url);
        if (images.length > 0) out.images = images;
      }
      if (m.toolCalls && m.toolCalls.length > 0) out.tool_calls = m.toolCalls;
      if (m.toolCallId) out.tool_call_id = m.toolCallId;
      return out;
    });
  }

  protected transformRequest(request: ChatCompletionRequest): Record<string, unknown> {
    if (this.customConfig.requestTransform) {
      return this.customConfig.requestTransform(request);
    }

    if (this.customConfig.ollamaNative) {
      // Ollama native API format (supports tools since 0.3+)
      const body: Record<string, unknown> = {
        model: request.model,
        messages: this.convertToOllamaMessages(request.messages),
        stream: request.stream,
        options: {
          temperature: request.temperature ?? 0.7,
          num_predict: request.maxTokens,
        },
      };
      // Pass tools through (Ollama supports OpenAI-style tool definitions)
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools;
      }
      if (request.toolChoice) body.tool_choice = request.toolChoice;
      return body;
    }

    // OpenAI-compatible format
    const messages = request.messages.map((m) => {
      const out: Record<string, unknown> = { role: m.role };
      if (typeof m.content === 'string') {
        out.content = m.content;
      } else {
        out.content = m.content.map((part) =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'image_url', image_url: part.image_url }
        );
      }
      if (m.toolCalls && m.toolCalls.length > 0) out.tool_calls = m.toolCalls;
      if (m.toolCallId) out.tool_call_id = m.toolCallId;
      return out;
    });
    const body: Record<string, unknown> = {
      model: request.model,
      messages,
      temperature: request.temperature ?? 0.7,
      max_tokens: request.maxTokens,
      stream: request.stream,
    };
    if (request.tools && request.tools.length > 0) body.tools = request.tools;
    if (request.toolChoice) body.tool_choice = request.toolChoice;
    return body;
  }

  protected transformResponse(response: unknown): ChatCompletionResponse {
    if (this.customConfig.responseTransform) {
      return this.customConfig.responseTransform(response);
    }
    const r = response as any;

    if (this.customConfig.ollamaNative) {
      // Ollama native response format: { model, created_at, message: { role, content }, done, ... }
      const msg = r.message || {};
      return {
        id: r.id || `ollama-${Date.now()}`,
        model: r.model || this.config.defaultModel || 'unknown',
        choices: [{
          index: 0,
          message: {
            role: msg.role || 'assistant',
            content: msg.content || '',
            toolCalls: msg.tool_calls || msg.toolCalls,
          },
          finishReason: r.done ? 'stop' : 'length',
        }],
        usage: r.usage
          ? {
              promptTokens: r.usage.prompt_tokens ?? r.usage.promptTokens ?? 0,
              completionTokens: r.usage.completion_tokens ?? r.usage.completionTokens ?? 0,
              totalTokens: r.usage.total_tokens ?? r.usage.totalTokens ?? 0,
            }
          : (r.prompt_eval_count || r.eval_count) ? {
              promptTokens: r.prompt_eval_count || 0,
              completionTokens: r.eval_count || 0,
              totalTokens: (r.prompt_eval_count || 0) + (r.eval_count || 0),
            }
          : undefined,
      };
    }

    // OpenAI-compatible format
    return {
      id: r.id || `custom-${Date.now()}`,
      model: r.model || this.config.defaultModel || 'unknown',
      choices: (r.choices || []).map((c: any, i: number) => {
        const msg = c.message || {};
        // Reasoning models (e.g. qwen3) may return the answer in `reasoning`
        // or leave `content` as empty string. Normalize so the agent loop never
        // sees empty content and the UI never falls back to "Agent completed."
        const rawContent = msg.content;
        const content = (rawContent !== undefined && rawContent !== '' ? rawContent : undefined) ?? c.text ?? c.reasoning ?? msg.reasoning ?? '';
        return {
        index: c.index ?? i,
        message: {
          ...msg,
          role: msg.role || 'assistant',
          content,
          // Ollama uses snake_case tool_calls; normalize to camelCase for agent loop
          toolCalls: msg.tool_calls || msg.toolCalls,
        },
        finishReason: c.finish_reason || c.finishReason || 'stop',
      };
      }),
      usage: r.usage
        ? {
            promptTokens: r.usage.prompt_tokens ?? r.usage.promptTokens ?? 0,
            completionTokens: r.usage.completion_tokens ?? r.usage.completionTokens ?? 0,
            totalTokens: r.usage.total_tokens ?? r.usage.totalTokens ?? 0,
          }
        : undefined,
    };
  }

  protected transformStreamChunk(chunk: unknown): ChatCompletionChunk | null {
    if (this.customConfig.streamChunkTransform) {
      return this.customConfig.streamChunkTransform(chunk);
    }
    const c = chunk as any;

    if (this.customConfig.ollamaNative) {
      // Ollama native streaming: each chunk is a full response object
      // { model, created_at, message: { role, content, tool_calls }, done, ... }
      if (c.message) {
        const msg = c.message;
        const delta: any = {};
        if (typeof msg.content === 'string' && msg.content) delta.content = msg.content;
        if (msg.tool_calls && msg.tool_calls.length > 0) delta.tool_calls = msg.tool_calls;
        if (Object.keys(delta).length === 0 && !c.done) return null;
        return {
          id: c.id || '',
          model: c.model || '',
          choices: [
            {
              index: 0,
              delta,
              finishReason: c.done ? 'stop' : null,
            },
          ],
        };
      }
      return null;
    }

    // OpenAI-compatible streaming
    if (c.choices && c.choices.length > 0) {
      const choice = c.choices[0];
      // Reasoning models may put content in reasoning (in delta or top-level)
      const deltaContent = choice.delta?.content ?? choice.delta?.reasoning ?? choice.text ?? choice.reasoning ?? '';
      return {
        id: c.id,
        model: c.model,
        choices: [
          {
            index: choice.index ?? 0,
            delta: { content: deltaContent },
            finishReason: choice.delta?.finish_reason || choice.finish_reason || null,
          },
        ],
      };
    }
    return null;
  }

  protected transformStreamError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const url = `${this.getBaseUrl()}${this.customConfig.chatCompletionsPath}`;
    const body = this.transformRequest({ ...request, stream: false });
    const timeout = this.config.timeout ?? 120000;

    const response = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(body),
      signal: request.signal,
    }, timeout);

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Custom provider error: ${response.status} ${error}`);
    }

    const data = await response.json();
    return this.transformResponse(data);
  }

  async chatCompletionStream(request: ChatCompletionRequest, onChunk: StreamCallback): Promise<void> {
    const url = `${this.getBaseUrl()}${this.customConfig.chatCompletionsPath}`;
    const body = this.transformRequest({ ...request, stream: true });
    const timeout = this.config.timeout ?? 120000;

    await this.fetchStream(url, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(body),
      signal: request.signal,
    }, onChunk, timeout);
  }

  async listModels(): Promise<ModelMetadata[]> {
    const url = `${this.getBaseUrl()}${this.customConfig.modelsPath}`;
    const response = await this.fetchWithTimeout(url, { headers: this.getAuthHeaders() }, 10000);

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Custom models error: ${response.status} ${detail.slice(0, 200)}`.trim());
    }

    const data: any = await response.json();
    let models: any[] = [];

    if (this.customConfig.ollamaNative) {
      // Ollama native: { models: [{ name, model, modified_at, size, ... }] }
      models = Array.isArray(data?.models) ? data.models : [];
    } else {
      const candidate = data?.data ?? data?.models ?? data;
      models = Array.isArray(candidate) ? candidate : [];
    }

    const seen = new Set<string>();
    const result: ModelMetadata[] = [];
    for (const entry of models) {
      const id = String(entry?.id || entry?.name || entry?.model || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(
        buildModelMetadata({
          id,
          name: String(entry?.name || entry?.id || entry?.model || id),
          provider: this.config.id,
          raw: entry,
        })
      );
    }
    if (result.length === 0) throw new Error('Custom provider returned no models');
    return markAuthoritativeModels(result);
  }

  async healthCheck(): Promise<ProviderHealth> {
    const start = Date.now();
    try {
      const path = this.customConfig.healthCheckPath || this.customConfig.modelsPath;
      const url = `${this.getBaseUrl()}${path}`;
      const response = await this.fetchWithTimeout(url, { headers: this.getAuthHeaders() }, 5000);
      const latency = Date.now() - start;
      return { healthy: response.ok, latencyMs: latency, lastChecked: Date.now() };
    } catch (error) {
      return { healthy: false, error: String(error), lastChecked: Date.now() };
    }
  }

  private getDefaultModels(): ModelMetadata[] {
    return [
      {
        id: this.config.defaultModel || 'custom-model',
        name: this.config.name,
        provider: this.config.id,
        capabilities: { contextWindow: 4096, supportsVision: false, supportsTools: false, supportsStreaming: true },
      },
    ];
  }
}