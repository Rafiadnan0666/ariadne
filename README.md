# Ariadne Browser

Ariadne is a Windows desktop browser with an integrated AI workspace. Browse with tabs, split views, bookmarks, downloads, and extensions, then work with the current browsing context in the built-in assistant, research workspace, document editor, or design canvas.

## What you can do

- **Browse and organize:** open and rearrange tabs, pin or mute them, use two-to-four-pane layouts, and detach tabs into separate windows. Private windows and account profiles keep browsing sessions separate.
- **Use the built-in AI workspace:** chat with configurable AI providers, bring browser-page context into a conversation, and run supported agent tools with approval controls.
- **Research and write:** organize research sessions, sources, findings, references, and papers; edit documents in Studio and import or export supported document formats.
- **Design on a free canvas:** create and edit layers anywhere, organize them in nested frames, generate or import imagery, collaborate in live sessions, and export canvas content or individual frames.
- **Manage the browser:** use bookmarks, browsing history, downloads, extensions, search settings, and site permission controls from the app.

AI features require a configured provider. Ariadne supports local providers such as Ollama and LM Studio as well as configured cloud providers. Availability depends on the provider, model, and credentials you set up.

## Install a packaged Windows build

Download and run the Ariadne Browser installer for Windows. Installer output is produced in `dist-electron/` by the packaging command below.

## Run from source

### Requirements

- Windows
- Node.js and npm
- The native build prerequisites required by Electron's native dependencies

### Setup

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
| `npm test` | Compile and run the Node.js test suite |
| `npm run dist:win` | Build and package a Windows installer |

## AI provider setup

Open the app's AI settings and configure a provider and model before using provider-backed chat, research, or generation features. Local services such as Ollama or LM Studio must be running on your machine. Cloud providers require credentials supplied through their provider configuration.

## Local data

Browser and workspace data are stored in the application's user-data directory (on Windows, typically `%APPDATA%\\ariadne-browser`). Reinstalling the application does not require deleting this directory; removing it would erase local browser and Studio data.

## Project layout

- `src/main/` — Electron main process, browser services, persistence, and AI integrations
- `src/preload.ts` — the renderer's constrained bridge to desktop capabilities
- `src/renderer/` — React browser interface and workspaces
- `src/shared/` — shared browser, research, document, design, and AI types and logic
- `tests/` — Node.js test suite
