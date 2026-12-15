import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSwarmTasks, runSwarmTasks } from '../src/main/ai/swarm';

test('normalizes and deduplicates swarm tasks within task limits', () => {
  const tasks = normalizeSwarmTasks([
    { title: 'Research A', prompt: '  Compare   source A ' },
    'compare source a',
    { task: 'Write a summary' },
    '',
  ], 2);
  assert.deepEqual(tasks, [
    { title: 'Research A', prompt: 'Compare source A' },
    { title: 'Task 2', prompt: 'Write a summary' },
  ]);
});

test('runs swarm tasks concurrently while preserving result order and reporting failures', async () => {
  const started: number[] = [];
  let active = 0;
  let peak = 0;
  const result = await runSwarmTasks(
    [0, 1, 2].map((index) => ({ title: `Task ${index}`, prompt: `Prompt ${index}` })),
    async (_task, index) => {
      started.push(index);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, index === 0 ? 10 : 1));
      active -= 1;
      if (index === 1) throw new Error('expected failure');
      return { text: `Result ${index}`, usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 } };
    },
    { concurrency: 2, tokenBudget: 1000 }
  );
  assert.deepEqual(started.sort(), [0, 1, 2]);
  assert.equal(peak, 2);
  assert.deepEqual(result.results.map((entry) => entry.index), [0, 1, 2]);
  assert.equal(result.results[1].error, 'expected failure');
  assert.equal(result.succeeded, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.totalUsage.totalTokens, 10);
});

test('skips unstarted tasks after the shared token budget is exhausted', async () => {
  const events: string[] = [];
  const result = await runSwarmTasks(
    ['a', 'b', 'c'].map((prompt) => ({ title: prompt, prompt })),
    async (task) => ({ text: task.prompt, usage: { promptTokens: 600, completionTokens: 400, totalTokens: 1000 } }),
    { concurrency: 1, tokenBudget: 1000, onEvent: (event) => events.push(event.type) }
  );
  assert.equal(result.results[0].success, true);
  assert.equal(result.results[1].error?.startsWith('Skipped:'), true);
  assert.equal(result.results[2].error?.startsWith('Skipped:'), true);
  assert.equal(result.budgetExceeded, true);
  assert.deepEqual(events, ['start', 'done', 'skipped', 'skipped']);
});
