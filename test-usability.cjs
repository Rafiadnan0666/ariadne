/**
 * Usability test - acts like a real user trying all features
 * Run with: node test-usability.cjs
 */
const { _electron: electron } = require('playwright');
const path = require('path');

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  // Connect to running instance via CDP
  const runningApp = await electron.connect({
    cdpEndpoint: 'http://localhost:9222'
  });
  console.log('Connected to running app');
  
  const windows = runningApp.windows();
  console.log('Windows:', windows.length);
  
  const window = windows[0];
  await window.bringToFront();
  
  const page = window;
  
  // Test 1: Basic navigation
  console.log('\n=== TEST 1: Basic Navigation ===');
  await page.goto('https://example.com');
  await sleep(1000);
  const title = await page.title();
  console.log('Page title:', title);
  
  // Test 2: New tab
  console.log('\n=== TEST 2: New Tab (Ctrl+T) ===');
  await page.keyboard.press('Control+T');
  await sleep(500);
  const tabs = runningApp.windows();
  console.log('Windows after Ctrl+T:', tabs.length);
  
  // Test 3: Address bar focus (Ctrl+L)
  console.log('\n=== TEST 3: Address Bar (Ctrl+L) ===');
  await page.keyboard.press('Control+L');
  await sleep(300);
  await page.keyboard.type('https://github.com');
  await page.keyboard.press('Enter');
  await sleep(2000);
  console.log('Navigated to GitHub');
  
  // Test 4: Open AI sidebar (Ctrl+Shift+A)
  console.log('\n=== TEST 4: AI Sidebar (Ctrl+Shift+A) ===');
  await page.keyboard.press('Control+Shift+A');
  await sleep(500);
  
  // Find the AI sidebar and try to chat
  const sidebar = page.locator('[data-testid="ai-sidebar"], .ai-sidebar, aside').first();
  if (await sidebar.isVisible({ timeout: 2000 })) {
    console.log('AI sidebar visible');
    const composer = page.locator('textarea, [contenteditable="true"]').first();
    if (await composer.isVisible({ timeout: 1000 })) {
      await composer.click();
      await composer.type('Hello, can you list my tabs?');
      await page.keyboard.press('Enter');
      await sleep(3000);
      console.log('Sent message to AI');
    }
  } else {
    console.log('AI sidebar not found, checking for button');
    const aiBtn = page.locator('button[aria-label*="AI"], button[aria-label*="ai"]').first();
    if (await aiBtn.isVisible({ timeout: 1000 })) {
      await aiBtn.click();
      await sleep(500);
    }
  }
  
  // Test 5: Full workspace (Ctrl+Shift+E)
  console.log('\n=== TEST 5: Full Workspace (Ctrl+Shift+E) ===');
  await page.keyboard.press('Control+Shift+E');
  await sleep(1000);
  console.log('Opened full workspace');
  
  // Test 6: Split view (Ctrl+Shift+S)
  console.log('\n=== TEST 6: Split View (Ctrl+Shift+S) ===');
  await page.keyboard.press('Control+Shift+S');
  await sleep(500);
  console.log('Split view toggled');
  
  // Test 7: Tab strip interactions
  console.log('\n=== TEST 7: Tab Strip ===');
  const tabStrip = page.locator('[role="tablist"], .tab-strip, .tabs').first();
  if (await tabStrip.isVisible({ timeout: 1000 })) {
    console.log('Tab strip found');
    const tabs_list = tabStrip.locator('[role="tab"], .tab').all();
    console.log('Tab count:', (await tabs_list).length);
  }
  
  // Test 8: Settings (Ctrl+,)
  console.log('\n=== TEST 8: Settings (Ctrl+Comma) ===');
  await page.keyboard.press('Control+,');
  await sleep(500);
  const settings = page.locator('[role="dialog"], .settings, .modal').first();
  if (await settings.isVisible({ timeout: 1000 })) {
    console.log('Settings opened');
    await page.keyboard.press('Escape');
  }
  
  // Test 9: Extensions page
  console.log('\n=== TEST 9: Extensions ===');
  await page.goto('ariadne://extensions');
  await sleep(1000);
  console.log('Extensions page loaded');
  
  // Test 10: History
  console.log('\n=== TEST 10: History (Ctrl+H) ===');
  await page.keyboard.press('Control+H');
  await sleep(500);
  const history = page.locator('[role="dialog"], .history, .modal').first();
  if (await history.isVisible({ timeout: 1000 })) {
    console.log('History opened');
    await page.keyboard.press('Escape');
  }
  
  // Test 11: DevTools (F12)
  console.log('\n=== TEST 11: DevTools (F12) ===');
  await page.keyboard.press('F12');
  await sleep(500);
  console.log('DevTools toggled');
  
  // Test 12: Zoom
  console.log('\n=== TEST 12: Zoom (Ctrl+=, Ctrl+-, Ctrl+0) ===');
  await page.keyboard.press('Control+=');
  await sleep(200);
  await page.keyboard.press('Control+-');
  await sleep(200);
  await page.keyboard.press('Control+0');
  await sleep(200);
  console.log('Zoom tested');
  
  // Test 13: Find in page (Ctrl+F)
  console.log('\n=== TEST 13: Find in Page (Ctrl+F) ===');
  await page.keyboard.press('Control+F');
  await sleep(300);
  const findBar = page.locator('[role="searchbox"], .find-bar, input[placeholder*="find"]').first();
  if (await findBar.isVisible({ timeout: 1000 })) {
    await findBar.type('test');
    await sleep(300);
    console.log('Find in page works');
    await page.keyboard.press('Escape');
  }
  
  // Test 14: Print (Ctrl+P)
  console.log('\n=== TEST 14: Print Dialog (Ctrl+P) ===');
  await page.keyboard.press('Control+P');
  await sleep(500);
  await page.keyboard.press('Escape');
  console.log('Print dialog tested');
  
  // Test 15: Fullscreen (F11)
  console.log('\n=== TEST 15: Fullscreen (F11) ===');
  await page.keyboard.press('F11');
  await sleep(500);
  await page.keyboard.press('F11');
  await sleep(300);
  console.log('Fullscreen tested');
  
  // Test 16: View Source (Ctrl+U)
  console.log('\n=== TEST 16: View Source (Ctrl+U) ===');
  await page.keyboard.press('Control+U');
  await sleep(500);
  await page.keyboard.press('Control+W');
  await sleep(300);
  console.log('View source tested');
  
  // Test 17: Right-click context menu
  console.log('\n=== TEST 17: Context Menu ===');
  await page.goto('https://example.com');
  await sleep(1000);
  await page.mouse.click(200, 200, { button: 'right' });
  await sleep(300);
  await page.keyboard.press('Escape');
  console.log('Context menu tested');
  
  // Test 18: Close tab (Ctrl+W)
  console.log('\n=== TEST 18: Close Tab (Ctrl+W) ===');
  await page.keyboard.press('Control+W');
  await sleep(500);
  console.log('Tab closed');
  
  // Test 19: Reopen closed tab (Ctrl+Shift+T)
  console.log('\n=== TEST 19: Reopen Tab (Ctrl+Shift+T) ===');
  await page.keyboard.press('Control+Shift+T');
  await sleep(500);
  console.log('Tab reopened');
  
  // Test 20: Private window
  console.log('\n=== TEST 20: Private Window (Ctrl+Shift+N) ===');
  await page.keyboard.press('Control+Shift+N');
  await sleep(1000);
  const windows2 = runningApp.windows();
  console.log('Windows after private:', windows2.length);
  
  console.log('\n=== ALL TESTS COMPLETE ===');
  
  await runningApp.close();
}

run().catch(console.error);