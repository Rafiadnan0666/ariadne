import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  applyDesignOperations,
  createDesignDocument,
} from '../src/shared/design'
import { htmlToDesign } from '../src/shared/design'
import {
  applyDocOperations,
  createDocBlock,
  createDocDocument,
  docOutline,
  docWordCount,
  htmlToPlainText,
  markdownToDocBlocks,
  sanitizeDocHtml,
} from '../src/shared/docs'
import { readDocx, writeDocModel } from '../src/main/docs/docx-io'

/* ------------------------------------------------------------------ design -- */

test('design operations add, update, duplicate, reorder and delete nodes', () => {
  const document = createDesignDocument('Test board', {
    nodes: [{ type: 'text', text: 'Hello', x: 10, y: 20, fill: 'transparent' }],
  })
  const first = document.pages[0].nodes[0]
  assert.equal(first.text, 'Hello')
  assert.equal(document.revision, 1)

  const withRect = applyDesignOperations(document, [{ op: 'add', node: { type: 'rect', x: 100, y: 120 } }])
  assert.equal(withRect.pages[0].nodes.length, 2)
  const rect = withRect.pages[0].nodes[1]
  assert.equal(withRect.revision, 2)

  const moved = applyDesignOperations(withRect, [
    { op: 'update', id: rect.id, patch: { x: 480, width: 99999 } },
  ])
  const movedRect = moved.pages[0].nodes.find((node) => node.id === rect.id)!
  assert.equal(movedRect.x, 480)
  assert.equal(movedRect.width, 20000, 'geometry is clamped to a sane maximum')

  const duplicated = applyDesignOperations(moved, [{ op: 'duplicate', id: first.id }])
  assert.equal(duplicated.pages[0].nodes.length, 3)
  const copy = duplicated.pages[0].nodes[2]
  assert.equal(copy.name, `${first.name} copy`)
  assert.equal(copy.x, first.x + 24)

  const reordered = applyDesignOperations(duplicated, [{ op: 'reorder', id: copy.id, index: 0 }])
  assert.equal(reordered.pages[0].nodes[0].id, copy.id)

  const deleted = applyDesignOperations(reordered, [{ op: 'delete', id: rect.id }])
  assert.equal(deleted.pages[0].nodes.length, 2)
  assert.ok(!deleted.pages[0].nodes.some((node) => node.id === rect.id))
})

test('design pages can be added, selected and removed', () => {
  const document = createDesignDocument('Pages')
  const firstPageId = document.pages[0].id
  const twoPages = applyDesignOperations(document, [{ op: 'add-page', name: 'Page 2' }])
  assert.equal(twoPages.pages.length, 2)
  const secondPage = twoPages.pages[1]
  assert.equal(twoPages.activePageId, secondPage.id)

  const back = applyDesignOperations(twoPages, [{ op: 'set-page', pageId: firstPageId }])
  assert.equal(back.activePageId, firstPageId)

  const onePage = applyDesignOperations(back, [{ op: 'delete-page', pageId: firstPageId }])
  assert.equal(onePage.pages.length, 1)
  assert.equal(onePage.activePageId, secondPage.id)
})

test('htmlToDesign converts a page into editable layers', () => {
  const html = `<!doctype html><html><head><style>
    body { margin: 0; background: #0b0d12; color: #f4f6fb; font-family: Inter, sans-serif; }
    .hero { padding: 80px 96px; }
    h1 { font-size: 64px; margin: 0 0 24px; color: #ffffff; }
    p { font-size: 18px; color: #9aa3b5; width: 520px; }
    .cta { display: inline-block; padding: 16px 28px; background: #7aa2f7; color: #0b0d12; border-radius: 12px; }
  </style></head><body>
    <div class="hero">
      <h1>Design at the speed of thought</h1>
      <p>A real canvas with layers, not a screenshot.</p>
      <a class="cta" href="https://example.com">Open Studio</a>
    </div>
  </body></html>`

  const result = htmlToDesign(html, { title: 'Landing page' })
  assert.equal(result.document.title, 'Landing page')
  assert.ok(result.nodeCount > 2)
  assert.equal(result.document.pages[0].nodes.length, result.nodeCount)
  assert.ok(result.document.pages[0].nodes.some((node) => node.text?.includes('Design at the speed')))
  assert.ok(result.document.pages[0].nodes.some((node) => node.type === 'text' || node.type === 'rect'))
  assert.ok(result.document.width >= 240)
})

/* -------------------------------------------------------------------- docs -- */

test('markdownToDocBlocks converts headings, lists, quotes and tables', () => {
  const blocks = markdownToDocBlocks(`# Quarterly review

Intro with **bold** and a [link](https://example.com).

## Results

- Revenue up
- Churn down

1. First
2. Second

> A quote worth keeping.

| Metric | Value |
| --- | --- |
| Revenue | 42 |
| Churn | 3% |
`)
  const types = blocks.map((block) => block.type)
  assert.equal(types[0], 'heading1')
  assert.ok(types.some((type) => type === 'heading1' || type === 'heading2'))
  assert.ok(types.includes('bullet'))
  assert.ok(types.includes('number'))
  assert.ok(types.includes('quote'))
  const table = blocks.find((block) => block.type === 'table')!
  assert.deepEqual(table.table?.rows.slice(0, 2), [
    ['Metric', 'Value'],
    ['Revenue', '42'],
  ])
  assert.equal(table.table?.header, true)
})

test('doc operations insert, update, move and delete blocks', () => {
  const document = createDocDocument('Report', {
    blocks: [
      { type: 'paragraph', html: 'Lead paragraph' },
      { type: 'paragraph', html: 'First paragraph' },
    ],
  })
  const inserted = applyDocOperations(document, [
    { op: 'insert', index: 1, block: { type: 'heading1', html: 'Section' } },
  ])
  assert.equal(inserted.blocks.length, 3)
  assert.equal(inserted.blocks[1].type, 'heading1')

  const paragraph = inserted.blocks[2]
  const updated = applyDocOperations(inserted, [
    { op: 'update', id: paragraph.id, patch: { html: 'Updated <strong>copy</strong>' } },
  ])
  assert.equal(updated.blocks[2].html, 'Updated <strong>copy</strong>')

  const moved = applyDocOperations(updated, [{ op: 'move', id: paragraph.id, index: 0 }])
  assert.equal(moved.blocks[0].id, paragraph.id)

  const deleted = applyDocOperations(moved, [{ op: 'delete', id: paragraph.id }])
  assert.equal(deleted.blocks.length, 2)

  const retitled = applyDocOperations(deleted, [{ op: 'title', title: 'A new title' }])
  assert.equal(retitled.title, 'A new title')
  assert.equal(retitled.revision, 6)
})

test('doc sanitizer keeps formatting and removes scripts, events and unsafe links', () => {
  const sanitized = sanitizeDocHtml(
    '<p onclick="steal()">Hello <strong>world</strong><script>alert(1)</script></p>' +
      '<a href="javascript:alert(1)">bad</a><a href="https://example.com">good</a>' +
      '<img src=x onerror="hack()"><style>body{display:none}</style>'
  )
  assert.ok(!sanitized.includes('script'))
  assert.ok(!sanitized.includes('onclick'))
  assert.ok(!sanitized.includes('onerror'))
  assert.ok(!sanitized.includes('javascript:'))
  assert.ok(sanitized.includes('<strong>world</strong>'))
  assert.ok(sanitized.includes('href="https://example.com"'))
  assert.ok(!sanitized.includes('<img'))
})

test('doc word count and outline follow visible content', () => {
  const document = createDocDocument('Essentials', {
    blocks: [
      { type: 'title', html: 'Essentials' },
      { type: 'heading1', html: 'Part one' },
      { type: 'paragraph', html: 'Three words here' },
      { type: 'heading1', html: 'Part two' },
      { type: 'quote', html: 'Short quote' },
    ],
  })
  assert.equal(docWordCount(document), 10)
  const outline = docOutline(document)
  assert.deepEqual(
    outline.map((entry) => entry.label),
    ['Essentials', 'Part one', 'Part two']
  )
  assert.equal(htmlToPlainText('<strong>A</strong>&nbsp;B'), 'A B')
})

/* ------------------------------------------------------------------- docx -- */

test('DOCX writer and reader round-trip headings, tables and paragraphs', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-docx-'))
  const file = path.join(tempDir, 'round-trip.docx')
  try {
    const document = createDocDocument('Round trip', {
      blocks: [
        createDocBlock({ type: 'title', html: 'Round trip' }),
        createDocBlock({ type: 'heading1', html: 'Results' }),
        createDocBlock({ type: 'paragraph', html: 'Revenue rose <strong>42%</strong> while churn fell.' }),
        createDocBlock({ type: 'bullet', html: 'First bullet' }),
        createDocBlock({ type: 'bullet', html: 'Second bullet' }),
        createDocBlock({ type: 'number', html: 'First step' }),
        createDocBlock({ type: 'number', html: 'Second step' }),
        createDocBlock({ type: 'divider', html: '' }),
        createDocBlock({
          type: 'table',
          table: {
            rows: [
              ['Metric', 'Value'],
              ['Revenue', '42'],
            ],
            header: true,
          },
        }),
        createDocBlock({ type: 'page-break', html: '' }),
        createDocBlock({ type: 'paragraph', html: 'Second page paragraph.' }),
      ],
    })

    writeDocModel(file, document)
    assert.ok(fs.existsSync(file))
    const bytes = fs.readFileSync(file)
    assert.equal(bytes.subarray(0, 2).toString(), 'PK')

    const read = readDocx(file)
    assert.equal(read.source, 'docx')
    const types = read.blocks.map((block) => block.type)
    assert.ok(types.includes('title'))
    assert.ok(types.includes('heading1'))
    assert.ok(types.includes('table'))
    assert.ok(types.includes('page-break'))
    assert.ok(types.includes('divider'))
    assert.deepEqual(
      types.filter((type) => type === 'bullet').length,
      2,
      'bullets keep their list type'
    )
    assert.deepEqual(
      types.filter((type) => type === 'number').length,
      2,
      'numbered items keep their list type'
    )
    assert.ok(
      read.blocks.some((block) => htmlToPlainText(block.html).includes('Revenue rose 42% while churn fell.'))
    )
    const table = read.blocks.find((block) => block.type === 'table')!
    assert.deepEqual(table.table?.rows[0], ['Metric', 'Value'])
    assert.deepEqual(table.table?.rows[1], ['Revenue', '42'])
    assert.ok(read.blocks.some((block) => htmlToPlainText(block.html).includes('Second page paragraph')))
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})
