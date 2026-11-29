import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';

/**
 * Document handler for PDF, DOCX, XLSX, and text files.
 * Provides basic viewing and text extraction for common document formats.
 */

export interface DocumentResult {
  type: 'pdf' | 'docx' | 'xlsx' | 'text' | 'html' | 'unknown';
  title: string;
  content: string; // HTML content for display
  text: string; // Plain text
  error?: string;
}

export function detectDocumentType(filePath: string): DocumentResult['type'] {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'pdf';
    case '.docx':
    case '.doc':
      return 'docx';
    case '.xlsx':
    case '.xls':
      return 'xlsx';
    case '.txt':
    case '.md':
    case '.csv':
    case '.json':
    case '.xml':
    case '.html':
    case '.htm':
      return 'text';
    default:
      return 'unknown';
  }
}

export async function openDocument(filePath: string): Promise<DocumentResult> {
  const type = detectDocumentType(filePath);
  const title = path.basename(filePath);

  try {
    switch (type) {
      case 'pdf':
        return { type, title, content: '', text: '', error: 'PDFs are opened directly in the browser webview' };
      case 'docx':
        return extractDocx(filePath, title);
      case 'xlsx':
        return extractXlsx(filePath, title);
      case 'text':
        return extractText(filePath, title);
      default:
        return { type: 'unknown', title, content: '', text: '', error: 'Unsupported file format' };
    }
  } catch (error) {
    return { type, title, content: '', text: '', error: String(error) };
  }
}

function extractText(filePath: string, title: string): DocumentResult {
  const text = fs.readFileSync(filePath, 'utf-8');
  const html = `<pre style="white-space: pre-wrap; font-family: monospace; padding: 20px;">${escapeHtml(text)}</pre>`;
  return { type: 'text', title, content: html, text };
}

function extractDocx(filePath: string, title: string): DocumentResult {
  // DOCX is a ZIP file containing XML. We extract document.xml and convert to HTML.
  try {
    // Read the file as buffer and try to find document.xml content
    const buffer = fs.readFileSync(filePath);
    const zipEntries = parseZip(buffer);
    const docXml = zipEntries['word/document.xml'];
    if (!docXml) {
      return { type: 'docx', title, content: '', text: '', error: 'Could not find document.xml in DOCX file' };
    }
    const text = extractTextFromDocxXml(docXml);
    const html = `<div style="padding: 20px; line-height: 1.6; font-family: system-ui;">${text}</div>`;
    return { type: 'docx', title, content: html, text };
  } catch (error) {
    return { type: 'docx', title, content: '', text: '', error: `Failed to parse DOCX: ${String(error)}` };
  }
}

function extractXlsx(filePath: string, title: string): DocumentResult {
  try {
    const buffer = fs.readFileSync(filePath);
    const zipEntries = parseZip(buffer);
    const sheetXml = zipEntries['xl/worksheets/sheet1.xml'];
    const sharedStrings = zipEntries['xl/sharedStrings.xml'];
    if (!sheetXml) {
      return { type: 'xlsx', title, content: '', text: '', error: 'Could not find worksheet XML in XLSX file' };
    }
    const { html, text } = extractTextFromXlsxXml(sheetXml, sharedStrings);
    return { type: 'xlsx', title, content: html, text };
  } catch (error) {
    return { type: 'xlsx', title, content: '', text: '', error: `Failed to parse XLSX: ${String(error)}` };
  }
}

// Simple ZIP parser (extracts file entries by name)
function parseZip(buffer: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  // Find the End of Central Directory record
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return entries;

  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const numEntries = buffer.readUInt16LE(eocdOffset + 10);

  let offset = cdOffset;
  for (let i = 0; i < numEntries; i++) {
    if (offset + 46 > buffer.length) break;
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;

    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraFieldLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    const fileName = buffer.toString('utf-8', offset + 46, offset + 46 + fileNameLength);

    // Read local file header
    if (localHeaderOffset + 30 <= buffer.length) {
      const localFileNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraFieldLength = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataOffset = localHeaderOffset + 30 + localFileNameLength + localExtraFieldLength;

      if (compressionMethod === 0) {
        // Stored (no compression)
        entries[fileName] = buffer.toString('utf-8', dataOffset, dataOffset + compressedSize);
      } else if (compressionMethod === 8) {
        // DEFLATE - use zlib
        try {
          const zlib = require('zlib');
          const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
          const decompressed = zlib.inflateRawSync(compressed);
          entries[fileName] = decompressed.toString('utf-8');
        } catch {
          // Skip entries that fail to decompress
        }
      }
    }

    offset += 46 + fileNameLength + extraFieldLength + commentLength;
  }

  return entries;
}

function extractTextFromDocxXml(xml: string): string {
  // Extract text from <w:t> elements
  const textMatches = xml.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || [];
  let paragraphs: string[] = [];
  let currentParagraph = '';

  // Split by paragraph boundaries
  const paraMatches = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [];
  for (const para of paraMatches) {
    const texts = para.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || [];
    const paraText = texts.map((t) => t.replace(/<[^>]+>/g, '')).join('');
    if (paraText.trim()) {
      paragraphs.push(`<p>${escapeHtml(paraText)}</p>`);
    }
  }

  if (paragraphs.length === 0) {
    // Fallback: just extract all text
    const allText = textMatches.map((t) => t.replace(/<[^>]+>/g, '')).join(' ');
    return `<p>${escapeHtml(allText)}</p>`;
  }

  return paragraphs.join('\n');
}

function extractTextFromXlsxXml(sheetXml: string, sharedStringsXml?: string): { html: string; text: string } {
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    const stringMatches = sharedStringsXml.match(/<t[^>]*>([^<]*)<\/t>/g) || [];
    for (const match of stringMatches) {
      sharedStrings.push(match.replace(/<[^>]+>/g, ''));
    }
  }

  const rows: string[][] = [];
  const rowMatches = sheetXml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || [];
  for (const row of rowMatches) {
    const cells: string[] = [];
    const cellMatches = row.match(/<c[^>]*>[\s\S]*?<\/c>/g) || [];
    for (const cell of cellMatches) {
      const typeMatch = cell.match(/t="([^"]*)"/);
      const type = typeMatch ? typeMatch[1] : 'n';
      const valueMatch = cell.match(/<v>([^<]*)<\/v>/);
      const value = valueMatch ? valueMatch[1] : '';
      if (type === 's') {
        const idx = parseInt(value, 10);
        cells.push(sharedStrings[idx] || value);
      } else {
        cells.push(value);
      }
    }
    rows.push(cells);
  }

  // Build HTML table
  let html = '<table style="border-collapse: collapse; width: 100%; font-family: system-ui;">';
  for (const row of rows) {
    html += '<tr>';
    for (const cell of row) {
      html += `<td style="border: 1px solid #ccc; padding: 4px 8px;">${escapeHtml(cell)}</td>`;
    }
    html += '</tr>';
  }
  html += '</table>';

  const text = rows.map((row) => row.join('\t')).join('\n');
  return { html, text };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}