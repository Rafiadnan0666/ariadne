import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

function unzipPptx(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  const endCentral = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endCentral < 0) return '';
  const centralOffset = buffer.readUInt32LE(endCentral + 16);
  let centralPos = centralOffset;
  const result: string[] = [];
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

// Design export tests require Electron (app.getPath). Run via Playwright integration tests instead.
test.skip('design export to PNG produces valid image file', async () => {
  // Requires Electron environment
});

test.skip('design export to JPG produces valid image', async () => {
  // Requires Electron environment
});

test.skip('design export to PDF produces valid PDF', async () => {
  // Requires Electron environment
});

test.skip('design export to PPTX produces valid PPTX', async () => {
  // Requires Electron environment
});
