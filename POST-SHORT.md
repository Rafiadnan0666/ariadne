## 🕸️ Ariadne Browser — AI-Native Desktop Browser (Open Source)

**What if your browser could read 20 tabs, summarize them, and click buttons for you — all without sending data to the cloud?**

Ariadne is a desktop browser (Electron + React + TypeScript) with built-in local-first AI:

🔥 **Features:**
- True tab isolation (WebContentsView per tab — crash one tab, others survive)
- AI agent with 10 tools (navigate, click, type, extract, search, screenshot...)
- Cross-tab intelligence (BM25 retrieval across all tabs, cited answers)
- 5 AI providers (OpenAI, Anthropic, 9Router, LM Studio, Ollama)
- Multi-key rotation + auto-fallback
- Local-first: run Ollama/LM Studio, zero cloud dependency
- DNS switching (Cloudflare 1.1.1.1, Google, Quad9)
- Ad/tracker blocking on ALL sessions
- Document viewing (PDF, DOCX, XLSX)
- Privacy-first search (DuckDuckGo + Brave)

📊 **Benchmark (vs Chrome/Firefox/Edge):**
- Cold startup: 489ms (tied with Firefox, beats Chrome 640ms)
- Idle memory: 318MB (tied with Firefox, 4.6x less than Chrome's 1454MB)
- 4 processes vs Chrome's 12

🧪 **Tests:** 27 unit + 61 stress = 100% pass

📦 **Download:** ~133 MB portable exe, no install needed

🔗 GitHub: https://github.com/Rafiadnan0666/ariadne
🔗 Release: https://github.com/Rafiadnan0666/ariadne/releases/tag/v0.3.0

#opensource #browser #ai #privacy #electron #typescript #ollama