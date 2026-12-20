# Ariadne Browser

Ariadne is a Windows desktop browser with an integrated AI workspace. Browse with tabs, split views, bookmarks, downloads, and extensions, then work with the current browsing context in the built-in assistant, research workspace, document editor, or design canvas.

## What you can do

- **Browse and organize:** open and rearrange tabs, pin or mute them, use two-to-four-pane layouts, and detach tabs into separate windows. Private windows and account profiles keep browsing sessions separate.
- **Use the built-in AI workspace:** chat with configurable AI providers, bring browser-page context into a conversation, and run supported agent tools with approval controls. Advanced agent loop with plan tracking, failure detection, and automatic retries.
- **Research and write:** organize research sessions, sources, findings, references, and papers; edit documents in Studio with Notion-like block editing, citations, templates, find/replace, and DOCX round-trip support.
- **Design on a free canvas:** create and edit layers anywhere, organize them in nested frames with Figma-like layer hierarchy, generate or import imagery, collaborate in live sessions, and export canvas content or individual frames (PNG, JPG, PDF).
- **Manage the browser:** use bookmarks, browsing history, downloads, extensions, search settings, and site permission controls from the app.

AI features require a configured provider. Ariadne supports local providers such as Ollama and LM Studio as well as configured cloud providers. Availability depends on the provider, model, and credentials you set up.

## Quick start

### Install (Windows)

Download and run the Ariadne Browser installer for Windows from the releases page. Installer output is produced in `dist-electron/` by the packaging command below.

### Run from source

**Requirements**
- Windows
- Node.js 20+ and npm
- Native build prerequisites for Electron (Visual Studio Build Tools)

**Setup**

```powershell
npm ci
npm run dev
```

`npm run dev` builds the Electron main and preload processes, then starts the desktop app. `npm run build` prepares the production renderer before packaging or launching with `npm start`.

### Common commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Build Electron code and launch the app for development |
| `npm run build` | Build the Electron processes and production renderer |
| `npm start` | Launch the already-built app |
| `npm test` | Compile and run the Node.js test suite (142 tests) |
| `npm run typecheck` | TypeScript type checking (no emit) |
| `npm run dist:win` | Build and package a Windows installer |

## Workspaces

### Assistant (AI Chat)
- Multi-provider support (OpenAI, Anthropic, OpenRouter, 9router, LM Studio, Ollama, custom)
- Browser context injection (selected tabs, pages, elements)
- Tool-augmented agent with approval controls
- Live plan checklist (`update_plan` tool) — visible in sidebar
- Streaming responses with repetition guards
- Conversation history, export, and sharing

### Research
- Multi-session research with sources, findings, references, papers
- Deep search with BM25 ranking and citation tracking
- Swarm tasks for parallel sub-agents
- PDF export of research sessions

### Documents (Studio)
- **Block-based editor** — paragraphs, headings, lists, quotes, code, tables, images, dividers, page breaks
- **Templates** — Meeting notes, Project proposal, Research report, Cover letter (one-click)
- **Citations** — Add, edit, delete, auto-renumber; inline markers `[1]`; DOCX bibliography export
- **Find & replace** — CSS Custom Highlight API (no DOM mutations), match count, case sensitivity
- **Fit-to-width zoom** — Auto-adjusts to sidebar width; manual override with segmented control
- **Keyboard shortcuts** — `Ctrl+Enter` new block, `Ctrl+F` find, `Ctrl+Z/Y` undo/redo, `Esc` closes menus
- **DOCX import/export** — Preserves styles, theme, headers/footers, page setup, citations
- **PPTX export** — Export designs to PPTX (PowerPoint) via OOXML writer; export DOCX documents to PPTX
- **Inline dialogs** — Link, image URL/alt, citation forms replace all `window.prompt/confirm`
- **AI writer** — Improve block, rewrite document, draft new; in-place with undo

### Design (Studio)
- **Free canvas** — Pan/zoom, multi-select, drag-reorder layers
- **Frames** — Presets (Desktop, Tablet, Mobile, Presentation, Custom), nested frames, clip content
- **Layer panel** — Figma-like hierarchy (roots reversed, children nested/indented), lock/visibility, rename on double-click
- **Tools** — Select (V), Hand (H), Frame (F), Rectangle (R), Ellipse (E), Text (T), Line (L), Pen (P), Image (I)
- **Boolean operations** — Union, Subtract, Intersect, Divide on selected nodes
- **Starter templates** — SaaS landing, Dashboard, Mobile app, Presentation, E-commerce
- **Chart tables** — Add tables via DOCX block type; rendered in PPTX export
- **AI generation** — Draw with prompt, find images, upscale, remove background
- **Export** — PNG, JPG, PDF (2× scale), selected frames or full canvas
- **Live sessions** — Real-time collaboration via WebRTC

## AI Provider Setup

Open **Settings → AI** and configure a provider before using provider-backed features.

- **Local:** Ollama (`http://localhost:11434`), LM Studio (`http://localhost:1234/v1`)
- **Cloud:** OpenAI, Anthropic, OpenRouter, 9router, Mistral, Groq, Together, DeepSeek, xAI, Perplexity, Gemini, Cohere, custom OpenAI-compatible endpoints
- **Model selection** per provider; streaming enabled by default

## Agent Configuration (Settings → AI → Agent)

- **Maximum agent steps:** 2–200 (default 50) — tool calls allowed per run
- **Maximum tabs:** 1–50 (default 50) — parallel tabs for research
- **Auto-approve:** Research (on by default), Forms (optional)
- **Capabilities** — Navigate, Open tabs, Search, Click, Type, Select, Check, Submit, Upload, Workspace
- **Saved approvals** — Per-site remember for form actions

No artificial rate limits are enforced by the app. Provider-side limits (if any) are handled with automatic retry and fallback.

## Local Data

Browser and workspace data are stored in the application's user-data directory (on Windows, typically `%APPDATA%\ariadne-browser`). Reinstalling the application does not require deleting this directory; removing it would erase local browser and Studio data.

## Project Layout

```
src/
  main/          # Electron main process, browser services, persistence, AI integrations
  preload.ts     # Renderer's constrained bridge to desktop capabilities
  renderer/      # React browser interface and workspaces
    components/
      studio/    # DesignWorkspace, DocsWorkspace, ChatSidebar, Inspector, etc.
    styles.css   # Global styles (CSS variables, components)
  shared/        # Shared types and logic: agent, docs, design, research, output-guard
tests/           # Node.js test suite (142 tests: agent loop, docs/DOCX, design, search, etc.)
```

## Development Notes

- **TypeScript** strict mode across all targets (main, preload, renderer, tests)
- **Vite** for renderer bundling; **tsc** for main/preload/tests
- **Electron** sandboxed renderers, context isolation, secure preload bridge
- **Testing:** Native Node.js test runner (`node --test`), no external test framework
- **Performance:** O(n) node lookups via Map in render/export paths; CSS Custom Highlight for find; debounced patches

## License

MIT