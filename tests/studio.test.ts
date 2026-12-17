import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  applyDesignOperations,
  breakdownToNodes,
  buildDesignTemplate,
  createDesignDocument,
  designExportBounds,
  designRootAncestor,
  designViewportPoint,
  extractJsonValue,
  snapDesignRect,
} from '../src/shared/design'
import { htmlToDesign } from '../src/shared/design'
import {
  applyDocOperations,
  createDocBlock,
  createDocDocument,
  docBlockToMarkdown,
  docOutline,
  docWordCount,
  formatDocCitation,
  htmlToPlainText,
  markdownToDocBlocks,
  numberedListIndex,
  removeCitationMarker,
  sanitizeDocDocument,
  sanitizeDocHtml,
} from '../src/shared/docs'
import { extractDocxTemplate, readDocx, writeDocModel } from '../src/main/docs/docx-io'

/* ------------------------------------------------------------------ design -- */

test('design operations add, update, duplicate, reorder and delete nodes', () => {
  const document = createDesignDocument('Test board', {
    nodes: [{ type: 'text', text: 'Hello', x: 10, y: 20, fill: 'transparent' }],
  })

  test('free-canvas snapping ignores the document origin and only aligns to layers', () => {
    const freelyPlaced = snapDesignRect({ x: -220, y: -140, width: 40, height: 30 }, [])
    assert.deepEqual(freelyPlaced, { x: -220, y: -140, guides: [] })

    const aligned = snapDesignRect(
      { x: 24, y: 30, width: 20, height: 10 },
      [{ x: 45, y: 30, width: 30, height: 10 }]
    )
    assert.equal(aligned.x, 25, 'aligns against nearby layer edges')
    assert.equal(aligned.y, 30, 'aligns to nearby layer edges')
  })

  test('exports derive bounds from visible layers or selected frames', () => {
    const document = createDesignDocument('Free canvas', {
      nodes: [
        { id: 'frame-1', type: 'frame', x: -100, y: 80, width: 500, height: 300 },
        { type: 'rect', parentId: 'frame-1', x: 0, y: 100, width: 20, height: 20 },
        { type: 'rect', parentId: 'frame-1', x: 350, y: 300, width: 500, height: 400 },
        { type: 'rect', x: -2000, y: -10, width: 30, height: 40 },
        { id: 'hidden-frame', type: 'frame', x: -5000, y: -5000, width: 100, height: 100, visible: false },
        { type: 'rect', parentId: 'hidden-frame', x: -10000, y: -10000, width: 20, height: 20 },
      ],
    })
    const page = document.pages[0]
    assert.deepEqual(designExportBounds(page, ['frame-1']), { x: -100, y: 80, width: 500, height: 300 })
    assert.deepEqual(designExportBounds(page), { x: -2000, y: -10, width: 2400, height: 390 })
  })

  test('frame children remain individually selectable while groups select as a unit', () => {
    const nodes = [
      { id: 'frame', type: 'frame' as const, parentId: null },
      { id: 'child', type: 'rect' as const, parentId: 'frame' },
      { id: 'group', type: 'group' as const, parentId: 'frame' },
      { id: 'group-child', type: 'rect' as const, parentId: 'group' },
    ]
    assert.equal(designRootAncestor(nodes, 'child'), 'child')
    assert.equal(designRootAncestor(nodes, 'group-child'), 'group')
  })

  test('pointer coordinates account for viewport position, pan and zoom', () => {
    assert.deepEqual(
      designViewportPoint(520, 380, { left: 100, top: 60 }, { x: 40, y: 20 }, 2),
      { x: 190, y: 150 }
    )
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

function assertNodesInside(
  nodes: Array<{ name?: string; x?: number; y?: number; width?: number; height?: number; text?: string }>,
  width: number,
  height: number,
  label: string
) {
  for (const node of nodes) {
    const x = node.x ?? 0
    const y = node.y ?? 0
    const w = node.width ?? 0
    const h = node.height ?? 0
    assert.ok(x >= -0.5, `${label}: ${node.name || node.text} starts left of 0 (${x})`)
    assert.ok(y >= -0.5, `${label}: ${node.name || node.text} starts above 0 (${y})`)
    assert.ok(x + w <= width + 0.5, `${label}: ${node.name || node.text} overflows right (${x + w} > ${width})`)
    assert.ok(y + h <= height + 0.5, `${label}: ${node.name || node.text} overflows bottom (${y + h} > ${height})`)
  }
}

function rectsOverlap(
  a: { x?: number; y?: number; width?: number; height?: number },
  b: { x?: number; y?: number; width?: number; height?: number }
): boolean {
  const ax = a.x ?? 0
  const ay = a.y ?? 0
  const bx = b.x ?? 0
  const by = b.y ?? 0
  return ax < bx + (b.width ?? 0) && ax + (a.width ?? 0) > bx && ay < by + (b.height ?? 0) && ay + (a.height ?? 0) > by
}

test('local design templates fit desktop, square and mobile presets', () => {
  const prompts = [
    'A calm analytics dashboard for a climate startup, dark mode, one accent colour',
    'Simple pricing for a design tool with three plans',
    'A portfolio for an independent design studio',
    'A polished product landing page for a local canvas app',
    'A mobile app screen for daily habits',
  ]
  const sizes: Array<[number, number]> = [
    [1440, 1024],
    [1080, 1080],
    [390, 844],
  ]
  for (const prompt of prompts) {
    for (const [width, height] of sizes) {
      const built = buildDesignTemplate(prompt, { width, height })
      assert.equal(built.width, width)
      assert.equal(built.height, height)
      assert.ok(built.nodes.length > 10, `template for "${prompt}" at ${width}x${height} should have layers`)
      assertNodesInside(built.nodes, width, height, `${built.kind} ${width}x${height}`)
    }
  }
})

test('dashboard template uses a dashboard topbar and non-overlapping cards', () => {
  for (const [width, height] of [
    [1440, 1024],
    [1080, 1080],
  ] as Array<[number, number]>) {
    const built = buildDesignTemplate('A calm analytics dashboard for Northstar', { width, height })
    assert.equal(built.kind, 'dashboard')
    assert.ok(built.nodes.some((node) => node.text === 'Northstar'))
    assert.ok(
      !built.nodes.some((node) => node.text?.includes('Product     Pricing')),
      'dashboard must not show generic marketing navigation'
    )
    assert.ok(!built.nodes.some((node) => node.text === 'Get started'))
    assert.ok(!built.nodes.some((node) => node.name === 'Nav CTA'))

    const cards = built.nodes.filter((node) => /card$/.test(node.name || '') && node.type === 'rect')
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        assert.ok(
          !rectsOverlap(cards[i], cards[j]),
          `${cards[i].name} overlaps ${cards[j].name} at ${width}x${height}`
        )
      }
    }
  }
})

test('template brand names come from the prompt', () => {
  const cases: Array<[string, string]> = [
    ['A calm analytics dashboard for the climate startup Northstar', 'Northstar'],
    ['A polished product landing page for a local canvas app called Canvasly', 'Canvasly'],
    ['A simple portfolio for an independent design studio named Fieldnote', 'Fieldnote'],
    ['A landing page for "Moss & Co" with pricing', 'Moss & Co'],
  ]
  for (const [prompt, expected] of cases) {
    const built = buildDesignTemplate(prompt, { width: 1440, height: 1024 })
    assert.ok(
      built.nodes.some((node) => node.text === expected),
      `expected "${expected}" in template for "${prompt}"`
    )
    assert.ok(
      !built.nodes.some((node) => node.text === 'Local' || node.text === 'Climate'),
      `unexpected filler brand for "${prompt}"`
    )
  }
})

test('mobile layout is nested in an exportable frame on a larger canvas', () => {
  const built = buildDesignTemplate('A mobile app screen for a banking app', { width: 1440, height: 1024 })
  assert.equal(built.kind, 'mobile')
  assertNodesInside(built.nodes, 1440, 1024, 'centred phone')
  const frame = built.nodes[0]
  assert.equal(frame.type, 'frame')
  assert.equal(frame.clipContent, true)
  assert.ok(built.nodes.slice(1).every((node) => node.parentId === frame.id))
  const phone = built.nodes.find((node) => node.name === 'Screen')!
  assert.ok((phone.width ?? 0) <= 390.5, 'phone mock-up is not stretched across the frame')
  assert.ok((phone.x ?? 0) > 400, 'phone mock-up is centred horizontally')
})

test('templates never fall back to the Northstar brand', () => {
  const built = buildDesignTemplate('A simple pricing page with three plans', { width: 1440, height: 1024 })
  assert.ok(!built.nodes.some((node) => node.text === 'Northstar'), 'no hardcoded Northstar brand')
  assert.ok(built.nodes.some((node) => node.text === 'Your Brand'), 'uses a neutral brand fallback')
})

test('design nodes sanitize effects and animations', () => {
  const document = createDesignDocument('Effects', {
    nodes: [
      {
        type: 'rect',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        strokeStyle: 'dashed',
        blur: 999,
        backdropBlur: 12,
        animation: { type: 'slide-up', duration: 900, delay: -5, easing: 'nope' as never, loop: true, trigger: 'hover' },
      },
      { type: 'frame', width: 300, height: 200 },
    ],
  })
  const rect = document.pages[0].nodes[0]
  assert.equal(rect.strokeStyle, 'dashed')
  assert.equal(rect.blur, 200)
  assert.equal(rect.backdropBlur, 12)
  assert.equal(rect.animation?.type, 'slide-up')
  assert.equal(rect.animation?.duration, 900)
  assert.equal(rect.animation?.delay, 0)
  assert.equal(rect.animation?.easing, 'ease')
  assert.equal(rect.animation?.trigger, 'hover')
  const frame = document.pages[0].nodes[1]
  assert.equal(frame.clipContent, true)
})

/* -------------------------------------------------------------------- docs -- */

test('numberedListIndex counts within each contiguous numbered run', () => {
  const blocks = ['paragraph', 'number', 'number', 'bullet', 'number', 'number', 'number', 'paragraph'].map(
    (type) => ({ type }) as { type: 'paragraph' | 'number' | 'bullet' }
  )
  assert.equal(numberedListIndex(blocks, 0), -1)
  assert.equal(numberedListIndex(blocks, 1), 0)
  assert.equal(numberedListIndex(blocks, 2), 1)
  assert.equal(numberedListIndex(blocks, 3), -1)
  assert.equal(numberedListIndex(blocks, 4), 0)
  assert.equal(numberedListIndex(blocks, 5), 1)
  assert.equal(numberedListIndex(blocks, 6), 2)
  assert.equal(numberedListIndex(blocks, 7), -1)
})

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

/* --------------------------------------------------------- docs: citations -- */

test('doc citations add, update, delete and renumber inline markers', () => {
  const document = createDocDocument('Citations', {
    blocks: [
      { type: 'title', html: 'Citations' },
      { type: 'paragraph', html: 'Claim one<sup>[1]</sup> and claim two<sup>[2]</sup>.' },
    ],
  })
  const added = applyDocOperations(document, [
    { op: 'add-citation', citation: { title: 'First source', author: 'Ada', year: '2024', url: 'https://example.com/1' } },
    { op: 'add-citation', citation: { title: 'Second source', author: 'Grace', year: '2025' } },
  ])
  assert.equal(added.citations?.length, 2)
  assert.match(formatDocCitation(added.citations![0], 0), /^\[1\] Ada\. \(2024\)\. First source\. https:\/\/example\.com\/1/)
  assert.match(formatDocCitation({ ...added.citations![1], text: 'A custom reference' }, 1), /^\[2\] A custom reference/)

  const updated = applyDocOperations(added, [
    { op: 'update-citation', id: added.citations![1].id, patch: { title: 'Second source revised' } },
  ])
  assert.equal(updated.citations![1].title, 'Second source revised')

  const deleted = applyDocOperations(updated, [{ op: 'delete-citation', id: added.citations![0].id }])
  assert.equal(deleted.citations?.length, 1)
  assert.equal(deleted.blocks[1].html, 'Claim one and claim two<sup>[1]</sup>.')
  assert.equal(removeCitationMarker('A<sup>[2]</sup> B<sup>[3]</sup>', 1), 'A B<sup>[2]</sup>')
})

test('doc sanitizer keeps superscript and subscript while dropping unsafe markup', () => {
  const html = sanitizeDocHtml('Text<sup onclick="x()">[1]</sup> H<sub>2</sub>O<script>bad()</script>')
  assert.equal(html, 'Text<sup>[1]</sup> H<sub>2</sub>O')
})

test('sanitizeDocDocument preserves citations and template metadata', () => {
  const doc = createDocDocument('Preserved', {
    template: {
      name: 'Thesis template',
      fontFamily: 'Georgia',
      headingColor: '#1F3A5F',
      margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
      marginPreset: 'normal',
      pageSize: 'a4',
      pageWidth: 11906,
      pageHeight: 16838,
    },
    citations: [{ title: 'Source A', url: 'https://example.com' }],
  })
  const restored = sanitizeDocDocument(JSON.parse(JSON.stringify(doc)))!
  assert.equal(restored.template?.name, 'Thesis template')
  assert.equal(restored.template?.fontFamily, 'Georgia')
  assert.equal(restored.page.size, 'a4')
  assert.equal(restored.citations?.length, 1)
  assert.equal(restored.citations?.[0].title, 'Source A')
})

/* ---------------------------------------------------- docx: template/v1 ---- */

test('DOCX preserves template styles, theme, header/footer, custom page setup and citations', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-template-'))
  const file = path.join(tempDir, 'templated.docx')
  try {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>
  <w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="222222"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:rFonts w:ascii="Montserrat" w:hAnsi="Montserrat"/><w:color w:val="1F3A5F"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Bibliography"><w:name w:val="Bibliography"/></w:style>
</w:styles>`
    const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Custom Theme"><a:themeElements/></a:theme>`
    const document = createDocDocument('Templated report', {
      blocks: [
        createDocBlock({ type: 'title', html: 'Templated report' }),
        createDocBlock({ type: 'paragraph', html: 'Cited claim<sup>[1]</sup> and formula H<sub>2</sub>O.' }),
      ],
      citations: [{ title: 'A great paper', author: 'Ada Lovelace', year: '1843', url: 'https://example.com/paper' }],
      template: {
        name: 'Thesis',
        stylesXml,
        themeXml,
        headerXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Department of Computing</w:t></w:r></w:p></w:hdr>`,
        footerXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Confidential</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r></w:p></w:ftr>`,
        fontFamily: 'Georgia',
        headingFontFamily: 'Montserrat',
        textColor: '#222222',
        headingColor: '#1F3A5F',
        pageWidth: 11906,
        pageHeight: 16838,
        margins: { top: 1134, right: 1134, bottom: 1134, left: 1701 },
        pageSize: 'a4',
        marginPreset: 'normal',
      },
    })
    writeDocModel(file, document)
    const read = readDocx(file)
    assert.equal(read.template?.name, 'templated')
    assert.equal(read.template?.fontFamily, 'Georgia')
    assert.equal(read.template?.headingFontFamily, 'Montserrat')
    assert.equal(read.template?.fontSizePt, 11)
    assert.equal(read.template?.textColor, '#222222')
    assert.equal(read.template?.headingColor, '#1f3a5f')
    assert.equal(read.template?.pageWidth, 11906)
    assert.equal(read.template?.pageHeight, 16838)
    assert.deepEqual(read.template?.margins, { top: 1134, right: 1134, bottom: 1134, left: 1701 })
    assert.equal(read.template?.pageSize, 'a4')
    assert.ok(read.template?.stylesXml?.includes('Georgia'))
    assert.ok(read.template?.themeXml?.includes('Custom Theme'))
    assert.equal(read.template?.headerText, 'Department of Computing')
    assert.ok(read.template?.footerText?.includes('Confidential'))
    assert.equal(read.template?.hasPageNumbers, true)
    assert.equal(read.page.size, 'a4')
    assert.ok(read.blocks.some((block) => block.html.includes('<sup>[1]</sup>')))
    assert.ok(read.blocks.some((block) => block.html.includes('H<sub>2</sub>O')))
    assert.ok(read.blocks.some((block) => htmlToPlainText(block.html).includes('[1] Ada Lovelace')))
    assert.ok(read.blocks.some((block) => htmlToPlainText(block.html).includes('A great paper')))

    const extracted = extractDocxTemplate(file)
    assert.equal(extracted.fontFamily, 'Georgia')
    assert.ok(extracted.stylesXml?.includes('Montserrat'))
    assert.equal(extracted.hasPageNumbers, true)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('applying a template updates page setup and keeps citations intact', () => {
  const document = createDocDocument('Thesis draft', {
    blocks: [{ type: 'paragraph', html: 'Body' }],
    citations: [{ title: 'Source' }],
  })
  const applied = applyDocOperations(document, [
    {
      op: 'template',
      template: {
        name: 'Journal template',
        pageSize: 'a4',
        marginPreset: 'wide',
        margins: { top: 1800, right: 1800, bottom: 1800, left: 1800 },
        fontFamily: 'Cambria',
        stylesXml: '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Normal"/></w:styles>',
      },
    },
  ])
  assert.equal(applied.template?.name, 'Journal template')
  assert.equal(applied.page.size, 'a4')
  assert.equal(applied.page.margins, 'wide')
  assert.equal(applied.citations?.length, 1)

  const reset = applyDocOperations(applied, [{ op: 'template', template: null }])
  assert.equal(reset.template, undefined)
  assert.equal(reset.citations?.length, 1)
})

/* ------------------------------------------------- block AI + breakdown -- */

test('docBlockToMarkdown renders every block kind for the block-AI round trip', () => {
  assert.equal(docBlockToMarkdown(createDocBlock({ type: 'paragraph', html: 'Hello <strong>world</strong>' })), 'Hello world')
  assert.equal(docBlockToMarkdown(createDocBlock({ type: 'heading2', html: 'Section' })), '### Section')
  assert.equal(docBlockToMarkdown(createDocBlock({ type: 'bullet', html: 'One' })), '- One')
  assert.equal(docBlockToMarkdown(createDocBlock({ type: 'divider', html: '' })), '')
  assert.equal(
    docBlockToMarkdown(createDocBlock({ type: 'image', image: { src: 'x.png', alt: 'A chart', width: 10, height: 10, caption: 'Figure 1' } })),
    'Figure 1'
  )
  const table = docBlockToMarkdown(
    createDocBlock({ type: 'table', table: { header: true, rows: [['Name', 'A|B'], ['x', 'y']] } })
  )
  assert.match(table, /^\| Name \| A\\\|B \|$/m)
  assert.match(table, /^\| --- \| --- \|$/m)
  assert.match(table, /^\| x \| y \|$/m)
})

test('converting a block type drops stale table/image payloads', () => {
  const document = createDocDocument('Convert', {
    blocks: [
      { type: 'table', table: { header: true, rows: [['a']] } },
      { type: 'image', image: { src: 'data:image/png;base64,AA', alt: '', width: 10, height: 10, caption: '' } },
    ],
  })
  const converted = applyDocOperations(document, [
    { op: 'update', id: document.blocks[0].id, patch: { type: 'paragraph' } },
    { op: 'update', id: document.blocks[1].id, patch: { type: 'paragraph' } },
  ])
  assert.equal(converted.blocks[0].type, 'paragraph')
  assert.equal(converted.blocks[0].table, undefined)
  assert.equal(converted.blocks[1].type, 'paragraph')
  assert.equal(converted.blocks[1].image, undefined)
})

test('breakdownToNodes scales normalized vision output into editable layers', () => {
  const nodes = breakdownToNodes(
    {
      background: '#101116',
      elements: [
        { kind: 'rect', name: 'Whole image', x: 0, y: 0, width: 1, height: 1, fill: '#222222' },
        { kind: 'text', text: 'Big title', x: 0.1, y: 0.2, width: 0.5, height: 0.1, fontSize: 0.08, color: '#ffffff', align: 'center', weight: 700 },
        { kind: 'rect', name: 'Card', x: 0.05, y: 0.4, width: 0.9, height: 0.3, fill: '#1c1f27', radius: 99999 },
        { kind: 'ellipse', name: 'Dot', x: 0.5, y: 0.8, width: 0.05, height: 0.05, fill: '#7aa2f7' },
        { kind: 'mystery', name: 'Thing', x: 0.2, y: 0.9, width: 0.2, height: 0.05, fill: 'not-a-color' },
        'garbage',
        { kind: 'text', x: 0, y: 0, width: 0.2, height: 0.1 },
      ],
    },
    { x: 100, y: 50, width: 800, height: 400 }
  )
  // Background rect first; the whole-image rect is deduped against it;
  // the text-less element and the garbage entry are dropped.
  assert.equal(nodes[0]?.name, 'Background')
  assert.equal(nodes[0]?.fill, '#101116')
  assert.equal(nodes.length, 5)
  const text = nodes.find((node) => node.type === 'text')!
  assert.equal(text.x, 180)
  assert.equal(text.y, 130)
  assert.equal(text.width, 400)
  assert.equal(text.fontSize, 32, 'fraction-of-height font size becomes px')
  assert.equal(text.fontWeight, 700)
  assert.equal(text.textAlign, 'center')
  const card = nodes.find((node) => node.name === 'Card')!
  assert.ok((card.radius || 0) <= 1000, 'radius is clamped')
  const fallback = nodes.find((node) => node.name === 'Thing')!
  assert.equal(fallback.type, 'rect')
  assert.equal(fallback.fill, '#2a2f3a', 'invalid colours fall back instead of leaking through')
})

test('breakdownToNodes tolerates empty and malformed payloads', () => {
  assert.deepEqual(breakdownToNodes(null, { x: 0, y: 0, width: 10, height: 10 }), [])
  assert.deepEqual(breakdownToNodes({ elements: 'nope' }, { x: 0, y: 0, width: 10, height: 10 }), [])
  const noBg = breakdownToNodes({ background: null, elements: [{ kind: 'text', text: 'Hi', x: 0, y: 0, width: 0.5, height: 0.2 }] }, { x: 0, y: 0, width: 100, height: 50 })
  assert.equal(noBg.length, 1)
  assert.equal(noBg[0]?.type, 'text')
})

test('extractJsonValue finds JSON inside fences and prose', () => {
  assert.deepEqual(extractJsonValue('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(extractJsonValue('Here you go: [{"op":"update"}] done'), [{ op: 'update' }])
  assert.equal(extractJsonValue('no json here'), null)
  assert.equal(extractJsonValue(''), null)
})
