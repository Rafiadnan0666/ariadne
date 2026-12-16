# Ariadne Browser

<img src="build/icon.svg" alt="Ariadne Browser Logo" width="128" height="128">

> **AI-native desktop browser with multi-pane workspace, cross-tab intelligence, and autonomous agent runtime**

---

## Quick Start

### Requirements
- Windows 11
- Node.js 20+
- 16 GB RAM recommended

### Build and Run
```bash
npm install
npm run build:electron
npm run build:renderer
npm start
```
For development: `npm run dev` rebuilds the Electron side and launches.

### Package Windows Installer
```bash
npm run dist:win
```
Output: `dist-electron/Ariadne Browser Setup <version>.exe` (current version).
> ⚠️ Code signing is **not configured** — Windows will show an unknown publisher warning. Sign after installing the required certificates.

### AI Setup
1. Open **Settings → AI** or press `Ctrl+Shift+A`.
2. Add a provider. Local options need no API key:
   - **LM Studio**: start server, use `http://localhost:1234/v1`
   - **Ollama**: use `http://localhost:11434` (native API detected)
   - **9Router**: `npx 9router --no-browser --log`, use `http://localhost:20128/v1`
3. For cloud providers, add your API key when prompted (stored in OS keychain).
4. Assign models to the five task slots.
5. Open the AI sidebar (`Ctrl+Shift+A`) for quick questions, or the full workspace (`Ctrl+Shift+E`) for research.
6. In **Settings → Agent**, choose which page actions the agent may take and whether forms require approval.

### Auto-Detection (Ollama & LM Studio)
On first launch (or when no providers are configured), Ariadne automatically checks for running local servers:
- **Ollama** at `http://localhost:11434` — queries `/api/tags` for available models
- **LM Studio** at `http://localhost:1234/v1/models` — queries the OpenAI-compatible endpoint

If detected, the provider is added and enabled automatically with its discovered models. Review or disable it in **Settings → AI**. No manual configuration needed for local models.

### Local Ollama Example
```bash
ollama serve
ollama pull qwen3.5:4b
npm start
```

---

## Workspace

### Dock the Tab Rail
Use the dock button in the tab rail or **Settings → Appearance → Tab strip position**.

| Dock | Behaviour |
|-----|-----------|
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

Add up to four tabs to the grid. Click a pane to focus, expand/close via the header. `Ctrl+Shift+L` flips the grid between rows and columns.

### Detach and Merge
- Detach arrow on a tab or `Ctrl+Shift+M` → new window
- Right-click tab → **Move tab to window** → send to another compatible window
- Drag tabs in the rail to reorder
- **Windows** button lists compatible windows and merges them
- Compatibility = same session partition and privacy mode (normal/private never mixed).

Normal tabs keep live `WebContentsView` when moved — scroll position, form state, and history survive. Private tabs reopen by URL.

### Install Extensions
1. **Settings → Extensions** (or puzzle button in toolbar)
2. **Load unpacked** → select folder containing `manifest.json`
   - or **Install .crx / .zip** → pick package file
   - or **Install from Chrome Web Store** → paste extension ID (e.g., `cjpalhdlnbpafiamejdnhcphjbkeiagm` for uBlock Origin) → **Install**
3. Reload/remove/open popup/options from the same panel.

Extensions load into the `persist:ariadne` session and persist across restarts. Not available in private windows (isolated partitions).

### Google Account Settings Profiles
1. Sign in to Google in an Ariadne tab.
2. Open **Settings → Account → Detect Google accounts now**. Ariadne reads signed-in email addresses from the browser's existing Google cookies.
3. Save the current Ariadne settings under the detected email. Settings profiles are stored locally and can be applied from this page.
4. To change the Google account, use Google's own account switcher, then detect accounts again. Ariadne does **not** sign in to Google, change Google accounts, or save Google credentials.

Profiles cover selected Ariadne preferences only — they are **not** Google account backups.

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

The AI system runs entirely in the trusted main process.

| Feature | Status | Detail |
|---------|--------|--------|
| Provider adapters | 14 | OpenAI, Anthropic, Mistral, OpenRouter, Groq, Together, DeepSeek, xAI, Perplexity, Gemini, Cohere, 9Router, LM Studio, Ollama/Custom |
| Credential storage | keytar | Keys never touch the renderer; stored in OS keychain |
| Multi-key per provider | Yes | Unlimited keys with round-robin and backoff |
| Auto-fallback | Yes | Key rotation, exponential backoff (1–10 s), provider fallback |
| Model slot routing | 5 slots | fastBrowsing, research, reasoning, coding, verification |
| Streaming chat sidebar | Yes | Stop button, source citations for cross-tab context |
| Full-page AI workspace | Yes | ChatGPT-style surface with live research brief, sessions and tabs |
| Cross-tab RAG | BM25 | Extracts pages, chunks, ranks with normalized BM25, answers with citations; agent and deep-research reads indexed automatically |
| Research store | Yes | Session summary, findings, papers and references persisted locally as JSON |
| Citation engine | 6 styles | APA, MLA, Chicago, IEEE, Vancouver, Harvard; author-date and numeric |
| DOCX / PDF / HTML export | Yes | Dependency-free OOXML writer; editable Word output, Chromium print-to-PDF, shareable web snapshot, and agent export straight to Downloads |
| Deep research | Yes | `research({ query, maxSources })` searches, opens several background tabs, reads and indexes every page, saves references in one call |
| Paper editing | Incremental | `read_paper` + `append_paper_section` extend long papers without regenerating prose |
| Personality vault | Yes | Obsidian-style Markdown in the local profile folder |
| Agent runtime | 30 tools | Multi-tab deep research, RAG retrieval, extraction, forms, workspace editing, paper export, login handoff |
| Permissions | Granular | Per-action capability flags, per-site approvals, runtime login barrier |
| Page extraction | Injected script | Static pages plus client-rendered pages after settle; restores scroll position; limited on closed Shadow DOM and virtualised lists |
| Model discovery | Yes | Discover Models calls `/v1/models` |
| Ariadne Search | Yes | Privacy-focused aggregator (DuckDuckGo HTML + Bing + Brave) with redirect unwrapping, HTML-entity decoding and cross-engine dedupe |

---

## Security & Privacy

| Feature | Implementation | Status |
|---------|----------------|--------|
| Safe Browsing | Local URL/host/hash lists (URLhaus mirror + OpenPhish); optional Google Safe Browsing API key; live lookups on main-frame/sub-frame navigations only | Real |
| HTTPS-Only | `webRequest.onBeforeRequest` upgrade | Yes |
| Insecure warnings | HTTP warning banner | Yes |
| DNS-over-HTTPS | Chromium `configureHostResolver` (Google, Cloudflare, Quad9, System) with live test | Yes |
| Password breach check | HIBP k-anonymity (SHA-1 prefix) | Yes |
| Ad/tracker blocker | `declarativeNetRequest` with EasyList (limited on custom partitions) + `webRequest` fallback; never cancels top-level navigations | Partial |
| Security headers | Adds `nosniff` and `Referrer-Policy` only when absent; never injects or duplicates a CSP | Yes |
| Certificate manager | Opens `chrome://settings/certificates` | Yes |
| Renderer sandbox | `sandbox: true`, `contextIsolation: true` | Enforced |
| IPC validation | Sender checks on sensitive handlers | Enforced |
| Private windows | Unique ephemeral partition per window | Yes |

**API keys remain in the main process and OS keychain.** Cross-tab context stays local unless explicitly sent through **Ask AI**.

---

## Benchmarks

Baseline measurements from v0.3.1 on Windows 11, 16 GB RAM, Ryzen 7 5800X. Versions 0.4.x–0.5.0 add no background services — expect similar ranges.

### Cold Startup (lower is better)

| Browser | Average | Runs |
|---------|---------|------|
| Firefox | 484 ms | 483, 483, 485 |
| **Ariadne** | **489 ms** | 481, 484, 501 |
| Edge | 614 ms | 599, 604, 640 |
| Chrome | 640 ms | 627, 636, 656 |

Ariadne starts essentially level with Firefox, faster than Edge/Chrome.

### Idle Memory — One Tab (lower is better)

| Browser | RSS | Processes | vs Chrome |
|---------|-----|-----------|-----------|
| Firefox | 314 MB | 6 | 0.22× |
| **Ariadne** | **318 MB** | **4** | **0.22× (4.6× less)** |
| Edge | 642 MB | 8 | 0.44× |
| Chrome | 1,454 MB | 12 | 1.00× |

Ariadne: one main + one renderer per tab. Chrome/Edge spawn GPU, network, audio, extension processes by default.

### App Size
Electron baseline ~110 MB Chromium + Node.js + native modules. NSIS installer ~150 MB.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ MAIN PROCESS (TRUSTED)                                               │
│  Providers        Agent Tools        Credentials       Workspace     │
│  multi-key        deep research      keytar            windows/tabs  │
│  fallback         paper authoring     OS keychain       split layout  │
│  rotation         forms + export      in-memory state   detach/merge  │
│                                                                      │
│  Research store (sessions/findings/papers)   DOCX/PDF/HTML exporter    │
│  Personality vault (Markdown)               Tool approvals (per site) │
│  Extensions (persist:ariadne)               Account profiles (Google) │
└──────────────────────────────────────────────────────────────────────┘
                                 │ validated IPC (sender checks)
                                 ▼
┌──────────────────────────────────────────────────────────────────────┐
│ RENDERER (SANDBOXED, CONTEXT-ISOLATED)                               │
│  React workspace shell       WebContentsView per tab                 │
│  tab rail, split grid        isolated renderer process               │
│  address bar, settings       independent DevTools and crash scope    │
│                                                                      │
│  No AI logic, no API keys, no Node integration                       │
└──────────────────────────────────────────────────────────────────────┘

**Why separation matters:**
- Renderer compromise cannot extract API keys (keys never leave main process)
- Cross-tab context stays local unless explicitly sent through **Ask AI**
- BM25 retrieval is deterministic and offline-capable
- Sandbox + context isolation enforced: no `nodeIntegration`, no `require` in renderer
- Each tab = separate `WebContentsView` → one crashed page doesn't take down workspace
```

---

## Project Structure

```
src/
├── main/
│   ├── index.ts          # App entry, IPC, windows, workspace, accounts, extensions
│   ├── tabs.ts           # Tab state, ownership, SQLite history
│   ├── security.ts       # HTTPS, adblock, breach check, DoH, threat feeds, safe headers
│   ├── extensions.ts     # Extension manager (unpacked, .crx/.zip, CWS install)
│   ├── accounts.ts       # Google account detection, profile store
│   ├── menu.ts           # Application menu, keyboard shortcuts
│   ├── e2e-agent.ts      # E2E harness (drives real UI with real model)
│   ├── ai/              # AI system
│   │   ├── index.ts      # AISystem facade
│   │   ├── registry.ts   # ProviderRegistry: multi-key, fallback, retry
│   │   ├── credentials.ts # keytar secure storage
│   │   ├── provider.ts   # ProviderAdapter and BaseProvider
│   │   ├── agent-tools.ts # Deep research, forms, paper tools, export, login guard
│   │   ├── tool-approvals.ts # Persistent per-tool/per-site decisions
│   │   ├── providers/    # 14 provider implementations
│   │   └── context/      # Cross-tab intelligence (BM25, extraction, QA)
│   ├── research/         # Research sessions, findings, papers, DOCX/PDF/HTML export
│   ├── personality/      # Obsidian-compatible local Markdown vault
├── preload.ts             # contextBridge IPC surface
├── shared/                # Shared utilities and types
│   ├── tool-calls.ts      # Recovery parser for text-embedded tool calls
│   └── retrieval.ts       # Normalized BM25 ranker for agent RAG
├── tests/                 # Context pipeline, retrieval and parser tests
└── renderer/
    ├── main.tsx            # App shell, split state, internal routes, view layout
    ├── styles.css          # Theme, rail, split grid, settings, research workspace
    └── components/         # TabStrip, SplitWorkspace, SettingsPage, ChatSidebar,
                                   # research/AiWorkspace, research/ResearchPage
```

---

## Verified Features

Unit tests and selected Electron flows are verified. Do not treat the full tool list as end-to-end tested; the checked-in live harness currently covers three tasks.

### Unit Tests
```bash
npm test                 # 120 tests pass, 4 skipped (Electron-dependent): context pipeline, retrieval, tool-call recovery, agent loop (timeout/cancel), search result parsing/ranking, provider adapters, Studio block conversion, ordered lists, design templates, image break-down, PPTX writer
```

### Electron E2E Agent Harness
`src/main/e2e-agent.ts` runs when `ARIADNE_E2E_DIR` is set. Includes three model-driven smoke scenarios and a deterministic IPC pass over all 30 registered tools.

Latest local run (`richardyoung/frognano-4b-2609:Q6_K`):
- Model-driven smoke: 3/3 passed
- Deterministic tool run: 30/30 succeeded (viewport screenshots)
- Approvals: every gated tool emitted expected events; HTML export completed
- External dependency `search`/`research` queried live Wikipedia (non-deterministic)
- Report: `C:\Users\BRAVO\AppData\Local\Temp\opencode\ariadne-tools-e2e3\report.json`
- Checks: typecheck, test (120/124, 115/115 at 0.5.1), build all passed.

This deterministic pass covers every registered tool through renderer IPC; not a substitute for external search data.

### Features Verified
#### Agent Mode
- Zero-argument calls recover correctly
- ReAct format parsed and executed
- Broken-call recovery auto-retries
- Text protocol fallback covered
- Deep research runtime tool call passes
- Paper workflow write/append/read/export tools pass
- Tool approvals verified for each gated tool
- Live local-model smoke test 3/3 passed

#### UI Components
- AI sidebar toggle, composer, chat history, agent trace
- Full-page workspace, sessions, findings, papers, references, summary
- Settings panels, AI providers, Agent permissions, extensions, DNS, threat feeds, ad-block allowlist
- Tab strip (dockable, pin, mute, duplicate, close/reopen), split view, detach/merge

#### Security & Privacy
- Local threat feeds (URLhaus + OpenPhish), auto-refresh 30 min
- DNS-over-HTTPS, ad/tracker blocking, browser-safe headers, password breach check, HTTPS-only, sandbox, IPC validation, private windows

#### Extensions
- Install from Chrome Web Store, load unpacked/zip/crx, popup/options windows, persist across restarts

#### Automation
- Latest live Electron run: 3/3 smoke tasks + all 30 deterministic tool checks passed with `richardyoung/frognano-4b-2609:Q6_K`

---

## Advantages & Limitations

### Advantages
| Area | Detail |
|------|--------|
| Security | API keys in OS keychain, never in renderer |
| Privacy | Local-first AI with Ollama/LM Studio; no telemetry |
| Tab isolation | `WebContentsView` per tab with independent process isolation |
| Workspace | Dockable rail, 2–4 pane split view, multi-window tab movement |
| AI integration | Agent tools run in trusted main process |
| Cross-tab RAG | BM25 retrieval across open tabs, offline and deterministic |
| DNS control | Cloudflare, Google, Quad9, or system DNS with live test |
| Idle memory | Lower than Chrome in one-tab baseline |
| Startup | Comparable to Firefox in cold-start baseline |

### Limitations
| Area | Detail |
|------|--------|
| Extensions | Unpacked folders, `.zip`, `.crx`, CWS install-by-ID; no direct CWS search API |
| Private extensions | Unavailable in private windows (isolated partitions) |
| App size | Electron baseline ~130 MB + app code + native modules |
| Memory baseline | Node.js + Chromium costs more per tab than native browser |
| Video codecs | Proprietary H.264/HEVC may require custom ffmpeg build |
| DRM/EME | No Widevine → Netflix/Spotify unsupported |
| Platform | Windows 11 only |
| Auto-updater | Disabled; no release feed configured |
| Agent UX | Approval prompts + remembered per-tool/per-site decisions; no bulk import/export of approval rules |
| Research scale | Sessions are JSON files intended for personal research volumes; very large libraries will be slower than a dedicated reference manager |
| Bot checks | The agent never attempts to defeat CAPTCHAs or "not human" checks; hands control back to you |
| Extraction | Fails on closed Shadow DOM and heavily virtualised lists; heavy SPAs read after a rendering pause and infinite-scroll pages are restored to their original scroll position |
| Google profiles | Only settings synchronised; Google session belongs to Chromium profile |

---

## License

MIT