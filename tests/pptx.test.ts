import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as zlib from 'zlib';
import * as path from 'path';

function unzipPptx(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  // PPTX is a ZIP; find the central directory and extract the slide XML
  // Minimal unzip for tests: scan for deflate blocks (0x08) and decompress
  const result: string[] = [];
  let offset = 0;
  const endCentral = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endCentral < 0) return '';
  const centralOffset = buffer.readUInt32LE(endCentral + 16);
  let centralPos = centralOffset;
  while (centralPos < buffer.length - 22) {
    const sig = buffer.readUInt32LE(centralPos);
    if (sig !== 0x02014b50) break;
    const method = buffer.readUInt16LE(centralPos + 10);
    const compressedSize = buffer.readUInt32LE(centralPos + 20);
    const localHeaderOffset = buffer.readUInt32LE(centralPos + 42);
    const nameLen = buffer.readUInt16LE(centralPos + 28);
    const extraLen = buffer.readUInt16LE(centralPos + 30);
    const commentLen = buffer.readUInt16LE(centralPos + 32);
    const name = buffer.toString('utf-8', centralPos + 46, centralPos + 46 + nameLen);
    const dataStart = localHeaderOffset + 30 + nameLen + extraLen;
    const compressed = buffer.slice(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      data = compressed;
    }
    if (name.startsWith('ppt/slides/slide')) {
      result.push(data.toString('utf-8'));
    }
    centralPos += 46 + nameLen + extraLen + commentLen + 22;
  }
  return result.join('\n');
}

import { writePptxFromSlides, docToSlides } from '../src/main/docs/pptx-io';
import { createDocDocument } from '../src/shared/docs';

test('PPTX writer creates minimal valid PPTX', () => {
  const tempDir = path.join(require('os').tmpdir(), `pptx-test-${Date.now()}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const filePath = path.join(tempDir, 'test.pptx');

  try {
    writePptxFromSlides(filePath, 'Test Deck', [
      { title: 'First Slide', bullets: ['Item one', 'Item two', 'Item three'] },
      { title: 'Second Slide', bullets: ['Another point'], background: '#1E293B', accent: '#F7768E' },
    ]);

    const stat = fs.statSync(filePath);
    assert.ok(stat.size > 5000, 'PPTX file should be at least 5KB (contains minimal XML)');

    const buffer = fs.readFileSync(filePath);
    // PPTX is a ZIP (PK\x03\x04 or PK\x05\x06)
    assert.ok(buffer[0] === 0x50 && buffer[1] === 0x4b, 'PPTX should start with PK magic bytes');
  } finally {
    try {
      fs.unlinkSync(filePath);
      fs.rmdirSync(tempDir);
    } catch {
      // ignore cleanup
    }
  }
});

test('docToSlides converts headings and paragraphs to slide bullets', () => {
  const doc = createDocDocument('Report', {
    blocks: [
      { type: 'title', html: '<h1>Q4 Performance</h1>' },
      { type: 'subtitle', html: '<p>Executive summary</p>' },
      { type: 'heading1', html: '<h2>Revenue</h2>' },
      { type: 'paragraph', html: '<p>Revenue rose 42% year-over-year.</p>' },
      { type: 'paragraph', html: '<p>Churn decreased to 2.1%.</p>' },
      { type: 'page-break', html: '' },
      { type: 'heading1', html: '<h2>Engineering</h2>' },
      { type: 'paragraph', html: '<p>Launched 3 new features.</p>' },
      { type: 'paragraph', html: '<p>Fixed 84 bugs.</p>' },
    ],
  });

  const slides = docToSlides(doc);
  assert.equal(slides.length, 2, 'Document with page break should produce two slides');

  const slide1 = slides[0];
  assert.equal(slide1.title, 'Q4 Performance');
  assert.ok(slide1.bullets.some((b) => b.includes('Revenue rose 42%')));
  assert.ok(slide1.bullets.some((b) => b.includes('Churn decreased')));

  const slide2 = slides[1];
  assert.equal(slide2.title, 'Engineering');
  assert.ok(slide2.bullets.some((b) => b.includes('Launched 3 new features')));
  assert.ok(slide2.bullets.some((b) => b.includes('Fixed 84 bugs')));
});

test('docToSlides limits bullets per slide', () => {
  const doc = createDocDocument('Long List', {
    blocks: Array.from({ length: 20 }, (_, i) => ({
      type: 'paragraph' as const,
      html: `<p>Item ${i + 1}</p>`,
    })),
  });

  const slides = docToSlides(doc);
  assert.ok(slides.length > 1, 'Long document should spill into multiple slides');
  slides.forEach((slide, idx) => {
    assert.ok(slide.bullets.length <= 8, `Slide ${idx + 1} should have ≤8 bullets`);
  });
});

test('docToSlides preserves title and subtitle on first slide', () => {
  const doc = createDocDocument('Main Title', {
    blocks: [
      { type: 'title', html: '<h1>Main Title</h1>' },
      { type: 'subtitle', html: '<p>Subtitle text</p>' },
      { type: 'paragraph', html: '<p>Body content</p>' },
    ],
  });

  const slides = docToSlides(doc);
  assert.equal(slides.length, 1);
  assert.equal(slides[0].title, 'Main Title');
  assert.ok(slides[0].bullets.some((b) => b.includes('Subtitle text')));
  assert.ok(slides[0].bullets.some((b) => b.includes('Body content')));
});
