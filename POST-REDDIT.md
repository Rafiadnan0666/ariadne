# [Show HN] Ariadne — An AI-native desktop browser with local-first AI

I built a desktop browser that integrates AI directly into the browsing experience.
Unlike Chrome with AI extensions bolted on, Ariadne's AI is built into the browser core.

## What makes it different

**Tab isolation**: Every tab runs in its own WebContentsView (separate renderer process).
Crash one tab → others survive. Each tab has independent DevTools.

**Local-first AI**: Run Ollama or LM Studio locally. No cloud, no accounts, no tracking.
API keys stored in OS keychain (never touch renderer).

**Cross-tab intelligence**: BM25 retrieval across ALL open tabs. Ask a question,
get cited answers from every page. Offline, deterministic, no cloud latency.

**Browser agent**: 10 tools (navigate, click, type, extract, search, scroll, find,
highlight, screenshot, wait). Mutating actions require approval. Tested with
real Ollama model (qwen3.5:4b).

**Privacy**: DNS-over-HTTPS (Cloudflare/Google/Quad9), HTTPS-only, HIBP breach
check, ad/tracker blocking on ALL sessions (including private windows).

## Benchmark (cold startup + idle memory, 1 tab)

| Browser | Startup | Memory | Processes |
|---------|---------|--------|-----------|
| Ariadne | 489 ms | 318 MB | 4 |
| Firefox | 484 ms | 314 MB | 6 |
| Edge | 614 ms | 642 MB | 8 |
| Chrome | 640 ms | 1,454 MB | 12 |

Ariadne is essentially tied with Firefox, beats Chrome/Edge by 2-4x on memory.

## Tech

- Electron 45 + React 19 + TypeScript
- SQLite (history), keytar (credentials), BM25 (retrieval)
- electron-builder (portable + NSIS installer)

## Tests

- 27 unit tests (context pipeline)
- 61 stress tests (security, agent, extraction, edge cases)
- 100% pass rate on both

## Download

~133 MB portable exe: https://github.com/Rafiadnan0666/ariadne/releases/tag/v0.3.0

## Honest Limitations

- Windows 11 only
- No Chrome extensions yet
- No DRM (Netflix won't work)
- Agent is prototype (modal approval)
- ~133 MB (Electron baseline)

## Links

- GitHub: https://github.com/Rafiadnan0666/ariadne
- License: MIT

Would love feedback on the architecture and what features you'd want next.