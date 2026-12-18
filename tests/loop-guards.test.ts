import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactOldToolResults, stableStringify, toolCallSignature } from '../src/main/ai/loop-guards'
import type { ChatMessage } from '../src/main/ai/types'

test('stableStringify sorts nested keys and keep nested values distinct', () => {
  const a = { outer: { b: 2, a: 1 }, list: [{ z: true, y: 'x' }] }
  const b = { list: [{ y: 'x', z: true }], outer: { a: 1, b: 2 } }
  assert.equal(stableStringify(a), stableStringify(b))
  assert.equal(
    toolCallSignature({ function: { name: 'update_plan', arguments: JSON.stringify({ plan: [{ content: 'A', status: 'pending' }] }) } }),
    toolCallSignature({ function: { name: 'update_plan', arguments: JSON.stringify({ plan: [{ status: 'pending', content: 'A' }] }) } })
  )
  assert.notEqual(
    toolCallSignature({ function: { name: 'update_plan', arguments: JSON.stringify({ plan: [{ content: 'A', status: 'pending' }] }) } }),
    toolCallSignature({ function: { name: 'update_plan', arguments: JSON.stringify({ plan: [{ content: 'B', status: 'pending' }] }) } })
  )
})

test('compactOldToolResults keeps recent and small results while trimming old large ones', () => {
  const messages: ChatMessage[] = []
  for (let index = 0; index < 8; index++) {
    messages.push({
      role: 'tool',
      toolCallId: `call-${index}`,
      content: `${index}:` + 'x'.repeat(index === 0 ? 6000 : 5000),
    })
  }
  messages.push({ role: 'tool', toolCallId: 'recent-small', content: 'small' })

  const compacted = compactOldToolResults(messages, { keepRecent: 6, maxChars: 4000 })

  assert.equal(compacted, 3)
  assert.ok(String(messages[0].content).length < 4200)
  assert.match(String(messages[0].content), /truncated to save context/i)
  assert.match(String(messages[1].content), /truncated to save context/i)
  assert.match(String(messages[2].content), /truncated to save context/i)
  assert.ok(String(messages[3].content).length > 4000)
  assert.equal(messages[messages.length - 1].content, 'small')
  // The original message objects are not mutated.
  assert.equal((messages[0] as { original?: string }).original, undefined)
})
