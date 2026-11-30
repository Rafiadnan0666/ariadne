# 🕸️ Ariadne Browser — An AI-Native Browser That Actually Respects Your Privacy

> "What if your browser could read 20 tabs at once, summarize them, and click buttons for you — all without sending your data to the cloud?"

---

## What is Ariadne?

Ariadne is a desktop browser built with Electron, React, and TypeScript that
integrates **local-first AI** directly into the browsing experience. Unlike
Chrome with AI extensions bolted on, Ariadne's AI is built into the browser
core — running locally on your machine.

**No cloud. No accounts. No tracking. Your data never leaves your machine.**

---

## 🔥 Why Ariadne?

### 1. True Tab Isolation (WebContentsView per tab)
Every tab runs in its own renderer process. Crash one tab? The others survive.
Each tab has independent DevTools. This is the same isolation model as Chrome,
but with lower overhead.

### 2. AI That Actually Works Locally
- **5 providers**: OpenAI, Anthropic, 9Router, LM Studio, Custom (Ollama)
- **Multi-key rotation**: Unlimited keys per provider, auto-rotates on 429/401/403
- **Auto-fallback**: If one provider dies, it switches to the next
- **Local-first**: Run Ollama or LM Studio locally — zero cloud dependency
- **Cross-tab intelligence**: BM25 retrieval across ALL your tabs. Ask a question,
  get cited answers from every open page.

### 3. Browser Agent (10 Tools)
An autonomous agent that can:
- Navigate to URLs
- Click elements
- Type into forms
- Extract page content
- Search the web (DuckDuckGo + Brave)
- Scroll, find, highlight text
- Take screenshots (vision models can "see" the page)

All mutating actions require your approval. Read-only tools run automatically.

### 4. Privacy by Design
- API keys stored in **OS keychain** (Windows Credential Manager) — never in renderer
- No telemetry, no accounts, no sync to cloud
- DNS-over-HTTPS (Cloudflare 1.1.1.1, Google, Quad9, or system)
- HTTPS-only mode
- HIBP password breach checking (k-anonymity)
- Ad/tracker blocking on ALL sessions (including private windows)

### 5. Fast & Lightweight
| Metric | Ariadne | Firefox | Edge | Chrome |
|--------|---------|---------|------|--------|
| Cold Startup | **489 ms** | 484 ms | 614 ms | 640 ms |
| Idle Memory (1 tab) | **318 MB** | 314 MB | 642 MB | 1,454 MB |
| Processes | **4** | 6 | 8 | 12 |

Ariadne is essentially tied with Firefox for startup and memory, and beats
Chrome/Edge by 2-4x. All four use the same Chromium rendering engine for
identical page load performance.

### 6. Document Viewing Built In
- PDF (via webview)
- DOCX (text extraction)
- XLSX (table rendering)
- Text files

### 7. Ariadne Search
Privacy-focused search aggregator combining DuckDuckGo + Brave results with
deduplication and ranking. No tracking, no ads.

---

## 🛠️ Tech Stack

- **Electron 45** + **React 19** + **TypeScript**
- **SQLite** for history (1000 entries, survives restart)
- **keytar** for OS keychain credential storage
- **BM25** for cross-tab retrieval (offline, deterministic)
- **electron-builder** for packaging (portable + NSIS installer)

---

## 📊 Test Coverage

- **27 unit tests** — context pipeline (chunking, ranking, dedupe, QA, extraction)
- **61 stress tests** — memory, security, agent, extraction, edge cases
- **100% pass rate** on both suites
- E2E tested with real Ollama model (qwen3.5:4b)

---

## 🚀 Quick Start

```bash
git clone https://github.com/Rafiadnan0666/ariadne
cd ariadne
npm install
npm run build
npm start
```

### Or use the prebuilt portable exe
Download `Ariadne Browser 0.3.0.exe` (~133 MB) from the
[Releases page](https://github.com/Rafiadnan0666/ariadne/releases/tag/v0.3.0)
and run it directly — no installation needed.

### AI Setup (30 seconds)
1. Open Settings → AI (Ctrl+Shift+A)
2. Add provider: **LM Studio** (local, no key) or **Ollama** (local, no key)
3. Click "Discover Models" → auto-assigns
4. Start chatting with your tabs

---

## 🎯 Who Is This For?

- **Privacy-conscious users** who want AI without cloud dependency
- **Developers** who want a browser with a built-in agent for research
- **Power users** who open 20+ tabs and want them summarized
- **Anyone tired of Chrome's bloat** (12 processes, 1.4 GB RAM for 1 tab)

---

## ⚠️ Honest Limitations

- Windows 11 only (macOS/Linux untested)
- No Chrome extension support (yet)
- No DRM (Netflix/Spotify won't work)
- Agent is prototype (modal approval, no bulk approve)
- Page extraction fails on heavy SPAs
- ~133 MB portable (Electron baseline)

---

## 📜 License

MIT — free to use, modify, and distribute.

---

## 🔗 Links

- **GitHub**: https://github.com/Rafiadnan0666/ariadne
- **Release**: https://github.com/Rafiadnan0666/ariadne/releases/tag/v0.3.0
- **Issues**: https://github.com/Rafiadnan0666/ariadne/issues

---

*Built with ❤️ for people who want a browser that works FOR them, not against them.*