import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rankTextChunks, type RankableTextChunk } from '../src/shared/retrieval';

const CHUNKS: RankableTextChunk[] = [
  {
    id: 1,
    title: 'Deployment guide',
    content: 'Version two requires Node 22 and the new JSON configuration format.',
  },
  {
    id: 2,
    title: 'Migratory birds',
    content: 'Arctic terns navigate using the Earth magnetic field and visual landmarks.',
  },
  {
    id: 3,
    title: 'Widget review',
    content: 'The Ariadne Widget costs 42 dollars and ships in two days with a battery.',
  },
];

test('ranks the chunk that answers the query first', () => {
  const ranked = rankTextChunks('which migration route do arctic terns use', CHUNKS);

  assert.ok(ranked.length > 0);
  assert.equal(ranked[0].chunk.id, 2);
  assert.equal(ranked[0].score, 1);
});

test('normalizes scores to 0..1 and keeps only matching chunks', () => {
  const ranked = rankTextChunks('widget battery warranty', CHUNKS);

  assert.deepEqual(
    ranked.map((entry) => entry.chunk.id),
    [3]
  );
  for (const entry of ranked) {
    assert.ok(entry.score > 0 && entry.score <= 1);
  }
});

test('returns input order with zero scores for a stopword-only query', () => {
  const ranked = rankTextChunks('what is this about', CHUNKS, 2);

  assert.deepEqual(
    ranked.map((entry) => entry.chunk.id),
    [1, 2]
  );
  assert.ok(ranked.every((entry) => entry.score === 0));
});

test('respects maxChunks and empty inputs', () => {
  assert.equal(rankTextChunks('guide', CHUNKS, 1).length, 1);
  assert.deepEqual(rankTextChunks('guide', [], 5), []);
  assert.deepEqual(rankTextChunks('guide', CHUNKS, 0), []);
});

test('matches stems and case-insensitively', () => {
  const ranked = rankTextChunks('BATTERIES', CHUNKS);

  assert.equal(ranked[0].chunk.id, 3);
});

test('title matches add weight without hiding content matches', () => {
  const chunks: RankableTextChunk[] = [
    { id: 1, title: 'Weather tomorrow', content: 'Rain is expected in the morning.' },
    { id: 2, title: 'Untitled note', content: 'Rain forests are humid year round.' },
  ];
  const ranked = rankTextChunks('rain', chunks);

  assert.equal(ranked[0].chunk.id, 1);
  assert.equal(ranked.length, 2);
});
