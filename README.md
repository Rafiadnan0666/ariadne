# Ariadne Browser

AI-native desktop browser with multi-tab workspace, cross-tab intelligence, and autonomous agent runtime.

## What it does

- **Multi-tab workspace**: Dockable tab rail, 2–4 pane split view, detach tabs to windows
- **Cross-tab RAG**: Indexes open tabs, retrieves content with BM25, answers with citations
- **Autonomous agent**: 30+ tools (research, forms, export, login handoff) with approval workflow
- **14 AI providers**: OpenAI, Anthropic, Mistral, 9Router, LM Studio, Ollama and more
- **Security & privacy**: HTTPS-only, DNS-over-HTTPS, local threat feeds, password breach check

## Requirements

- Windows 11
- Node.js 20+
- 16 GB RAM recommended

## Install & run

```bash
npm ci
npm run build
npm start
```

## AI setup

1. Open **Settings → AI** (or press `Ctrl+Shift+A`)
2. Add provider: local (LM Studio `http://localhost:1234/v1`, Ollama `http://localhost:11434`) or cloud (9Router, OpenAI, etc.)
3. Assign models to five task slots (fastBrowsing, research, reasoning, coding, verification)

## Keyboard shortcuts

| Action | Shortcut |
|--------|----------|
| New tab / window | `Ctrl+T` / `Ctrl+N` |
| Split view | `Ctrl+Shift+S` |
| Flip layout | `Ctrl+Shift+L` |
| AI sidebar | `Ctrl+Shift+A` |
| Full AI workspace | `Ctrl+Shift+E` |

## Security

- API keys stored in OS keychain (never in renderer)
- Local-first AI with Ollama/LM Studio
- Sandbox + context isolation enforced

## License

MIT
