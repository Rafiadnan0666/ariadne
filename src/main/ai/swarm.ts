/**
 * Swarm orchestration helpers.
 *
 * A swarm splits a broad request into independent subtasks and runs them in
 * parallel with small, isolated sub-agent contexts. Each sub-agent returns a
 * short result instead of its whole tool trace, which keeps the parent context
 * small (fewer tokens) and cuts wall-clock time when the provider allows
 * concurrent requests.
 *
 * The pure scheduling code lives here so it can be unit-tested without
 * Electron or a live model.
 */

import type { ChatMessage, TokenUsage } from './types';

export const SWARM_MAX_TASKS = 6;
export const SWARM_DEFAULT_CONCURRENCY = 3;
export const SWARM_MAX_CONCURRENCY = 4;
export const SWARM_DEFAULT_MAX_STEPS = 4;
export const SWARM_DEFAULT_TOKEN_BUDGET = 32000;
const SWARM_SUMMARY_LIMIT = 1800;

/**
 * Tools a sub-agent may use. Interactive page actions (click/type/submit) and
 * tab navigation are intentionally excluded: several sub-agents sharing one
 * browser would fight over the active tab. Research, retrieval and workspace
 * tools are safe to run concurrently.
 */
export const SWARM_SUBAGENT_TOOLS: string[] = [
  'list_tabs',
  'extract',
  'retrieve',
  'find',
  'highlight',
  'screenshot',
  'research',
  'read_session',
  'update_summary',
  'add_finding',
  'add_source',
  'write_paper',
  'append_paper_section',
  'read_paper',
  'read_personality',
  'design_list',
  'design_read',
  'design_create',
  'design_apply',
  'design_from_html',
  'design_export',
  'design_draw',
  'image_search',
  'image_fetch',
  'image_upscale',
  'docs_list',
  'docs_read',
  'docs_create',
  'docs_edit',
  'docs_apply_template',
  'docs_export',
];

export interface SwarmTask {
  title: string;
  prompt: string;
}

export interface SwarmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface SwarmTaskResult {
  index: number;
  title: string;
  prompt: string;
  success: boolean;
  summary: string;
  error?: string;
  usage?: SwarmUsage;
}

export type SwarmEvent =
  | { type: 'start'; index: number; total: number; title: string }
  | { type: 'done'; index: number; total: number; title: string; summary: string; usage?: SwarmUsage }
  | { type: 'error'; index: number; total: number; title: string; error: string }
  | { type: 'skipped'; index: number; total: number; title: string; error: string };

export interface SwarmRunnerOutput {
  text: string;
  usage?: TokenUsage | SwarmUsage;
  steps?: number;
  success?: boolean;
  error?: string;
}

export type SwarmRunner = (
  task: SwarmTask,
  index: number,
  limits: { maxSteps: number }
) => Promise<SwarmRunnerOutput>;

export interface SwarmRunOptions {
  concurrency?: number;
  tokenBudget?: number;
  maxStepsPerTask?: number;
  onEvent?: (event: SwarmEvent) => void;
}

export interface SwarmRunResult {
  results: SwarmTaskResult[];
  totalUsage: SwarmUsage;
  durationMs: number;
  succeeded: number;
  failed: number;
  skipped: number;
  budgetExceeded: boolean;
  merged: string;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function normalizeSwarmTasks(input: unknown, maxTasks = SWARM_MAX_TASKS): SwarmTask[] {
  const raw = Array.isArray(input) ? input : input && typeof input === 'object' ? [input] : [];
  const tasks: SwarmTask[] = [];
  const seenPrompts = new Set<string>();
  for (const entry of raw) {
    if (tasks.length >= maxTasks) break;
    let title = '';
    let prompt = '';
    if (typeof entry === 'string') {
      prompt = entry;
    } else if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      title = typeof record.title === 'string' ? record.title : '';
      prompt =
        typeof record.prompt === 'string'
          ? record.prompt
          : typeof record.task === 'string'
            ? record.task
            : typeof record.instruction === 'string'
              ? record.instruction
              : '';
    }
    prompt = prompt.replace(/\s+/g, ' ').trim().slice(0, 4000);
    title = title.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!prompt && title) prompt = title;
    if (!prompt) continue;
    const signature = prompt.toLowerCase();
    if (seenPrompts.has(signature)) continue;
    seenPrompts.add(signature);
    tasks.push({ title: title || `Task ${tasks.length + 1}`, prompt });
  }
  return tasks;
}

export function emptySwarmUsage(): SwarmUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function addSwarmUsage(target: SwarmUsage, usage: TokenUsage | SwarmUsage | undefined): SwarmUsage {
  if (!usage) return target;
  const prompt = Math.max(0, Number(usage.promptTokens) || 0);
  const completion = Math.max(0, Number(usage.completionTokens) || 0);
  const total = Math.max(0, Number(usage.totalTokens) || 0) || prompt + completion;
  target.promptTokens += prompt;
  target.completionTokens += completion;
  target.totalTokens += total;
  return target;
}

export function summarizeSwarmOutput(text: string, limit = SWARM_SUMMARY_LIMIT): string {
  const clean = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function mergeSwarmResults(results: SwarmTaskResult[]): string {
  const lines: string[] = [];
  const succeeded = results.filter((result) => result.success).length;
  lines.push(`Parallel sub-agent results (${succeeded}/${results.length} completed):`);
  for (const result of results) {
    lines.push('');
    lines.push(`## ${result.index + 1}. ${result.title}`);
    lines.push(result.success ? result.summary || '(no summary was returned)' : `Subtask failed: ${result.error || 'unknown error'}`);
  }
  return lines.join('\n').slice(0, 12000);
}

/**
 * Run subtasks with a bounded worker pool. Results always come back in input
 * order regardless of completion order; one failing task never cancels the
 * others. When the shared token budget runs out, tasks that have not started
 * yet are marked skipped instead of spending more tokens.
 */
export async function runSwarmTasks(
  tasks: SwarmTask[],
  runner: SwarmRunner,
  options: SwarmRunOptions = {}
): Promise<SwarmRunResult> {
  const startedAt = Date.now();
  const total = tasks.length;
  const concurrency = clampInt(options.concurrency, 1, SWARM_MAX_CONCURRENCY, SWARM_DEFAULT_CONCURRENCY);
  const tokenBudget = clampInt(options.tokenBudget, 1000, 500000, SWARM_DEFAULT_TOKEN_BUDGET);
  const maxSteps = clampInt(options.maxStepsPerTask, 1, 8, SWARM_DEFAULT_MAX_STEPS);
  const results: Array<SwarmTaskResult | undefined> = new Array(total);
  const totalUsage = emptySwarmUsage();
  let nextIndex = 0;
  let budgetExceeded = false;

  const emit = (event: SwarmEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // Progress reporting must never break the run.
    }
  };

  const worker = async (): Promise<void> => {
    while (true) {
      if (budgetExceeded) return;
      const index = nextIndex;
      if (index >= total) return;
      nextIndex += 1;
      const task = tasks[index];
      if (totalUsage.totalTokens >= tokenBudget) {
        budgetExceeded = true;
        const error = `Skipped: swarm token budget (${tokenBudget} tokens) was reached.`;
        results[index] = {
          index,
          title: task.title,
          prompt: task.prompt,
          success: false,
          summary: '',
          error,
        };
        emit({ type: 'skipped', index, total, title: task.title, error });
        continue;
      }
      emit({ type: 'start', index, total, title: task.title });
      try {
        const output = await runner(task, index, { maxSteps });
        const usage = output.usage ? addSwarmUsage(emptySwarmUsage(), output.usage) : undefined;
        addSwarmUsage(totalUsage, output.usage);
        const success = output.success !== false && !output.error;
        if (success) {
          const summary = summarizeSwarmOutput(output.text);
          if (!summary) {
            const error = 'Sub-agent returned an empty result.';
            results[index] = { index, title: task.title, prompt: task.prompt, success: false, summary: '', error, usage };
            emit({ type: 'error', index, total, title: task.title, error });
          } else {
            results[index] = { index, title: task.title, prompt: task.prompt, success: true, summary, usage };
            emit({ type: 'done', index, total, title: task.title, summary, usage });
          }
        } else {
          const error = output.error || 'Sub-agent failed.';
          results[index] = { index, title: task.title, prompt: task.prompt, success: false, summary: '', error, usage };
          emit({ type: 'error', index, total, title: task.title, error });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results[index] = { index, title: task.title, prompt: task.prompt, success: false, summary: '', error: message };
        emit({ type: 'error', index, total, title: task.title, error: message });
      }
      if (totalUsage.totalTokens >= tokenBudget) {
        budgetExceeded = true;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, total || 1)) }, () => worker()));

  for (let index = 0; index < total; index += 1) {
    if (results[index]) continue;
    const task = tasks[index];
    const error = budgetExceeded
      ? `Skipped: swarm token budget (${tokenBudget} tokens) was reached.`
      : 'Subtask was not run.';
    results[index] = { index, title: task.title, prompt: task.prompt, success: false, summary: '', error };
    emit({ type: 'skipped', index, total, title: task.title, error });
  }

  const finalResults = results as SwarmTaskResult[];
  const succeeded = finalResults.filter((result) => result.success).length;
  const skipped = finalResults.filter((result) => !result.success && result.error?.startsWith('Skipped:')).length;
  return {
    results: finalResults,
    totalUsage,
    durationMs: Date.now() - startedAt,
    succeeded,
    failed: finalResults.length - succeeded,
    skipped,
    budgetExceeded,
    merged: mergeSwarmResults(finalResults),
  };
}

export function buildSubagentMessages(task: SwarmTask, sessionContext = ''): ChatMessage[] {
  const system = [
    'You are a focused Ariadne sub-agent working in parallel with other sub-agents.',
    'Complete only the assigned subtask and reply with a concise, self-contained result (key facts, source URLs or citation tokens, and any caveats).',
    'Do not ask the user questions, do not call swarm, and do not repeat another sub-agent\'s work.',
    'Use research/retrieve to gather evidence when needed, and docs_*/design_* tools only when the subtask explicitly asks you to edit the workspace.',
    'If a login, CAPTCHA or human verification blocks you, report the blocker instead of trying to bypass it.',
    sessionContext ? `Shared workspace context:\n${sessionContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Subtask: ${task.title}\n\n${task.prompt}` },
  ];
}
