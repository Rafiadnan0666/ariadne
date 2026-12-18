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

test('trimRepetition collapses repeated sentences and line blocks without dropping unique content', () => {
  assert.equal(trimRepetition('Searching now. '.repeat(4).trim()), 'Searching now.')
  const block = 'First line of the loop\nSecond line of the loop\n\nFirst line of the loop\nSecond line of the loop'
  assert.equal(trimRepetition(block), 'First line of the loop\nSecond line of the loop')
  const mixed = 'Unique intro.\n\nRepeated line of text here.\n\nRepeated line of text here.\n\nUnique ending.'
  assert.equal(trimRepetition(mixed), 'Unique intro.\n\nRepeated line of text here.\n\nUnique ending.')
})

test('isGarbageAssistantText rejects low-entropy repeated loops', () => {
  assert.equal(isGarbageAssistantText('abcdefghij'.repeat(8)), true)
  assert.equal(isGarbageAssistantText('A normal sentence with enough variety to be useful.'), false)
})
