# Ariadne Browser - Demo Video Script & Documentation

## Video Overview

**Title:** Ariadne Browser 0.4.0 - AI-Native Desktop Browser Walkthrough  
**Duration:** ~15-20 minutes  
**Format:** Screen recording with voiceover narration  
**Target Audience:** Developers, power users, AI enthusiasts  

---

## Pre-Recording Setup

### Environment
- Windows 11
- Ariadne built and running (`npm start`)
- Optional: LM Studio/Ollama running locally for AI demos
- Screen recorder: OBS Studio or Windows Game Bar (Win+G)
- Microphone for narration

### Test Data Prepared
- 5-6 tabs open with varied content (documentation, GitHub, news, code)
- One private window
- 2-3 unpacked extensions installed
- Google account signed in (for profile demo)
- AI provider configured (local preferred)

---

## Video Structure & Timestamps

### 0:00 - 1:00 | Introduction
- Show logo/branding
- "Ariadne is an AI-native desktop browser with multi-tab workspace, cross-tab intelligence, and autonomous agent runtime"
- Quick version highlight: 0.4.0 = multi-window, multi-pane workspace

### 1:00 - 3:30 | Workspace Core: Dockable Tab Rail
- **Left dock** (default): Vertical tab rail, full tab titles visible
- **Right dock**: Mirror for right-handed users
- **Top dock**: Compact horizontal bar above page
- **Bottom dock**: Horizontal bar below page
- **Demo:** Cycle through all 4 positions via Settings → Appearance
- **Show:** Drag-reorder, pin tab, mute, duplicate, middle-click close
- **Keyboard:** `Ctrl+Tab` / `Ctrl+Shift+Tab` for navigation

### 3:30 - 6:00 | Split View (Killer Feature)
- **Enter split:** Click split icon on tab / toolbar / `Ctrl+Shift+S`
- **Grid layouts:** 2, 3, 4 panes in row or column
- **Flip layout:** `Ctrl+Shift+L` toggles row↔column
- **Each pane = real WebContentsView** (not iframe) - independent process, DevTools, crash isolation
- **Demo:** Load different sites in each pane, scroll independently
- **Focus/expand/close** individual panes
- **Show:** Each pane maintains own navigation history

### 6:00 - 8:00 | Detach & Merge Windows
- **Detach tab:** Click detach arrow / `Ctrl+Shift+M` → new window
- **Move between windows:** Right-click tab → "Move tab to window"
- **Windows button** in tab rail lists compatible windows
- **Merge:** Combine compatible windows (same partition + privacy mode)
- **Key point:** Normal tabs keep live WebContentsView (scroll, form state, history preserved)
- **Private tabs** reopen by URL (ephemeral partition per private window)

### 8:00 - 10:00 | Chrome Extensions
- **Settings → Extensions** or puzzle icon in toolbar
- **Load unpacked:** Select folder with manifest.json (MV2/MV3)
- **Persist across restarts** in `persist:ariadne` session
- **Reload/Remove** from panel
- **Demo:** Install uBlock Origin or React DevTools unpacked
- **Note:** No Chrome Web Store .crx support (Electron limitation)
- **Private windows:** Extensions unavailable (isolated partition)

### 10:00 - 11:30 | Google Account Profiles
- **Sign in to Google** in any tab
- **Settings → Account → Detect Account**
- **Auto-applies** per-account settings snapshot
- **Switch accounts** → settings follow automatically
- **Profile includes:** Appearance, search, privacy, security, content-blocking
- **Device-local (not synced):** Window geometry, downloads, AI keys

### 11:30 - 13:30 | AI Layer Deep Dive
#### Provider Setup (11:30-12:00)
- **Settings → AI** / `Ctrl+Shift+A`
- **Local providers (no API key):**
  - LM Studio: `http://localhost:1234/v1`
  - Ollama: `http://localhost:11434`
  - 9Router: `http://localhost:20128/v1`
- **Cloud providers:** Add API key → stored in OS keychain (keytar)
- **Multi-key per provider:** Round-robin, exponential backoff, fallback

#### Model Slot Routing (12:00-12:30)
- **5 slots:** fastBrowsing, research, reasoning, coding, verification
- **Assign different models** per slot
- **Discover Models** button calls `/v1/models`

#### Chat Sidebar (12:30-13:00)
- **Open:** `Ctrl+Shift+A` or sidebar button
- **Streaming responses** with stop button
- **Source citations** for cross-tab context
- **Ask about current page** or **cross-tab context**

#### Cross-Tab Intelligence (13:00-13:30)
- **BM25 retrieval** across all open tabs
- **Page extraction** → chunking → indexing → citation-backed answers
- **Demo:** Open 5 tabs, ask "Summarize all open tabs about React"
- **Works offline** - deterministic, local-first

### 13:30 - 15:00 | Autonomous Agent Runtime
- **10 browser automation tools:**
  1. navigate
  2. click
  3. type
  4. extract
  5. search
  6. scroll
  7. find
  8. highlight
  9. screenshot
  10. wait
- **Approval modal** for each action (security)
- **Demo:** "Go to GitHub, search for 'electron', click first result, extract README"
- **Runs in trusted main process** - not in renderer

### 15:00 - 16:30 | Security & Privacy Features
- **HTTPS-Only:** Auto-upgrade via webRequest
- **HTTP warning banner** on insecure pages
- **DNS-over-HTTPS:** Cloudflare/Google/Quad9/System
- **Password breach check:** HIBP k-anonymity (SHA-1 prefix)
- **Ad/tracker block:** declarativeNetRequest + EasyList (normal windows)
- **WebRequest fallback:** Blocks 20 domains on all sessions
- **CSP headers** injected
- **Certificate manager:** Opens `chrome://settings/certificates`
- **Renderer sandbox:** Enforced (`sandbox: true`, `contextIsolation: true`)
- **Private windows:** Unique ephemeral partition per window

### 16:30 - 17:30 | Browser Basics (Quick Fire)
- Address bar: URL entry, search detection, history/bookmark suggestions
- Navigation: Back/forward/reload/stop/home/view source (`Ctrl+U`)
- Downloads: Progress, pause/resume/cancel, open file/folder, retry
- Bookmarks: Bar with nested folders, manager (add/edit/delete/move)
- History: Searchable, grouped by date, time-range filters, clear data
- Settings: 10 sections (General, Appearance, Search, Privacy, Security, Extensions, Account, Shortcuts, AI, About)
- New tab page: Search, top sites, recently closed
- Find/zoom/print: `Ctrl+F`, `Ctrl+/-`, `Ctrl+0`, `F11`, `Ctrl+P`
- Status bar: Loading, zoom, security, split-pane, account badges
- Session persistence: SQLite history (1000 entries)

### 17:30 - 18:30 | Keyboard Shortcuts Reference
- Show shortcuts overlay or Settings → Shortcuts
- Highlight power-user combos: split, detach, flip layout, AI sidebar

### 18:30 - 19:30 | Architecture & Why It Matters
- **Main process (trusted):** Providers, agent tools, credentials, workspace
- **Renderer (sandboxed):** React shell, WebContentsView per tab
- **Validated IPC** with sender checks
- **Security win:** Renderer compromise ≠ API key extraction
- **Privacy win:** Cross-tab context local unless explicitly sent

### 19:30 - 20:00 | Performance & Benchmarks
- Cold startup: ~489ms (comparable to Firefox)
- Idle memory (1 tab): ~318 MB RSS, 4 processes (4.6x less than Chrome)
- Page loading: Same Chromium engine = equivalent rendering

### 20:00 - 20:30 | Getting Started
- `npm install`
- `npm run build:electron && npm run build:renderer`
- `npm start`
- Dev: `npm run dev`
- Package: `npm run build && npx electron-builder --win --x64`

### 20:30 - 21:00 | Limitations & Roadmap
- Unpacked extensions only
- No extensions in private windows
- ~150 MB installer
- Windows 11 only
- No Widevine (Netflix/Spotify unsupported)
- Agent: modal approval only, no bulk/domain allowlist
- Extraction fails on heavy SPAs/Shadow DOM
- Google profiles: settings only, not session

### 21:00 | Closing
- GitHub repo link
- MIT License
- "Build your own AI browsing workflow"

---

## Recording Tips

### Visual Quality
- Record at 1920x1080 or higher
- 60 FPS if possible
- Hide desktop icons/taskbar for clean look
- Use dark theme (Ariadne default)
- Zoom browser UI to 110-125% for readability

### Narration
- Speak clearly, moderate pace
- Explain *why* not just *what*
- Pause 1-2 seconds after each major feature
- Call out keyboard shortcuts visually (show on screen)

### Editing Notes
- Speed up repetitive actions (tab opening, typing)
- Add text overlays for keyboard shortcuts
- Zoom in on settings panels when configuring
- Add chapter markers for YouTube
- Background music: subtle, low volume

---

## Alternative: Short Demo (3-5 min)

If time-constrained, create a highlights reel:
1. **0:00-0:30** Intro + split view (most impressive)
2. **0:30-1:30** Detach/merge + tab rail docking
3. **1:30-2:30** AI sidebar + cross-tab context
4. **2:30-3:30** Agent demo (autonomous task)
5. **3:30-4:00** Extensions + account profiles
6. **4:00-4:30** Security/privacy quick hits
7. **4:30-5:00** Getting started + links

---

## Post-Production Checklist

- [ ] Export in 1080p/4K
- [ ] Add subtitles/captions
- [ ] Create thumbnail (Ariadne logo + "AI-Native Browser")
- [ ] Write video description with timestamps
- [ ] Add tags: electron, browser, AI, typescript, react, desktop-app
- [ ] Upload to YouTube/GitHub Releases
- [ ] Embed in README.md
- [ ] Share on socials (Twitter/X, Reddit r/electron, r/typescript, Hacker News)

---

## Hosting the Video

### Option 1: GitHub (Recommended for OSS)
- Add to repo releases as asset
- Embed in README: `![Demo](https://github.com/user/ariadne/releases/download/v0.4.0/demo.mp4)`
- Or use GitHub Pages with `<video>` tag

### Option 2: YouTube
- Public or unlisted
- Add to README with thumbnail link
- Better discoverability

### Option 3: Self-hosted
- Cloudflare Stream, Mux, or static hosting
- Full control, no ads

---

## Script for Voiceover (Condensed)

> "Ariadne 0.4.0 redefines what a desktop browser can be. Built on Electron with React and TypeScript, it's an AI-native browser where the AI lives in the trusted main process—your API keys never touch the renderer.
>
> The workspace is the star: a dockable tab rail that goes left, right, top, or bottom. Split view gives you two to four live WebContentsView panes—real renderer processes, not iframes. Flip between row and column with one keystroke. Detach tabs into new windows, move them between windows, merge compatible windows back together—all preserving scroll position and form state.
>
> Chrome extensions load unpacked and persist across restarts. Google account detection gives you per-account settings profiles that follow you automatically.
>
> The AI layer runs local-first with 14 providers including Ollama and LM Studio—zero cloud required. Five model slots route tasks to the right model. The chat sidebar streams answers with citations from cross-tab context, retrieved via local BM25 across all your open tabs.
>
> And the agent? Ten browser automation tools—navigate, click, type, extract, search, scroll, find, highlight, screenshot, wait—running in the main process with modal approval for every action.
>
> Security is baked in: HTTPS-only, DoH, HIBP breach checks, CSP injection, sandboxed renderers, and private windows with ephemeral partitions.
>
> Cold start matches Firefox at 489ms. One tab idles at 318 MB—4.6x less than Chrome.
>
> It's open source, MIT licensed, and Windows 11 only for now. Try it: npm install, npm start. Build your own AI browsing workflow."

---

## Screenshots to Capture (for thumbnail/docs)

1. **Full workspace** - Split view 4-pane grid with different sites
2. **Tab rail positions** - 4-panel comparison (left/right/top/bottom)
3. **AI sidebar** - Chat with citations visible
4. **Settings → AI** - Provider list with local options highlighted
5. **Extensions panel** - Loaded extensions
6. **Account panel** - Detected Google account
7. **Security settings** - DoH, HTTPS-only, breach check
8. **Agent approval modal** - Showing tool call pending

---

## Related Files

- `README.md` - Main documentation (embed video here)
- `CHANGELOG.md` - Version history
- `CONTRIBUTING.md` - Development guide
- `LICENSE` - MIT

---

*Generated for Ariadne Browser v0.4.0*  
*Update this doc when recording the actual video*