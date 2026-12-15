# Ariadne Browser

<p align="center">
  <img src="build/icon.svg" alt="Ariadne Browser Logo" width="128" height="128">
</p>

<p align="center">
  <strong>AI-native desktop browser with multi-pane workspace, cross-tab intelligence, and autonomous agent runtime</strong>
</p>

<p align="center">
  <a href="#whats-new-in-051"><strong>What's New in 0.5.1</strong></a> ·
  <a href="#whats-new-in-050"><strong>What's New in 0.5.0</strong></a> ·
  <a href="#whats-new-in-041"><strong>What's New in 0.4.1</strong></a> ·
  <a href="#whats-new-in-040"><strong>What's New in 0.4.0</strong></a> ·
  <a href="#quick-start"><strong>Quick Start</strong></a> ·
  <a href="#workspace"><strong>Workspace</strong></a> ·
  <a href="#ai-layer"><strong>AI Layer</strong></a> ·
  <a href="#security-privacy"><strong>Security & Privacy</strong></a> ·
  <a href="#architecture"><strong>Architecture</strong></a> ·
  <a href="#benchmarks"><strong>Benchmarks</strong></a>
</p>

---

Ariadne is a desktop browser built with Electron, React and TypeScript. The browser layer is a fully functional multi-tab workspace with split view, tab detach/merge, and Chrome extension support. The AI layer adds cross-tab context retrieval (RAG), a streaming chat sidebar, and a browser automation agent.

**Platform:** Windows 11 (primary). No other OS is officially supported.

**What it is:** an Electron web browser with multi-tab/split-view browsing, a local AI chat sidebar, optional browser-agent actions, RAG over pages, a research workspace, a Figma-style design canvas and a Word-compatible document editor (Ariadne Studio). AI features require a configured provider for model-driven generation; the design and document engines also ship deterministic local fallbacks. Google support detects browser-signed-in email and associates local Ariadne settings profiles; it is not Google OAuth or account switching.

**Build installer:** `npm run dist:win` (builds the app, then packages NSIS). Output: `dist-electron/Ariadne Browser Setup 0.5.1.exe`.  
**Repo:** https://github.com/Rafiadnan0666/ariadne

---

## What's New in 0.5.1

Version 0.5.1 makes Studio AI edit what you selected instead of spawning a new page/document per prompt, finishes the DOCX and image workflows, and removes the startup log spam and delay from unreachable providers.

### Block-Anchored AI Editing (Copilot-Style)

- **Docs:** Select any block — paragraph, heading, list item, table or image — and an anchored improve bar appears right at the block. Type an instruction ("shorter", "make this a heading", "recolour the table") and the change applies to that block in place. Entry points: the block improve bar, inspector, context menu, slash menu, and table/image tools.
- **Design:** The AI tab is **This page | New page | New design** (default: *This page*) with a target chip and quick-action chips. "Revise this page" applies validated JSON operations to the current page and selection — layout, colour, style and copy changes land on the existing page, not a fresh canvas.
- The old behaviour — a brand-new design/document on every prompt — now only happens when you explicitly pick **New page**, **New design** or **New document**.

### Image Break Down Into Layers

- Select an image layer → **Break down into layers** (inspector or context menu). A vision model separates the image into editable pieces: a full-bleed background rect (carrying the dominant colour) plus text and shape layers at their original positions, scales and typography. Everything stays editable in the layers panel afterwards.

### DOCX Completeness

- **Table blocks are AI-improvable** like every other block (the block → Markdown → AI → blocks round trip covers tables with pipe-escaped cells, headings, lists, images and dividers).
- **Open and edit an existing `.docx`, then save straight back over the original file** from the toolbar (shown when the document has an original path). Re-importing the same file no longer creates duplicates.
- Typing is debounced (320 ms) before it hits the store, structural edits flush cleanly, and pending patches flush on unmount/quit — no more lag or lost keystrokes while editing large documents.

### Startup & Provider Responsiveness

- Capability detection is deduplicated in-flight, cached for 5 minutes on success, and **backs off for 30 minutes after a failure** (persisted per provider). Unreachable endpoints now log one quiet line instead of repeating `[Registry] Capability detection failed … ECONNREFUSED` on every run.
- Provider initialization and health checks run in parallel, the window no longer waits for AI init, and local Ollama/LM Studio auto-detection is parallel too — first paint is no longer gated on dead endpoints.
- Builds/tests for this release: `npm run typecheck`, ESLint (0 errors on touched files), **97/97 unit tests**, `npm run build`, and the NSIS installer all pass.

---

## What's New in 0.5.0

Version 0.5.0 fixes rendering on heavy sites and turns agent research into a single, reliable workflow that reads several sources and can deliver a finished paper as a real file.

### Heavy Sites Render Correctly Again

- **Removed the browser-injected Content-Security-Policy.** Ariadne used to add its own CSP to responses that already had one. Because HTTP header names are case-insensitive, a site sending lowercase `content-security-policy` received a second policy with different key casing, and Chromium enforced both. That blocked cross-origin images, fonts, scripts, frames and media on many sites — the "missing images and dead animations" symptom.
- **Header checks are now case-insensitive** and Ariadne only fills in `X-Content-Type-Options: nosniff` and `Referrer-Policy` when they are truly absent. It never invents a CSP for the open web.
- **Safe Browsing runs on navigations, not subresources.** Live threat lookups now run only for main-frame and sub-frame documents instead of every image, font and script request. This removes hundreds of async checks per heavy page while keeping the local URLhaus/OpenPhish lists active.
- **Adblock no longer cancels top-level navigations.** If you explicitly open a domain it loads, even when a fallback rule matches; subresources still follow the configured lists.
- Faster blocked-host matching with a precomputed set, plus malformed/non-HTTP URLs are ignored safely.

### Deep Research Tool

- New `research({ query, maxSources })` agent tool performs the whole loop in one call: search, open several real background tabs, wait for client rendering, extract every page in parallel, index each page for RAG and auto-save citation-ready references.
- Sources default to 4 and are bounded by the configured tab limit (2–8). Search-engine redirect pages, duplicates and the current host are skipped.
- Opened URLs are deduplicated, and tabs already open are reused instead of spawning duplicate renderer processes.
- Agent reads no longer leave infinite-scroll pages at the bottom: the extraction script restores the user's original scroll position afterwards.
- The agent is now instructed to gather **at least three independent sources** for research, comparisons, news, papers and fact-checking instead of stopping after one page.

### Paper & Document Workflow

- `append_paper_section({ heading, body })` writes long papers section by section and appends to an existing heading instead of regenerating the whole document.
- `read_paper({ paperId })` returns the full paper and its references so the agent can edit without overwriting the user's prose.
- `export_document({ target, format })` writes a real DOCX, PDF or self-contained HTML file directly to Downloads with a collision-safe name, so an agent run can finish the deliverable without a save dialog. PDF output uses Chromium's print-to-PDF on the shareable document styles.
- The agent prompt now requires a workspace paper (not a chat-only answer) when the user asks for a paper, report, essay or literature review, and requires export only when a file is requested.

### Interface Refresh

- A cohesive 0.5 visual layer: calmer surfaces, sharper type hierarchy, refined buttons, inputs, tabs, dialogs and research panes.
- The chat composer has a visible **Agent** toggle, so agent mode is discoverable instead of hidden behind a hint.
- New welcome copy and a one-click **Deep research** prompt that switches on agent mode and opens several sources.
- Chat responses normalise content-part arrays from providers, so text is never silently dropped.

### Reliability & Verification

- Foreground `open_tabs` aligns the agent's target tab with the last tab the user sees. Tool approvals use the targeted tab's origin.
- Read-only calls (`extract`, `screenshot`, `retrieve`) may repeat twice for identical arguments; mutating calls remain single-shot. Text-protocol mode recognises research/paper aliases and scalar arguments.
- Screenshot capture retries empty or unavailable compositor surfaces, then falls back to Chromium DevTools capture for background tabs.
- Verification run: **30/30 agent tools** executed through renderer IPC with individual screenshots; **14/14** continuous multi-tab workflow checks passed (open two tabs, switch, type, click, find, highlight, screenshot); **2/2** real approval-panel checks passed (allow and deny); **3/3** live model-driven agent scenarios passed; **8/8** AI sidebar/tab-strip dock checks passed across left, right, top and bottom. Motion and reduced-motion checks passed.
- Evidence: gitignored `e2e-artifacts/latest/report.json` and `e2e-artifacts/latest/gallery.html` (tool screenshots in `tool-screenshots/`, workflow, approvals, scenarios and positions).
- Tests (0.5.0 run): **72/72** unit tests passed; `npm run typecheck` and `npm run build` passed. Model smoke used local Ollama `ariadne-verify:latest`; deterministic search/research checks used the local fixture. Live public search remains nondeterministic. (Current suite: **97/97** — see 0.5.1.)

---

## Ariadne Studio — Design Canvas & Documents

Open Studio from the layers icon in the toolbar (or navigate to `ariadne://design` / `ariadne://docs`). One rail switches between Research, Design and Documents; all three stay mounted, so live sessions, undo history and editors survive page switches.

### Design canvas (`ariadne://design`)

- Figma-style infinite canvas: pan (Space / hand tool / middle-drag), zoom (Ctrl+wheel, toolbar, Ctrl+0 fit), select/move/resize layers, multi-select with Shift, undo/redo, keyboard creation tools (V select, H pan, R rectangle, O ellipse, F frame, T text, L line).
- Layers panel (visibility, lock, reorder, rename), pages, artboard size/background, inspector for geometry, fill, stroke, radius, opacity, rotation, shadow and text typography.
- **HTML → design pipeline:** paste or generate self-contained HTML and it converts into real editable layers (frames, text, shapes, images), not a flattened screenshot. The agent has the same `design_from_html` tool.
- **AI design generation:** describe a screen and the configured model returns HTML that is converted to editable layers. With no model configured (or if the model fails), a deterministic local layout engine builds the canvas from the prompt instead.
- **Revise in place:** the AI tab's **This page | New page | New design** segmented control (default *This page*) decides scope. *This page* sends the current page (or selected layer) to the model and applies validated operations — restyle, recolour, relayout, rewrite text — to the same page. Quick-action chips cover common asks like "fix alignment" and "darken palette".
- **Image break down:** *Break down into layers* on an image layer runs a vision model that reconstructs the artwork as a background fill plus separate editable text/shape layers (requires a vision-capable model).
- Export the active page as a 2× PNG.

### Documents (`ariadne://docs`)

- A real, layouted document editor — not an export endpoint. Block model with title/subtitles/headings, paragraphs, bullets, numbered lists, quotes, code, tables, images, page breaks and dividers; rich inline formatting (bold, italic, underline, links, inline code) with a sanitizer that keeps that formatting vocabulary and strips scripts/handlers/unsafe links.
- Page setup (US Letter / A4, margins), outline panel, word count, autosave, undo/redo, Enter-to-split and Backspace-to-merge block editing.
- **Real DOCX round-trip:** import existing `.docx` files (headings, genuine Word list numbering, tables, images, links, page breaks) and export `.docx` files that Word, LibreOffice, Pages and Google Docs open with correct styles, lists, tables and footer page numbers. Every edit also updates an automatic `.docx` mirror in the Ariadne documents folder.
- **AI writing:** describe a document and the configured model drafts finished Markdown prose that becomes editable blocks; a structured local draft is the fallback when no model is available.
- **Block-anchored AI improve:** select a block (including tables and image captions) and use the anchored improve bar, inspector, context menu or slash menu to rewrite/restyle just that block in place. The AI panel offers **This block | This document | New document** — editing in place is the default.
- **Save over original:** documents imported from a `.docx` show a save-over-original action that writes edits back to the source file; importing the same file again reuses the existing document instead of duplicating it.

### Live collaboration

- **Multi-window:** every Studio window receives design/document updates live from the local stores.
- **LAN live sessions:** host from the Share button and send the `ariadne://live?...` invite to anyone running Ariadne on the same network (no account, no cloud). Guests receive the current document, then every edit plus presence and cursor positions; the host's relay is token-protected and revision-clocked so clients converge on the newest snapshot. Invite links also route through `ariadne://live` and auto-join the matching workspace.

### Agent tools

The automation agent can work in Studio directly, gated by the **edit workspaces, designs and documents** permission:

`design_list`, `design_read`, `design_create`, `design_apply`, `design_from_html`, `docs_list`, `docs_read`, `docs_create`, `docs_edit`, `docs_export` — the last writes a real `.docx` to Downloads.

### Long-run reliability

- Provider fetches now carry per-request abort controllers. A timeout on one request can no longer abort a newer request, and raw `AbortError: This operation was aborted` failures are normalised into clear `Request timeout` / `CANCELLED` errors before they reach retry logic or the UI.
- Default provider timeouts are 120s, retries stop immediately when the user presses Stop, and an agent run whose providers all fail now ends with a saved-work assistant message instead of rejecting and crashing the window.

---

## What's New in 0.4.1

- **Tool calling anywhere**: Agent mode now works directly from `ariadne://newtab` and `about:blank`, and Chat mode automatically detects and executes tool calls emitted in assistant messages via `parseToolCallsInContent`.
- **Reliable `find` highlighting**: Collects DOM text nodes before inserting `<mark>` tags, skips `<script>`, `<style>`, `<noscript>`, `<textarea>`, `<input>`, and existing `<mark>` nodes, highlights every occurrence per text node, and scrolls the first match into view.
- **RAG chunking & indexing fixes**: Uses accurate token estimation (`Math.ceil(len / 4)`), splits oversized paragraphs cleanly, skips dummy 1536-float embeddings when `embeddingProviderId === 'none'`, and batch-saves chunks.
- **Windows `EPIPE` crash fix**: Added async `error` listeners on `process.stdout`/`process.stderr` and `writableEnded` guards in `safe-logger.ts`.

---

## What's New in 0.4.0

Version 0.4.0 makes Ariadne a complete AI-native workspace:

### Chrome Web Store Extension Install
- Paste any extension ID, click **Install** — downloads and installs the `.crx` automatically (no manual unzip)
- Load unpacked folders, `.zip`, or `.crx` packages
- Popup and options pages open in native windows
- Extensions persist across restarts in `persist:ariadne` session

### DNS-over-HTTPS with Live Test
- Providers: Google, Cloudflare, Quad9, System (off)
- **Test DNS** button in Settings runs a real `session.resolveHost()` lookup
- Instant feedback — no restart required

### Real Threat Intelligence
- 36,000+ malicious hosts from URLhaus (mirror) + OpenPhish
- Auto-refresh every 30 min, manual refresh in Settings
- Local URL/host/hash checks + optional Google Safe Browsing API key
- Feed status panel shows last update, counts, and any errors

### Translation (Selected Text + Full Page)
- Right-click → **Translate selection** or **Translate page**
- In-place page translation with **Restore** button
- Google GTX endpoint, 34 languages
- Target language persists in Settings

### Bookmarks with Nested Folders
- Add folder, move bookmarks between folders via modal
- Drag-to-reorder in bookmarks bar
- Keyboard: `Ctrl+Shift+B` toggles bar

### Advanced RAG (Retrieval-Augmented Generation)
- **Off / This tab / All tabs** selector in AI sidebar
- Extracts page content, chunks, indexes with normalized BM25 ranking
- Pages read by the agent are indexed automatically, so `retrieve` can search every tab opened during a run
- Context injected into chat and agent requests with source citations
- Cached passages return instantly while stale pages refresh in the background

### Full-Page AI Research Workspace
- Open with the **expand** button or `Ctrl+Shift+E` — a ChatGPT-style full-page chat, not just a sidebar
- The agent opens multiple real browser tabs, reads them, and writes findings, sources and papers into a persistent session
- **Summary, Findings, Papers, References and Personality** pages, all editable by you or the agent
- Shareable findings link: `//ariadne/session/summary?session=…` (works from the address bar and in-app links)
- Mendeley-style source records with APA, MLA, Chicago, IEEE, Vancouver and Harvard formatting
- Citation tokens (`[[cite:source-id]]`) render to in-text citations plus a generated bibliography
- One-click **DOCX** export with title page, headings, tables, page numbers and references; self-contained HTML snapshot for sharing

### Multi-Tab Browser Agent
- Tools: `open_tabs`, `list_tabs`, `switch_tab`, `navigate`, `search`, `retrieve`, `click`, `type`, `select`, `check`, `uncheck`, `submit`, `fileUpload`, `extract`, `scroll`, `find`, `highlight`, `screenshot`, `wait`, plus workspace tools
- **Native tool calls first, text protocol fallback** — models and proxies that write calls as chat text (or reject the `tools` field) still execute real browser actions; JSON, XML, function syntax and single-argument calls are recovered and duplicates removed
- Live agent steps stream into chat, and the completed answer keeps a collapsed execution trace with tool calls, results and sources
- Real tabs for each research thread, including sites that present bot checks; the agent hands control back to you instead of pretending to be human
- Granular permissions in **Settings → Agent**: navigation, tabs, search, click, type, select, check, submit, upload, workspace edits, tab and step limits
- Runtime login barrier: the agent never types credentials or submits authentication forms, even when asked
- Persistent per-tool, per-site approvals with an easy reset list

### Local Personality Vault
- Obsidian-compatible Markdown notes in `userData/personality-vault`: Profile, Job preferences, Form answers, Writing style
- Used for job applications, form filling and document voice
- Credentials, one-time codes and government identifiers are deliberately never stored or auto-filled

### Multi-Pane Split View (2–4 panes)
- Real `WebContentsView` per pane — independent renderer, DevTools, crash isolation
- Grid (rows/columns), focus/expand/close individual panes
- `Ctrl+Shift+S` to split, `Ctrl+Shift+L` to flip layout

### Tab Detach & Merge
- Pull any tab into its own window (`Ctrl+Shift+M`)
- Move tabs between compatible windows (same partition/privacy mode)
- **Windows** button lists mergeable windows

### Windows Defender Download Scanning
- Real `MpCmdRun.exe` integration with fallback extension-risk check

---

## Browser Capabilities

| Component | Implementation |
|-----------|----------------|
| **Tab management** | Dockable rail (left, right, top, bottom) with drag-reorder, pin, mute, duplicate, reopen closed |
| **Split view** | 2–4 live `WebContentsView` panes; grid layout, focus/expand/close per pane |
| **Detach / merge** | Move tabs to new windows, move between windows, merge compatible windows |
| **Chrome extensions** | Load unpacked, `.zip`, `.crx`, install from Chrome Web Store by ID; popup/options windows; persist across restarts |
| **Google accounts** | Detect signed-in accounts, per-account settings snapshots with auto-apply |
| **Address bar** | URL entry, search detection, history/bookmark suggestions, custom search engines with keywords |
| **Navigation** | Back, forward, reload, stop, home, view source (`Ctrl+U`) |
| **Downloads** | Progress, pause/resume/cancel, open file/folder, retry, Defender scan |
| **Bookmarks** | Bar with nested folders; manager with add/edit/delete/move |
| **History** | Searchable, grouped by date, time-range filters, clear browsing data |
| **Settings** | 11 sections: General, Appearance, Search, Privacy, Security, Extensions, Account, Shortcuts, AI, Agent, About |
| **Research workspace** | Full-page AI chat plus session summary, findings, papers, references and personality vault |
| **Document export** | Formatted DOCX and self-contained shareable HTML from any session or paper |
| **New tab page** | Search box, top sites from history, recently closed tabs |
| **Find / zoom / print** | `Ctrl+F`, `Ctrl+/-`, `Ctrl+0`, `F11`, `Ctrl+P` |
| **Private windows** | Separate ephemeral `session.partition`, cleared on close |
| **Global shortcuts** | 30+ actions via application menu |
| **Tab isolation** | True `WebContentsView` per tab: independent renderer process, DevTools, crash isolation |
| **Status bar** | Loading state, zoom, security indicators, split-pane and account badges |
| **Session persistence** | SQLite history (1000 entries) survives restart |

---

## Workspace

### Dock the Tab Rail
Use the dock button in the tab rail or **Settings → Appearance → Tab strip position**.

| Dock | Behaviour |
|------|-----------|
| Left | Vertical tab rail on the left |
| Right | Vertical tab rail on the right |
| Top | Compact horizontal tab bar above the page |
| Bottom | Compact horizontal tab bar below the page |

### Split View
Open a second pane from:
- Split icon on a tab / toolbar
- Tab context menu → **Open in split view**
- `Ctrl+Shift+S`
- **View → Split View**

Add up to four tabs to the grid. Click a pane to focus, use pane header to expand/close. `Ctrl+Shift+L` flips grid between rows and columns.

### Detach and Merge
- Detach arrow on tab or `Ctrl+Shift+M` → new window
- Right-click tab → **Move tab to window** → send to another compatible window
- Drag tabs in rail to reorder
- **Windows** button lists compatible windows and merges them
- Compatibility = same session partition and privacy mode (normal/private never mixed)

Normal tabs keep live `WebContentsView` when moved — scroll position, form state, and page history survive. Private tabs reopen by URL.

### Install Extensions
1. **Settings → Extensions** (or puzzle button in toolbar)
2. **Load unpacked** → select folder with `manifest.json`
   - or **Install .crx / .zip** → select package file
   - or **Install from Chrome Web Store** → paste extension ID (e.g., `cjpalhdlnbpafiamejdnhcphjbkeiagm` for uBlock Origin) → **Install**
3. Reload/remove/open popup/options from same panel

Extensions load into `persist:ariadne` session and persist across restarts. Not available in private windows (isolated partitions).

### Google Account Settings Profiles
1. Sign in to Google in an Ariadne tab.
2. Open **Settings → Account → Detect Google accounts now**. Ariadne reads signed-in email addresses from the browser's existing Google cookies.
3. Save the current Ariadne settings under a detected email. Settings profiles are stored locally and can be applied from this page.
4. To change the Google account, use Google's own account switcher, then detect accounts again. Ariadne does not sign in to Google, change Google accounts, or save Google credentials.

Profiles cover selected Ariadne preferences only. They are not Google account backups.

### Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| New tab / window / private window | `Ctrl+T` / `Ctrl+N` / `Ctrl+Shift+N` |
| Close / reopen tab | `Ctrl+W` / `Ctrl+Shift+T` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Split view | `Ctrl+Shift+S` |
| Flip split layout | `Ctrl+Shift+L` |
| Detach tab to new window | `Ctrl+Shift+M` |
| Focus address bar | `Ctrl+L` |
| Find in page | `Ctrl+F` |
| Reload / force reload | `Ctrl+R` / `Ctrl+Shift+R` |
| Back / forward | `Alt+Left` / `Alt+Right` |
| History / downloads | `Ctrl+H` / `Ctrl+J` |
| Bookmarks bar / AI sidebar | `Ctrl+Shift+B` / `Ctrl+Shift+A` |
| Full-page AI workspace | `Ctrl+Shift+E` |
| Zoom in / out / reset | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Full screen / print | `F11` / `Ctrl+P` |
| View source / DevTools | `Ctrl+U` / `F12` |

---

## AI Layer

The AI system is local-first and runs entirely in the trusted main process.

| Feature | Status | Detail |
|---------|--------|--------|
| Provider adapters | 14 | OpenAI, Anthropic, Mistral, OpenRouter, Groq, Together, DeepSeek, xAI, Perplexity, Gemini, Cohere, 9Router, LM Studio, Ollama/Custom |
| Credential storage | keytar | Keys never touch the renderer; stored in OS keychain |
| Multi-key per provider | Yes | Unlimited keys with round-robin and backoff |
| Auto-fallback | Yes | Key rotation, exponential backoff (1s–10s), provider fallback |
| Model slot routing | 5 slots | fastBrowsing, research, reasoning, coding, verification |
| Streaming chat sidebar | Yes | Stop button, source citations for cross-tab context |
| Full-page AI workspace | Yes | ChatGPT-style chat surface with live research brief, sessions and tabs |
| Cross-tab RAG | BM25 | Extracts pages, chunks, ranks with normalized BM25, answers with citations; agent and deep-research reads are indexed automatically |
| Research store | Yes | Session summary, findings, papers and references persisted locally as JSON |
| Citation engine | 6 styles | APA, MLA, Chicago, IEEE, Vancouver, Harvard; author-date and numeric |
| DOCX / PDF / HTML export | Yes | Dependency-free OOXML writer; editable Word output, Chromium print-to-PDF, shareable web snapshot, and agent export straight to Downloads |
| Deep research | Yes | `research({ query, maxSources })` searches, opens several background tabs, reads and indexes every page, and saves references in one call |
| Paper editing | Incremental | `read_paper` + `append_paper_section` let the agent extend long papers without regenerating existing prose |
| Personality vault | Yes | Obsidian-style Markdown in the local profile folder |
| Agent runtime | 30 tools | Multi-tab deep research, RAG retrieval, extraction, forms, workspace editing, paper export, login handoff |
| Permissions | Granular | Per-action capability flags, per-site approvals, runtime login barrier |
| Page extraction | Injected script | Static pages plus client-rendered pages after a short settle; restores scroll position; limited on closed Shadow DOM and virtualised lists |
| Model discovery | Yes | Discover Models calls /v1/models |
| Ariadne Search | Yes | Privacy-focused aggregator (DuckDuckGo + Brave) |
| Document viewing | Yes | PDF, DOCX text extraction; XLSX table rendering |

### RAG Modes
- **Off** — no cross-tab context
- **This tab** — ingests and queries only the active tab
- **All tabs** — ingests and queries all non-private tabs

Context is injected into normal chat and agent requests with source citations (tab title, URL). The first query on a cold cache reads the selected pages with a hard deadline; later queries answer immediately and refresh stale pages in the background. When the agent extracts a page, that page is ingested too, so a follow-up `retrieve` call can search tabs the agent opened itself. Private tabs are never ingested.

### Research Workflow

1. Open the full workspace (`Ctrl+Shift+E`) and describe a research question in agent mode, or press **Deep research** in the chat composer.
2. The agent calls `research()` — it searches, opens several real tabs in the background, reads every page and records citation-ready sources automatically. It gathers at least three independent sources for research tasks.
3. Ask follow-up questions or use `retrieve` for exact passages across everything read so far.
4. Open **Summary** to edit the brief in Markdown. The agent sees your edits on its next run.
5. Open **References** to correct metadata, then add citations to a paper with `[[cite:source-id]]` or use **Insert citation**.
6. Open **Papers** to draft sections, preview the formatted document, and choose a citation style. The agent can extend a paper incrementally with `append_paper_section` and reread it with `read_paper`.
7. Use **Copy share link**, **Export DOCX**, **Export PDF**, **Save shareable HTML**, or ask the agent to `export_document`; files are written to Downloads.

Everything is stored locally under the app's `userData` folder:
- `research/sessions.json` — sessions, findings, sources and papers
- `personality-vault/*.md` — profile and writing preferences

### Agent Permissions

**Settings → Agent** separates capability from approval:

- **Research without prompts** — navigation, search, opening tabs and the deep-research sweep run autonomously.
- **Ask before every form action** — click, type, select and check pause for approval.
- **Page permissions** — each action can be disabled entirely; submit and upload are off by default.
- **Always allow / deny** decisions are remembered per tool and site, and can be cleared from the same page.
- **Login barrier** — password fields, account forms and authentication submits are blocked at runtime. The agent asks you to sign in with `request_user_action`, then continues from the current page.

The personality vault is plain Markdown, so you can edit it here, in Obsidian, or in any text editor. It is never used for passwords, one-time codes or government identifiers.

---

## Security & Privacy

| Feature | Implementation | Status |
|---------|----------------|--------|
| **Safe Browsing** | Local URL/host/hash lists from URLhaus mirror + OpenPhish; optional Google Safe Browsing API key; live lookups run on main-frame/sub-frame navigations only | Real |
| **HTTPS-Only** | `webRequest.onBeforeRequest` upgrade | Yes |
| **Insecure warnings** | HTTP warning banner | Yes |
| **DNS-over-HTTPS** | Chromium `configureHostResolver` (Google, Cloudflare, Quad9, System) with live test | Yes |
| **Password breach check** | HIBP k-anonymity (SHA-1 prefix) | Yes |
| **Ad/tracker blocker** | `declarativeNetRequest` with EasyList (limited on custom partitions) + `webRequest` fallback; never cancels top-level navigations | Partial |
| **Security headers** | Adds `nosniff` and `Referrer-Policy` only when absent; never injects or duplicates a CSP | Yes |
| **Certificate manager** | Opens `chrome://settings/certificates` | Yes |
| **Renderer sandbox** | `sandbox: true`, `contextIsolation: true` | Enforced |
| **IPC validation** | Sender checks on sensitive handlers | Enforced |
| **Private windows** | Unique ephemeral partition per window | Yes |

**API keys** remain in main process and OS keychain. Cross-tab context stays local unless explicitly sent through **Ask AI**.

---

## Benchmarks

> Baseline measurements from version 0.3.1 on Windows 11, 16 GB RAM, Ryzen 7 5800X. Versions 0.4.x–0.5.0 add no background services — profile expected to remain in the same range.

### Cold Startup (lower is better)

| Browser | Average | Runs |
|---------|---------|------|
| **Firefox** | **484 ms** | 483, 483, 485 |
| **Ariadne** | **489 ms** | 481, 484, 501 |
| Edge | 614 ms | 599, 604, 640 |
| Chrome | 640 ms | 627, 636, 656 |

Ariadne starts essentially level with Firefox, faster than Edge/Chrome.

### Idle Memory — One Tab (lower is better)

| Browser | RSS | Processes | vs Chrome |
|---------|-----|-----------|-----------|
| **Firefox** | **314 MB** | 6 | 0.22x |
| **Ariadne** | **318 MB** | **4** | **0.22x (4.6x less)** |
| Edge | 642 MB | 8 | 0.44x |
| Chrome | 1,454 MB | 12 | 1.00x |

Ariadne: one main + one renderer per tab. Chrome/Edge spawn GPU, network, audio, extension processes by default.

### App Size
Electron baseline ~110 MB Chromium + Node.js + native modules. NSIS installer ~150 MB.

---

## Quick Start

### Requirements
- Windows 11
- Node.js 20+
- 16 GB RAM recommended

### Build and Run
```bash
npm install

# Build main process and renderer
npm run build:electron
npm run build:renderer

# Run the browser
npm start
```

For development: `npm run dev` rebuilds Electron side and launches.

### Package Windows Installer
```bash
npm run dist:win
```
Output: `dist-electron/Ariadne Browser Setup 0.5.1.exe` (or current version)  
Code signing not configured — Windows shows unknown publisher warning.

### AI Setup
1. **Settings → AI** or `Ctrl+Shift+A`
2. Add a provider. Local options need no API key:
   - **LM Studio**: start server, use `http://localhost:1234/v1`
   - **Ollama**: use `http://localhost:11434` (native API detected)
   - **9Router**: `npx 9router --no-browser --log`, use `http://localhost:20128/v1`
3. For cloud providers, add API key when prompted (stored in OS keychain)
4. Assign models to the five task slots
5. Open the AI sidebar (`Ctrl+Shift+A`) for quick questions, or the full workspace (`Ctrl+Shift+E`) for research
6. In **Settings → Agent**, choose which page actions the agent may take and whether forms need approval

### Auto-Detection (Ollama & LM Studio)
On first launch (or when no providers are configured), Ariadne automatically checks for running local servers:
- **Ollama** at `http://localhost:11434` — queries `/api/tags` for available models
- **LM Studio** at `http://localhost:1234/v1/models` — queries the OpenAI-compatible endpoint

If detected, the provider is added and enabled automatically with its discovered models. You can review or disable it in **Settings → AI**. No manual configuration needed for local models.

Agent mode works with any model. Models that advertise native tool calling use the OpenAI/Ollama tool API; models without it (or proxies that reject `tools`) use the text tool protocol, where Ariadne recovers tool calls from the model's message and executes them. The sidebar labels this as **Text protocol**.

### Local Ollama Example
```bash
ollama serve
ollama pull qwen3.5:4b
npm start
```

---

## AI Providers

| Provider | Type | Base URL | API Key |
|----------|------|----------|---------|
| OpenAI | `openai` | `https://api.openai.com/v1` | Required |
| Anthropic | `anthropic` | `https://api.anthropic.com/v1` | Required |
| Mistral | `mistral` | `https://api.mistral.ai/v1` | Required |
| OpenRouter | `openrouter` | `https://openrouter.ai/api/v1` | Required |
| Groq | `groq` | `https://api.groq.com/openai/v1` | Required |
| Together AI | `together` | `https://api.together.xyz/v1` | Required |
| DeepSeek | `deepseek` | `https://api.deepseek.com/v1` | Required |
| xAI (Grok) | `xai` | `https://api.x.ai/v1` | Required |
| Perplexity | `perplexity` | `https://api.perplexity.ai` | Required |
| Google Gemini | `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | Required |
| Cohere | `cohere` | `https://api.cohere.com/v2` | Required |
| 9Router | `9router` | `https://api.9router.com/v1` or `http://localhost:20128/v1` | Optional |
| LM Studio | `lmstudio` | `http://localhost:1234/v1` | Optional |
| Ollama | `ollama` | `http://localhost:11434` | Optional |
| Custom | `custom` | Any OpenAI-compatible endpoint | Optional |

**Multi-key behaviour:** On `429`/`401`/`403`, registry rotates to next key with exponential backoff (1s, 2s, 4s, 8s, capped 10s). If all keys exhausted, falls back to next enabled provider preserving conversation context.

---

## Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│ MAIN PROCESS (TRUSTED)                                               │
│                                                                      │
│  Providers        Agent Tools        Credentials       Workspace     │
│  multi-key        deep research      keytar            windows/tabs  │
│  fallback         paper authoring     OS keychain       split layout  │
│  rotation         forms + export      in-memory state   detach/merge  │
│                                                                      │
│  Research store (sessions/findings/papers)   DOCX/PDF/HTML exporter    │
│  Personality vault (Markdown)               Tool approvals (per site) │
│  Extensions (persist:ariadne)               Account profiles (Google) │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ validated IPC (sender checks)
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ RENDERER (SANDBOXED, CONTEXT-ISOLATED)                               │
│                                                                      │
│  React workspace shell       WebContentsView per tab                 │
│  tab rail, split grid        isolated renderer process               │
│  address bar, settings       independent DevTools and crash scope    │
│                                                                      │
│  No AI logic, no API keys, no Node integration                       │
└──────────────────────────────────────────────────────────────────────┘
```

**Why separation matters:**
- Renderer compromise cannot extract API keys (keys never leave main process)
- Cross-tab context stays local unless explicitly sent through **Ask AI**
- BM25 retrieval is deterministic and offline-capable
- Sandbox + context isolation enforced: no `nodeIntegration`, no `require` in renderer
- Each tab = separate `WebContentsView` → one crashed page doesn't take down workspace

---

## Project Structure

```text
src/
├── main/
│   ├── index.ts               # App entry, IPC, windows, workspace, accounts, extensions
│   ├── tabs.ts                # Tab state, ownership, SQLite history
│   ├── security.ts            # HTTPS, adblock, breach check, DoH, threat feeds, safe headers
│   ├── extensions.ts          # Extension manager (unpacked, .crx/.zip, CWS install)
│   ├── accounts.ts            # Google account detection, profile store
│   ├── menu.ts                # Application menu, keyboard shortcuts
│   ├── e2e-agent.ts           # E2E harness (drives real UI with real model)
│   ├── ai/                    # AI system
│   │   ├── index.ts           # AISystem facade
│   │   ├── registry.ts        # ProviderRegistry: multi-key, fallback, retry
│   │   ├── credentials.ts     # keytar secure storage
│   │   ├── provider.ts        # ProviderAdapter and BaseProvider
│   │   ├── agent-tools.ts     # Deep research, forms, paper tools, export, login guard
│   │   ├── tool-approvals.ts  # Persistent per-tool/per-site decisions
│   │   ├── providers/         # 14 provider implementations
│   │   └── context/           # Cross-tab intelligence (BM25, extraction, QA)
│   ├── research/              # Research sessions, findings, papers, DOCX/PDF/HTML export
│   ├── personality/           # Obsidian-compatible local Markdown vault
├── preload.ts                 # contextBridge IPC surface
├── shared/                    # Shared utilities and types
│   ├── tool-calls.ts          # Recovery parser for text-embedded tool calls
│   └── retrieval.ts           # Normalized BM25 ranker for agent RAG
├── tests/                     # Context pipeline, retrieval and parser tests
└── renderer/
    ├── main.tsx               # App shell, split state, internal routes, view layout
    ├── styles.css             # Theme, rail, split grid, settings, research workspace
    └── components/            # TabStrip, SplitWorkspace, SettingsPage, ChatSidebar,
                               # research/AiWorkspace, research/ResearchPage
```

---

## Verified Features

Unit tests and selected Electron flows are verified. Do not treat the full tool list as end-to-end tested; the checked-in live harness currently covers three tasks.

### Unit Tests
```bash
npm test                 # 97 tests: context pipeline, retrieval, tool-call recovery, agent loop, provider adapters, Studio block conversion, image break-down
```

### Electron E2E Agent Harness

`src/main/e2e-agent.ts` runs when `ARIADNE_E2E_DIR` is set. It includes three model-driven smoke scenarios and a deterministic IPC pass over all 30 registered tools.

Latest local run (`richardyoung/frognano-4b-2609:Q6_K`):

- **Model-driven smoke:** 3/3 passed (navigation/read, form interaction, search/extract).
- **Deterministic tool run:** 30/30 succeeded, including viewport screenshot capture.
- **Approvals:** every approval-gated tool emitted the expected approval event; export used HTML and completed.
- **External dependency:** `search` and `research` queried live Wikipedia; their data/results are not deterministic.
- **Report:** `C:\Users\BRAVO\AppData\Local\Temp\opencode\ariadne-tools-e2e3\report.json`.
- **Checks:** `npm run typecheck`, `npm test` (97/97 in current suite; 72/72 at 0.5.0), and `npm run build` passed.

This deterministic pass covers every registered tool through renderer IPC; it is not a substitute for deterministic external search data or broader cross-platform UI testing.

### Features Verified

#### Agent Mode
- **Zero-argument calls**: `list_tabs()`, `read_session()`, `extract()` recover correctly
- **ReAct format**: `Action: tool_name\nAction Input: {}` parsed and executed
- **Broken call recovery**: Unparseable markup triggers auto-retry, then plain-text explanation
- **Text protocol**: parser/agent-loop unit tests cover fallback, aliases, scalar calls, retries and native/tool-call recovery.
- **Deep research**: runtime tool call passed; source results depend on live search. ScienceDirect-specific flow remains unverified.
- **Paper workflow**: write, append, read, and HTML export tools passed runtime checks; full DOCX/PDF UI workflows remain unverified.
- **Tool approvals**: current runtime pass verified approval events for each approval-gated tool.
- **Live local-model smoke test**: 3/3 scenarios passed.

#### UI Components
- **AI sidebar**: Toggle (`Ctrl+Shift+A`), composer, chat history, agent trace
- **Full-page workspace**: `Ctrl+Shift+E`, sessions, findings, papers, references, summary
- **Settings panels**: AI providers, Agent permissions, extensions, DNS, threat feeds, adblock allowlist
- **Tab strip**: Dockable (left/right/top/bottom), pin, mute, duplicate, close/reopen
- **Split view**: 2–4 panes with grid layout (`Ctrl+Shift+S`, `Ctrl+Shift+L`)
- **Detach/merge**: `Ctrl+Shift+M` for window move, Windows button for merge

#### Security & Privacy
- **Local threat feeds**: URLhaus (mirror) + OpenPhish, auto-refresh 30 min, manual refresh
- **DNS-over-HTTPS**: Google, Cloudflare, Quad9, System (off), live test button
- **Ad/tracker blocking**: `declarativeNetRequest` + `webRequest` fallback, allowlist management, top-level navigations always allowed
- **Browser-safe headers**: Adds `nosniff`/`Referrer-Policy` only when missing and never duplicates a site's CSP
- **Password breach check**: HIBP k-anonymity (SHA-1 prefix)
- **HTTPS-Only**: Automatic upgrade via `webRequest.onBeforeRequest`
- **Insecure warnings**: HTTP warning banner
- **Renderer sandbox**: `contextIsolation: true`, no `nodeIntegration`
- **IPC validation**: Sender checks on sensitive handlers

#### Extensions
- **Install from Chrome Web Store**: Paste extension ID, automatic `.crx` download and install
- **Load unpacked**: Folder with `manifest.json`
- **Load .zip / .crx**: File picker for package installation
- **Popup/options windows**: Native windows, DevTools available
- **Persist across restarts**: `persist:ariadne` session

#### Automation

Latest live Electron run: 3/3 smoke tasks and all 30 deterministic tool checks passed with `richardyoung/frognano-4b-2609:Q6_K`. Approval events and HTML export passed; search/research used live Wikipedia. Report: `C:\Users\BRAVO\AppData\Local\Temp\opencode\ariadne-tools-e2e4\report.json`.

### Build & Run

---

## Advantages & Limitations

### Advantages

| Area | Detail |
|------|--------|
| **Security** | API keys in OS keychain, never in renderer |
| **Privacy** | Local-first AI with Ollama/LM Studio; no telemetry |
| **Tab isolation** | `WebContentsView` per tab with independent process isolation |
| **Workspace** | Dockable rail, 2–4 pane split view, multi-window tab movement |
| **AI integration** | Agent tools run in trusted main process |
| **Cross-tab RAG** | BM25 retrieval across open tabs, offline and deterministic |
| **DNS control** | Cloudflare, Google, Quad9, or system DNS with live test |
| **Idle memory** | Lower than Chrome in one-tab baseline |
| **Startup** | Comparable to Firefox in cold-start baseline |

### Limitations

| Area | Detail |
|------|--------|
| **Extensions** | Unpacked folders, `.zip`, `.crx`, CWS install-by-ID; no direct CWS search API |
| **Private extensions** | Unavailable in private windows (isolated partitions) |
| **App size** | Electron baseline ~130 MB + app code + native modules |
| **Memory baseline** | Node.js + Chromium costs more per tab than native browser |
| **Video codecs** | Proprietary H.264/HEVC may require custom ffmpeg build |
| **DRM/EME** | No Widevine → Netflix/Spotify unsupported |
| **Platform** | Windows 11 only |
| **Auto-updater** | Disabled; no release feed configured |
| **Agent UX** | Approval prompts plus remembered per-tool/per-site decisions; no bulk import/export of approval rules |
| **Research scale** | Sessions are JSON files intended for personal research volumes; very large libraries will be slower than a dedicated reference manager |
| **Bot checks** | The agent never attempts to defeat CAPTCHAs or "not human" checks; it hands control back to you |
| **Extraction** | Fails on closed Shadow DOM and heavily virtualised lists; heavy SPAs are read after a rendering pause and infinite-scroll pages are restored to their original scroll position |
| **Google profiles** | Only settings synchronised; Google session belongs to Chromium profile |

---

## License

MIT