import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanAssistantText,
  createStreamGuard,
  GARBAGE_REPLY_FALLBACK,
} from '../src/main/ai/output-guard'
import { isGarbageAssistantText, trimRepetition } from '../src/shared/output-guard'

test('assistant output guard replaces empty and symbol-only replies', () => {
  assert.equal(cleanAssistantText('   '), GARBAGE_REPLY_FALLBACK)
  assert.equal(isGarbageAssistantText('}'), true)
  assert.equal(cleanAssistantText('A useful answer.'), 'A useful answer.')
})

test('assistant output guard trims a repeated phrase without changing its first occurrence', () => {
  const phrase = 'A sufficiently long repeated sentence.'
  assert.equal(trimRepetition(`${phrase}${phrase}${phrase}`), phrase)
})

test('assistant stream guard stops emitting a repeated loop', () => {
  const guard = createStreamGuard()
  const phrase = 'A sufficiently long repeated sentence.'
  assert.equal(guard.push(phrase), phrase)
  assert.equal(guard.push(phrase), '')
  assert.equal(guard.push('ignored'), '')
})
