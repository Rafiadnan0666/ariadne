# Ariadne Browser

<p align="center">
  <img src="build/icon.svg" alt="Ariadne Browser Logo" width="128" height="128">
</p>

<p align="center">
  <strong>AI-native desktop browser with a flexible multi-tab workspace, cross-tab intelligence and an autonomous agent runtime</strong>
</p>

<p align="center">
  <a href="#whats-new-in-040"><strong>What's New</strong></a> ·
  <a href="#quick-start"><strong>Quick Start</strong></a> ·
  <a href="#workspace-guide"><strong>Workspace</strong></a> ·
  <a href="#ai-providers"><strong>AI Providers</strong></a> ·
  <a href="#architecture"><strong>Architecture</strong></a> ·
  <a href="#benchmarks"><strong>Benchmarks</strong></a>
</p>

---

Ariadne is a desktop browser built with Electron, React and TypeScript. The browser layer is fully functional; the AI layer adds cross-tab context retrieval and a browser automation agent.

Built for Windows 11. No other OS is supported at this time.

---

## What's New in 0.4.0

Version 0.4.0 turns Ariadne into a multi-window, multi-pane workspace:

- **Dockable tab rail** — put the tab sidebar on the left, right, top or bottom. Top and bottom docks switch to a compact horizontal tab bar.
- **Split view** — keep two to four live tabs visible at once in a row or column grid. Every pane is a real `WebContentsView`, not an iframe.
- **Detach and merge** — pull any tab into its own window, move tabs between windows, or merge compatible windows back together.
- **Chrome extensions** — install, reload and remove unpacked Manifest V2/V3 extensions in the persistent browser profile.
- **Google account profiles** — detect the Google account signed in to the browser and automatically apply that account's saved Ariadne settings.

---

## Browser Capabilities

| Component | Implementation |
|-----------|----------------|
| Tab management | Dockable rail (left, right, top or bottom) with drag-reorder, pin, mute, duplicate, middle-click close and reopen-closed-tab |
| Split view | Two to four live `WebContentsView` panes in a row or column grid; focus, expand or close individual panes |
| Detach / merge | Move tabs into new windows with page state intact, move tabs between windows, or merge compatible windows |
| Chrome extensions | Load, reload and remove unpacked Manifest V2/V3 extensions in `persist:ariadne`; installations are restored on startup |
| Google accounts | Detect the signed-in Google account and automatically apply a per-account settings profile |
| Address bar | URL entry, search detection, history and bookmark suggestions |
| Navigation | Back, forward, reload, stop, home and view source (`Ctrl+U`) |
| Downloads | Progress, pause/resume/cancel, open file/folder and retry |
| Bookmarks | Bar with nested folders; manager with add, edit, delete and move |
| History | Searchable, grouped by date, time-range filters and clear browsing data |
| Settings | Ten sections: General, Appearance, Search, Privacy, Security, Extensions, Account, Shortcuts, AI and About |
| New tab page | Search box, top sites from history and recently closed tabs |
| Find / zoom / print | `Ctrl+F`, `Ctrl+/-`, `Ctrl+0`, `F11`, `Ctrl+P` |
| Private windows | Separate ephemeral `session.partition`, cleared when the window closes |
| Global shortcuts | 30+ actions through the application menu, including split view and tab detach |
| Tab isolation | True `WebContentsView` per tab: independent renderer process, DevTools and crash isolation |
| Status bar | Loading state, zoom, security indicators, split-pane and account badges |
| Session persistence | SQLite history (1000 entries) that survives restart |

---

## Workspace Guide

### Dock the tab rail

Use the dock button in the tab rail or go to **Settings → Appearance → Tab strip position**. The setting is persisted and applies to every window.

| Dock | Behaviour |
|------|-----------|
| Left | Vertical tab rail on the left |
| Right | Vertical tab rail on the right |
| Top | Compact horizontal tab bar above the page |
| Bottom | Compact horizontal tab bar below the page |

### Split view

Open a second pane from any of these places:

- The split icon on a tab or in the toolbar
- The tab context menu → **Open in split view**
- `Ctrl+Shift+S`
- **View → Split View**

Add up to four tabs to the grid. Click a pane to focus it, use the pane header to expand it, or close just that pane. `Ctrl+Shift+L` flips the grid between rows and columns. Each pane keeps its own navigation state and renderer process.

### Detach and merge

- Click the detach arrow on a tab, or press `Ctrl+Shift+M`, to move it into a new window.
- Right-click a tab and choose **Move tab to window** to send it to another compatible window.
- Drag tabs within the rail to reorder them.
- The **Windows** button in the tab rail lists compatible windows and can merge them into the current window.
- Compatibility means the same session partition and privacy mode. Normal and private windows are never mixed.

Normal tabs keep their live `WebContentsView` when moved between compatible windows, so scroll position, form state and page history survive the move. Private tabs reopen by URL because every private window uses its own ephemeral partition.

### Install extensions

1. Open **Settings → Extensions**, or click the puzzle button in the toolbar.
2. Choose **Load unpacked extension** and select a folder containing `manifest.json`.
3. Reload or remove installed extensions from the same panel.

Extensions load into the persistent `persist:ariadne` session and stay installed across restarts. Electron cannot install Chrome Web Store `.crx` packages directly, so extensions must be unpacked first. Extensions are not available in private windows because those use isolated ephemeral partitions.

### Google account profiles

1. Sign in to Google in an Ariadne tab.
2. Open **Settings → Account** and click **Detect account**. Ariadne reads the accounts already signed in on `google.com`.
3. The detected account gets its own profile snapshot. Changes to supported settings are saved to that profile automatically while auto-apply is on.
4. Sign in to a different Google account and Ariadne applies that account's snapshot automatically.

A profile includes appearance, search, privacy, security and content-blocking settings. Window geometry, downloads and AI provider keys stay device-local and are never copied between accounts. Accounts can also be added manually and forgotten from the Account panel.

### Keyboard shortcuts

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
| Zoom in / out / reset | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Full screen / print | `F11` / `Ctrl+P` |
| View source / DevTools | `Ctrl+U` / `F12` |

---

## AI Layer

The AI system is local-first and runs entirely in the trusted main process.

| Feature | Status | Detail |
|---------|--------|--------|
| Provider adapters | 14 | OpenAI, Anthropic, Mistral, OpenRouter, Groq, Together, DeepSeek, xAI, Perplexity, Gemini, Cohere, 9Router, LM Studio and Ollama/Custom |
| Credential storage | keytar | Keys never touch the renderer; stored in the OS keychain |
| Multi-key per provider | Implemented | Unlimited keys per provider with round-robin and backoff |
| Auto-fallback | Implemented | Key rotation, exponential backoff (1s–10s) and provider fallback |
| Model slot routing | 5 slots | fastBrowsing, research, reasoning, coding and verification |
| Streaming chat sidebar | Working | Stop button and source citations for cross-tab context |
| Cross-tab intelligence | BM25 | Extracts pages, chunks, indexes and answers with citations |
| Agent runtime | 10 tools | navigate, click, type, extract, search, scroll, find, highlight, screenshot and wait |
| Page extraction | Injected script | Works on static pages; limited on heavy SPAs, infinite scroll and closed Shadow DOM |
| Model discovery | Working | **Discover Models** calls `/v1/models` |
| Ariadne Search | Working | Privacy-focused aggregator combining DuckDuckGo and Brave results |
| Document viewing | Working | PDF, DOCX text extraction and XLSX table rendering |

---

## Security and Privacy

| Feature | Implementation | Status |
|---------|----------------|--------|
| Safe Browsing | Local list only | Placeholder |
| HTTPS-Only | `webRequest.onBeforeRequest` upgrade | Working |
| Insecure warnings | HTTP warning banner | Working |
| DNS-over-HTTPS | Chromium switches (Google, Cloudflare, Quad9) | Working |
| Password breach check | HIBP k-anonymity (SHA-1 prefix) | Working |
| Ad/tracker blocker | `declarativeNetRequest` with EasyList | Inactive on custom partitions (Electron limitation) |
| WebRequest fallback | Blocks 20 domains through `onBeforeRequest` | Working on all sessions |
| CSP headers | Injected with `webRequest.onHeadersReceived` | Working |
| Certificate manager | Opens `chrome://settings/certificates` | Working |
| Renderer sandbox | `sandbox: true`, `contextIsolation: true` | Enforced |
| IPC validation | Sender checks on sensitive handlers | Enforced |
| Private windows | Unique ephemeral partition per window | Working |

API keys remain in the main process and OS keychain. Cross-tab context stays local unless it is explicitly sent to a provider through **Ask AI**.

---

## Benchmarks

> Baseline measurements from version 0.3.1 on Windows 11, 16 GB RAM and a Ryzen 7 5800X. Version 0.4.0 adds no background services, so the startup and idle-memory profile is expected to remain in the same range. These numbers have not been re-run for 0.4.0.

### Cold startup (lower is better)

| Browser | Average | Runs |
|---------|---------|------|
| **Firefox** | **484 ms** | 483, 483, 485 |
| **Ariadne** | **489 ms** | 481, 484, 501 |
| Edge | 614 ms | 599, 604, 640 |
| Chrome | 640 ms | 627, 636, 656 |

Ariadne starts essentially level with Firefox and faster than Edge and Chrome in this test.

### Idle memory — one tab (lower is better)

| Browser | RSS | Processes | vs Chrome |
|---------|-----|-----------|-----------|
| **Firefox** | **314 MB** | 6 | 0.22x |
| **Ariadne** | **318 MB** | **4** | **0.22x (4.6x less)** |
| Edge | 642 MB | 8 | 0.44x |
| Chrome | 1,454 MB | 12 | 1.00x |

Ariadne keeps one main process plus one renderer per tab. Chrome and Edge additionally spawn GPU, network, audio and extension processes by default.

### Page loading

Page loading was not benchmarked separately. All targets use the same Chromium engine, so rendering performance should be equivalent for typical sites.

### App size

An Electron build carries roughly 110 MB of Chromium plus Node.js and native modules. The current NSIS installer is in the ~150 MB range; the Electron baseline cannot be reduced without changing frameworks.

---

## Quick Start

### Requirements

- Windows 11
- Node.js 20+
- 16 GB RAM recommended

### Build and run

```bash
npm install

# Build the main process and renderer
npm run build:electron
npm run build:renderer

# Run the browser
npm start
```

For development, `npm run dev` rebuilds the Electron side and launches the app.

### Package a Windows installer

```bash
npm run build
npx electron-builder --win --x64
```

The NSIS installer is written to `dist-electron/`. Code signing is not configured, so Windows shows an unknown publisher warning.

### AI setup

1. Open **Settings → AI** or press `Ctrl+Shift+A`.
2. Add a provider. Local options need no API key:
   - **LM Studio**: start the server and use `http://localhost:1234/v1`.
   - **Ollama**: use `http://localhost:11434` (native API is detected).
   - **9Router**: run `npx 9router --no-browser --log` and use `http://localhost:20128/v1`.
3. For cloud providers, add an API key when prompted. Keys are stored in the OS keychain.
4. Assign models to the five task slots.
5. Open the AI sidebar to chat with the current page or cross-tab context.

### Local Ollama example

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

**Multi-key behaviour:** on `429`, `401` or `403`, the registry rotates to the next key with exponential backoff (1s, 2s, 4s, 8s, capped at 10s). If all keys are exhausted it falls back to the next enabled provider while preserving conversation context.

---

## Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│ MAIN PROCESS (TRUSTED)                                               │
│                                                                      │
│  Providers        Agent Tools        Credentials       Workspace     │
│  multi-key        navigate/click     keytar            windows/tabs  │
│  fallback         extract/search     OS keychain       split layout  │
│  rotation         screenshot/wait    in-memory state   detach/merge  │
│                                                                      │
│  Extensions (persist:ariadne)        Account profiles (Google)       │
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

Separation matters:

- Renderer compromise cannot extract API keys because keys never leave the main process.
- Cross-tab context stays local unless it is explicitly sent through **Ask AI**.
- BM25 retrieval is deterministic and offline-capable.
- Sandbox and context isolation are enforced: no `nodeIntegration` and no `require` in the renderer.
- Each tab is a separate `WebContentsView`, so one crashed page does not take down the workspace.

---

## Project Structure

```text
src/
├── main/
│   ├── index.ts               # App entry, IPC, windows, workspace, accounts and extension wiring
│   ├── tabs.ts                # Tab state, ownership and SQLite history
│   ├── security.ts            # HTTPS, adblock, breach check, DoH and CSP
│   ├── extensions.ts          # Unpacked extension manager (persist:ariadne)
│   ├── accounts.ts            # Google account detection and profile store
│   ├── menu.ts                # Application menu and keyboard shortcuts
│   ├── e2e-agent.ts           # E2E harness (drives the real UI with a real model)
│   ├── ai/                    # AI system
│   │   ├── index.ts           # AISystem facade
│   │   ├── registry.ts        # ProviderRegistry: multi-key, fallback and retry
│   │   ├── credentials.ts     # keytar secure storage
│   │   ├── provider.ts        # ProviderAdapter and BaseProvider
│   │   ├── agent-tools.ts     # 10 browser automation tools and approval
│   │   ├── providers/         # 14 provider implementations
│   │   └── context/           # Cross-tab intelligence (BM25, extraction, QA)
├── preload.ts                 # contextBridge IPC surface
├── shared/                    # Shared utilities and types
└── renderer/
    ├── main.tsx               # App shell, split state and view layout
    ├── styles.css             # Theme, rail, split grid and settings styling
    └── components/            # TabStrip, SplitWorkspace, SettingsPage, ChatSidebar, etc.
```

---

## Validation

```bash
npm run typecheck        # TypeScript check
npm run build:electron   # main + preload
npm run build:renderer   # React renderer
npm test                 # 27 context-pipeline tests
node stress-test.js      # 61-assertion stress suite
```

The workspace update was also exercised with runtime smoke tests covering tab docking, split panes, tab detach and merge, extension load/reload/remove, and the new settings panels.

---

## Advantages and Limitations

### Advantages

| Area | Detail |
|------|--------|
| Security | API keys in the OS keychain, never in the renderer |
| Privacy | Local-first AI with Ollama and LM Studio; no telemetry |
| Tab isolation | A `WebContentsView` per tab with independent process isolation |
| Workspace | Dockable rail, 2–4 pane split view and multi-window tab movement |
| AI integration | Agent tools run in the trusted main process |
| Cross-tab context | BM25 retrieval across open tabs, offline and deterministic |
| DNS control | Cloudflare, Google, Quad9 or system DNS |
| Idle memory | Lower than Chrome in the one-tab baseline |
| Startup | Comparable to Firefox in the cold-start baseline |

### Limitations

| Area | Detail |
|------|--------|
| Extensions | Unpacked folders only; Chrome Web Store `.crx` installs are not supported by Electron |
| Private extensions | Extensions are unavailable in private windows because each uses an isolated partition |
| App size | Electron baseline is roughly 130 MB plus app code and native modules |
| Memory baseline | Node.js plus Chromium costs more per tab than a native browser |
| Video codecs | Proprietary H.264/HEVC support may require an ffmpeg build |
| DRM/EME | No Widevine, so Netflix and Spotify playback are unsupported |
| Platform | Windows 11 only |
| Auto-updater | Disabled; no release feed is configured |
| Agent UX | Modal approval only, with no bulk or domain allowlist |
| Extraction | Fails on heavy SPAs, closed Shadow DOM and virtualised lists |
| Google profiles | Only settings are synchronised; the Google session itself belongs to the Chromium profile |

---

## License

MIT
