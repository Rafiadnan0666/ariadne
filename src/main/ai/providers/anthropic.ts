import Anthropic from '@anthropic-ai/sdk';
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

export class AnthropicProvider extends BaseProvider {
  readonly config: ProviderConfig;
  private client: Anthropic;
  private activeControllers = new Set<AbortController>();

  constructor(config: ProviderConfig) {
    super(config);
    this.config = config;
    this.client = new Anthropic({
      apiKey: config.apiKeyRef ? '' : process.env.ANTHROPIC_API_KEY,
      baseURL: config.baseUrl || undefined,
      dangerouslyAllowBrowser: false,
    });
  }

  async initialize(): Promise<void> {
    await super.initialize();
    const key = this.getCurrentApiKey();
    if (key) {
      this.client = new Anthropic({
        apiKey: key,
        baseURL: this.config.baseUrl || undefined,
        dangerouslyAllowBrowser: false,
      });
    }
  }

  protected getDefaultBaseUrl(): string {
    return 'https://api.anthropic.com/v1';
  }

  protected getAuthHeaders(): Record<string, string> {
    const key = this.getCurrentApiKey();
    return {
      'x-api-key': key || '',
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
  }

  async rotateKey(): Promise<boolean> {
    const rotated = this.rotateApiKey();
    if (rotated) {
      const key = this.getCurrentApiKey();
      if (key) {
        this.client = new Anthropic({
          apiKey: key,
          baseURL: this.config.baseUrl || undefined,
          dangerouslyAllowBrowser: false,
        });
      }
    }
    return rotated;
  }

  protected transformRequest(request: ChatCompletionRequest): Record<string, unknown> {
    const { system, messages } = this.extractSystemAndMessages(request.messages);
    return {
      model: request.model,
      messages: messages.map(this.transformMessage),
      system,
      temperature: request.temperature ?? 0.7,
      max_tokens: request.maxTokens ?? 4096,
      stream: request.stream,
      tools: request.tools?.map(this.transformTool),
      tool_choice: this.transformToolChoice(request.toolChoice),
    };
  }

  private extractSystemAndMessages(messages: ChatMessage[]): { system?: string; messages: ChatMessage[] } {
    const systemMessages = messages.filter((m) => m.role === 'system');
    const otherMessages = messages.filter((m) => m.role !== 'system');
    const system = systemMessages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    return { system: system || undefined, messages: otherMessages };
  }

  private transformMessage(msg: ChatMessage): Record<string, unknown> {
    const role = msg.role === 'assistant' ? 'assistant' : 'user';

    // Tool result messages must be sent as tool_result blocks.
    if (msg.role === 'tool') {
      return {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId,
            content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
          },
        ],
      };
    }

    if (typeof msg.content === 'string') {
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const content: Array<Record<string, unknown>> = [];
        if (msg.content) content.push({ type: 'text', text: msg.content });
        for (const tc of msg.toolCalls) {
          let input: unknown = {};
          try { input = JSON.parse(tc.function.arguments || '{}'); } catch { input = {}; }
          content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
        }
        return { role, content };
      }
      return { role, content: msg.content };
    }

    const content: Array<Record<string, unknown>> = msg.content.map((part) => {
      if (part.type === 'text') return { type: 'text', text: part.text };
      return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: part.image_url.url.split(',')[1] } };
    });
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      for (const tc of msg.toolCalls) {
        let input: unknown = {};
        try { input = JSON.parse(tc.function.arguments || '{}'); } catch { input = {}; }
        content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
      }
    }
    return { role, content };
  }

  private transformTool(tool: any): Record<string, unknown> {
    return {
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    };
  }

  private transformToolChoice(choice: any): any {
    if (!choice || choice === 'auto') return { type: 'auto' };
    if (choice === 'none') return { type: 'none' };
    if (choice.type === 'function') return { type: 'tool', name: choice.function.name };
    return { type: 'auto' };
  }

  protected transformResponse(response: unknown): ChatCompletionResponse {
    const r = response as any;
    return {
      id: r.id,
      model: r.model,
      choices: [
        {
          index: 0,
          message: this.transformResponseMessage(r),
          finishReason: this.mapStopReason(r.stop_reason),
        },
      ],
      usage: r.usage
        ? {
            promptTokens: r.usage.input_tokens,
            completionTokens: r.usage.output_tokens,
            totalTokens: r.usage.input_tokens + r.usage.output_tokens,
          }
        : undefined,
    };
  }

  private transformResponseMessage(r: any): ChatMessage {
    const blocks = Array.isArray(r.content) ? r.content : [];
    const text = blocks
      .filter((c: any) => c && c.type === 'text')
      .map((c: any) => c.text || '')
      .join('');
    const content = text || (typeof r.content === 'string' ? r.content : '');

    const message: ChatMessage = { role: 'assistant', content };
    const toolUses = blocks.filter((c: any) => c && c.type === 'tool_use');
    if (toolUses.length > 0) {
      message.toolCalls = toolUses.map((tu: any) => ({
        id: tu.id,
        type: 'function',
        function: { name: tu.name, arguments: JSON.stringify(tu.input ?? {}) },
      }));
    }
    return message;
  }

  protected transformStreamChunk(chunk: unknown): ChatCompletionChunk | null {
    const c = chunk as any;
    if (c.type === 'message_start') return null;
    if (c.type === 'message_delta') {
      return {
        id: c.message?.id || '',
        model: c.message?.model || '',
        choices: [
          {
            index: 0,
            delta: { content: c.delta?.text || '' },
            finishReason: this.mapStopReason(c.delta?.stop_reason),
          },
        ],
        usage: c.usage
          ? {
              promptTokens: c.usage.input_tokens,
              completionTokens: c.usage.output_tokens,
              totalTokens: c.usage.input_tokens + c.usage.output_tokens,
            }
          : undefined,
      };
    }
    if (c.type === 'content_block_delta' && c.delta?.type === 'text_delta') {
      return {
        id: '',
        model: '',
        choices: [{ index: 0, delta: { content: c.delta.text }, finishReason: null }],
      };
    }
    if (c.type === 'content_block_delta' && c.delta?.type === 'input_json_delta') {
      return {
        id: '',
        model: '',
        choices: [{ index: 0, delta: { toolCalls: [{ id: '', type: 'function' as const, function: { name: '', arguments: c.delta.partial_json } }] }, finishReason: null }],
      };
    }
    if (c.type === 'content_block_start' && c.content_block?.type === 'tool_use') {
      return {
        id: '',
        model: '',
        choices: [
          {
            index: 0,
            delta: {
              toolCalls: [
                {
                  id: c.content_block.id,
                  type: 'function' as const,
                  function: { name: c.content_block.name, arguments: '' },
                },
              ],
            },
            finishReason: null,
          },
        ],
      };
    }
    return null;
  }

  protected transformStreamError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  private mapStopReason(reason: string | null | undefined): string {
    if (!reason) return 'stop';
    if (reason === 'end_turn') return 'stop';
    if (reason === 'max_tokens') return 'length';
    if (reason === 'stop_sequence') return 'stop';
    if (reason === 'tool_use') return 'tool_calls';
    return reason;
  }

  cancelActiveRequest(): void {
    super.cancelActiveRequest();
    for (const controller of this.activeControllers) controller.abort();
  }

  private linkRequestSignal(request: ChatCompletionRequest): {
    controller: AbortController;
    cleanup: () => void;
  } {
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const externalSignal = request.signal;
    const onAbort = () => controller.abort();
    if (externalSignal?.aborted) controller.abort();
    else externalSignal?.addEventListener('abort', onAbort, { once: true });
    return {
      controller,
      cleanup: () => {
        externalSignal?.removeEventListener('abort', onAbort);
        this.activeControllers.delete(controller);
      },
    };
  }

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const body = this.transformRequest({ ...request, stream: false }) as unknown as Anthropic.Messages.MessageCreateParamsNonStreaming;
    const { controller, cleanup } = this.linkRequestSignal(request);
    try {
      const response = await this.client.messages.create(body, { signal: controller.signal });
      return this.transformResponse(response);
    } finally {
      cleanup();
    }
  }

  async chatCompletionStream(request: ChatCompletionRequest, onChunk: StreamCallback): Promise<void> {
    const body = this.transformRequest({ ...request, stream: true }) as unknown as Anthropic.Messages.MessageCreateParamsStreaming;
    const { controller, cleanup } = this.linkRequestSignal(request);
    try {
      const stream = this.client.messages.stream(body, { signal: controller.signal });

      for await (const event of stream) {
        const chunk = this.transformStreamChunk(event);
        if (chunk) {
          onChunk(chunk);
        }
      }
    } finally {
      cleanup();
    }
  }

  async listModels(): Promise<ModelMetadata[]> {
    return this.getDefaultModels();
  }

  async healthCheck(): Promise<ProviderHealth> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await this.client.messages.create(
        {
          model: this.config.defaultModel || this.config.models?.[0]?.id || 'claude-3-5-haiku-20241022',
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        },
        { signal: controller.signal, timeout: 5000 }
      );
      const latency = Date.now() - start;
      return { healthy: true, latencyMs: latency, lastChecked: Date.now() };
    } catch (error) {
      return { healthy: false, error: String(error), lastChecked: Date.now() };
    } finally {
      clearTimeout(timer);
    }
  }

  private getDefaultModels(): ModelMetadata[] {
    return [
      {
        id: 'claude-3-5-sonnet-20241022',
        name: 'Claude 3.5 Sonnet',
        provider: this.config.id,
        capabilities: {
          contextWindow: 200000,
          supportsVision: true,
          supportsTools: true,
          supportsStreaming: true,
          maxOutputTokens: 8192,
          inputCostPer1k: 0.003,
          outputCostPer1k: 0.015,
        },
      },
      {
        id: 'claude-3-5-haiku-20241022',
        name: 'Claude 3.5 Haiku',
        provider: this.config.id,
        capabilities: {
          contextWindow: 200000,
          supportsVision: true,
          supportsTools: true,
          supportsStreaming: true,
          maxOutputTokens: 8192,
          inputCostPer1k: 0.0008,
          outputCostPer1k: 0.004,
        },
      },
      {
        id: 'claude-3-opus-20240229',
        name: 'Claude 3 Opus',
        provider: this.config.id,
        capabilities: {
          contextWindow: 200000,
          supportsVision: true,
          supportsTools: true,
          supportsStreaming: true,
          maxOutputTokens: 4096,
          inputCostPer1k: 0.015,
          outputCostPer1k: 0.075,
        },
      },
    ];
  }
}