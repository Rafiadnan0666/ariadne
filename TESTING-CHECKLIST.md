# Usability Testing Checklist

## Basic Navigation
- [ ] Launch app - **PASS** (window "New Tab - Ariadne" found)
- [ ] Navigate to example.com - manual
- [ ] Ctrl+T new tab
- [ ] Ctrl+L focus address bar, type github.com, Enter
- [ ] Ctrl+W close tab
- [ ] Ctrl+Shift+T reopen tab

## AI Features
- [ ] Ctrl+Shift+A open AI sidebar
- [ ] Type message, send (Enter)
- [ ] Verify streaming response
- [ ] Stop button works
- [ ] Ctrl+Shift+E full workspace
- [ ] RAG context toggle (off/this tab/all tabs)
- [ ] Sessions panel - create new, select existing
- [ ] Research brief editing
- [ ] Sources panel - extract pages, view sources
- [ ] References panel - add citations

## Agent Mode
- [ ] Toggle agent mode button
- [ ] Agent opens tabs autonomously
- [ ] Approval modal shows for actions
- [ ] Allow/deny clicks
- [ ] Select option from dropdown
- [ ] Stop Agent button (agent stops)
- [ ] File upload with CDP (requires approval)

## Settings
- [ ] Ctrl+, open settings
- [ ] Agent settings tab
- [ ] Provider settings - verify 9router models loaded (214 models)
- [ ] Security settings - DoH, SafeBrowsing
- [ ] Privacy settings - extensions
- [ ] General settings - theme, startup

## Extensions & Tabs
- [ ] Extensions page (ariadne://extensions)
- [ ] Extensions toggle on/off
- [ ] Tab strip interactions
- [ ] Right-click context menu

## View
- [ ] Ctrl+= zoom in
- [ ] Ctrl+- zoom out
- [ ] Ctrl+0 reset zoom
- [ ] F11 fullscreen
- [ ] Ctrl+Shift+S split view
- [ ] Ctrl+F find in page
- [ ] Ctrl+H history
- [ ] Ctrl+U view source
- [ ] Ctrl+P print

## Security/Privacy
- [ ] Private window (Ctrl+Shift+N)
- [ ] Password breach check
- [ ] HTTPS-only mode
- [ ] DNS-over-HTTPS active

## Keyboard Shortcuts
- [ ] F12 DevTools
- [ ] Ctrl+R reload
- [ ] Ctrl+Shift+R hard reload
- [ ] Back/forward buttons
- [ ] Alt+D focus address

## Final Checks
- [ ] All features work in agent mode
- [ ] Agent stops cleanly on button click
- [ ] No console errors
- [ ] No crashes after repeated actions