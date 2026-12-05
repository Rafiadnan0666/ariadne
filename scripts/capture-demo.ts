#!/usr/bin/env node
/**
 * Ariadne Browser Demo Frame Capture
 * 
 * Usage:
 *   npm run build                    # Build the app first
 *   npx tsx scripts/capture-demo.ts  # Capture frames to ./demo-frames/
 *   ffmpeg -framerate 30 -i demo-frames/frame-%04d.png -c:v libx264 -pix_fmt yuv420p demo.mp4
 * 
 * Requires: npm i -D playwright tsx
 */

import { _electron as electron, ElectronApplication, Page } from 'playwright';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

const FRAME_DIR = path.join(__dirname, '../demo-frames');
const APP_PATH = path.join(__dirname, '..'); // Project root, electron . runs from here
const DEBUG_PORT = 9222;
const TARGET_FPS = 2; // Capture every 500ms during actions
const FRAME_PREFIX = 'frame-';

interface DemoStep {
  name: string;
  description: string;
  duration: number; // seconds to hold/record
  action?: (page: Page, app: ElectronApplication) => Promise<void>;
  waitFor?: string; // selector to wait for
}

const DEMO_STEPS: DemoStep[] = [
  // ========== INTRO ==========
  {
    name: '01-cold-start',
    description: 'App launch - show startup speed',
    duration: 3,
    waitFor: '.tab-strip, .split-workspace, [data-testid="workspace"]',
  },
  {
    name: '02-initial-workspace',
    description: 'Initial workspace with empty tab',
    duration: 2,
  },

  // ========== TAB RAIL DOCKING ==========
  {
    name: '03-settings-open',
    description: 'Open Settings via Ctrl+, or menu',
    duration: 1,
    action: async (page) => {
      await page.keyboard.press('Control+Comma');
      await page.waitForSelector('.settings-page, [data-testid="settings"]', { timeout: 5000 });
    },
  },
  {
    name: '04-appearance-tab',
    description: 'Navigate to Appearance section',
    duration: 1,
    action: async (page) => {
      await page.click('text=Appearance, [data-testid="settings-appearance"], nav >> text=Appearance');
      await page.waitForTimeout(500);
    },
  },
  {
    name: '05-dock-left',
    description: 'Tab rail docked left (default)',
    duration: 2,
    action: async (page) => {
      const leftOption = page.locator('text=Left, [value="left"], label:has-text("Left")').first();
      if (await leftOption.isVisible({ timeout: 1000 })) await leftOption.click();
    },
  },
  {
    name: '06-dock-right',
    description: 'Tab rail docked right',
    duration: 2,
    action: async (page) => {
      await page.click('text=Right, [value="right"], label:has-text("Right")');
      await page.waitForTimeout(800);
    },
  },
  {
    name: '07-dock-top',
    description: 'Tab rail docked top (horizontal)',
    duration: 2,
    action: async (page) => {
      await page.click('text=Top, [value="top"], label:has-text("Top")');
      await page.waitForTimeout(800);
    },
  },
  {
    name: '08-dock-bottom',
    description: 'Tab rail docked bottom',
    duration: 2,
    action: async (page) => {
      await page.click('text=Bottom, [value="bottom"], label:has-text("Bottom")');
      await page.waitForTimeout(800);
    },
  },
  {
    name: '09-dock-left-restore',
    description: 'Restore left dock',
    duration: 1,
    action: async (page) => {
      await page.click('text=Left, [value="left"], label:has-text("Left")');
      await page.keyboard.press('Escape'); // Close settings
      await page.waitForTimeout(500);
    },
  },

  // ========== TAB OPERATIONS ==========
  {
    name: '10-new-tabs',
    description: 'Open 5 tabs with varied content',
    duration: 3,
    action: async (page) => {
      const urls = [
        'https://github.com',
        'https://developer.mozilla.org',
        'https://react.dev',
        'https://electronjs.org',
        'https://typescriptlang.org',
      ];
      for (const url of urls) {
        await page.keyboard.press('Control+T');
        await page.waitForTimeout(200);
        await page.locator('.address-bar input, [data-testid="address-bar"] input, input[type="url"]').first().fill(url);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(1500); // Let page load
      }
    },
  },
  {
    name: '11-tab-reorder',
    description: 'Drag-reorder tabs in rail',
    duration: 3,
    action: async (page) => {
      const tabs = page.locator('.tab-item, [data-testid="tab"], .tab-strip >> .tab').first();
      // Playwright drag is flaky in Electron; simulate with keyboard
      await page.keyboard.press('Control+Shift+Tab'); // Move back
      await page.waitForTimeout(500);
      await page.keyboard.press('Control+Tab'); // Move forward
      await page.waitForTimeout(500);
    },
  },
  {
    name: '12-pin-tab',
    description: 'Pin first tab',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+1'); // Focus first tab
      await page.waitForTimeout(200);
      await page.keyboard.press('Alt+P'); // Pin shortcut (if mapped) or context menu
      // Fallback: right-click tab -> Pin
      const firstTab = page.locator('.tab-item, [data-testid="tab"]').first();
      await firstTab.click({ button: 'right' });
      await page.click('text=Pin, [role="menuitem"]:has-text("Pin")').catch(() => {});
      await page.waitForTimeout(500);
    },
  },

  // ========== SPLIT VIEW ==========
  {
    name: '13-split-view-enter',
    description: 'Enter split view (2 panes)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+S');
      await page.waitForTimeout(1000);
    },
  },
  {
    name: '14-split-3-pane',
    description: 'Add third pane',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+S');
      await page.waitForTimeout(1000);
    },
  },
  {
    name: '15-split-4-pane',
    description: 'Add fourth pane',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+S');
      await page.waitForTimeout(1000);
    },
  },
  {
    name: '16-split-flip-layout',
    description: 'Flip row/column layout (Ctrl+Shift+L)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+L');
      await page.waitForTimeout(800);
      await page.keyboard.press('Control+Shift+L'); // Flip back
      await page.waitForTimeout(800);
    },
  },
  {
    name: '17-split-focus-panes',
    description: 'Click to focus each pane',
    duration: 3,
    action: async (page) => {
      const panes = page.locator('.pane, .split-pane, [data-testid="pane"], webview');
      const count = await panes.count();
      for (let i = 0; i < Math.min(count, 4); i++) {
        await panes.nth(i).click();
        await page.waitForTimeout(500);
      }
    },
  },
  {
    name: '18-split-close-panes',
    description: 'Close panes back to single',
    duration: 2,
    action: async (page) => {
      // Close all but one - use keyboard or close buttons
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Control+Shift+W'); // Close pane shortcut if exists
        await page.waitForTimeout(500);
      }
    },
  },

  // ========== DETACH / MERGE ==========
  {
    name: '19-detach-tab',
    description: 'Detach tab to new window (Ctrl+Shift+M)',
    duration: 3,
    action: async (page, app) => {
      await page.keyboard.press('Control+Shift+M');
      await page.waitForTimeout(1500);
      // New window opened - capture it
      const windows = app.windows();
      if (windows.length > 1) {
        const newWindow = windows[windows.length - 1];
        await captureWindow(newWindow, '19-detached-window');
        // Close it for clean demo
        await newWindow.close();
      }
    },
  },
  {
    name: '20-move-tab-menu',
    description: 'Right-click tab -> Move to window',
    duration: 2,
    action: async (page) => {
      const tab = page.locator('.tab-item, [data-testid="tab"]').first();
      await tab.click({ button: 'right' });
      await page.waitForTimeout(300);
      // Just show menu exists
      await page.keyboard.press('Escape');
    },
  },
  {
    name: '21-windows-button',
    description: 'Windows button in tab rail lists windows',
    duration: 2,
    action: async (page) => {
      await page.click('.windows-button, [data-testid="windows-btn"], button:has-text("Windows")');
      await page.waitForTimeout(1000);
      await page.keyboard.press('Escape');
    },
  },

  // ========== EXTENSIONS ==========
  {
    name: '22-extensions-settings',
    description: 'Open Extensions settings',
    duration: 1,
    action: async (page) => {
      await page.keyboard.press('Control+Comma');
      await page.click('text=Extensions, [data-testid="settings-extensions"]');
      await page.waitForTimeout(500);
    },
  },
  {
    name: '23-load-unpacked',
    description: 'Load unpacked extension button',
    duration: 2,
    action: async (page) => {
      // Just show the UI - don't actually load
      await page.hover('text=Load unpacked, button:has-text("Load unpacked")');
      await page.waitForTimeout(1000);
    },
  },
  {
    name: '24-extensions-list',
    description: 'Show installed extensions list',
    duration: 2,
  },
  {
    name: '25-close-settings',
    description: 'Close settings',
    duration: 0.5,
    action: async (page) => {
      await page.keyboard.press('Escape');
    },
  },

  // ========== GOOGLE ACCOUNT ==========
  {
    name: '26-account-settings',
    description: 'Account settings - detect Google account',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Comma');
      await page.click('text=Account, [data-testid="settings-account"]');
      await page.waitForTimeout(500);
    },
  },
  {
    name: '27-detect-account',
    description: 'Click Detect Account button',
    duration: 2,
    action: async (page) => {
      await page.hover('text=Detect, button:has-text("Detect")');
      await page.waitForTimeout(1000);
    },
  },

  // ========== AI LAYER ==========
  {
    name: '28-ai-settings',
    description: 'AI Settings panel',
    duration: 1,
    action: async (page) => {
      await page.click('text=AI, [data-testid="settings-ai"]');
      await page.waitForTimeout(500);
    },
  },
  {
    name: '29-provider-list',
    description: 'Show 14 provider options',
    duration: 3,
    action: async (page) => {
      await page.hover('text=Add Provider, button:has-text("Add")');
      await page.waitForTimeout(1500);
      // Scroll through list
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(300);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(300);
      await page.keyboard.press('Escape');
    },
  },
  {
    name: '30-model-slots',
    description: '5 model slots: fastBrowsing, research, reasoning, coding, verification',
    duration: 3,
  },
  {
    name: '31-ai-sidebar-open',
    description: 'Open AI Sidebar (Ctrl+Shift+A)',
    duration: 1,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+A');
      await page.waitForSelector('.chat-sidebar, [data-testid="ai-sidebar"]', { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(500);
    },
  },
  {
    name: '32-chat-interface',
    description: 'Chat interface with streaming indicator',
    duration: 2,
  },
  {
    name: '33-cross-tab-context',
    description: 'Cross-tab context badge / citation UI',
    duration: 2,
  },
  {
    name: '34-close-sidebar',
    description: 'Close AI sidebar',
    duration: 0.5,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+A');
    },
  },

  // ========== AGENT ==========
  {
    name: '35-agent-approval',
    description: 'Agent approval modal (show UI only)',
    duration: 2,
    action: async (page) => {
      // Trigger agent via chat or shortcut - just show modal exists
      await page.keyboard.press('Control+Shift+A');
      await page.waitForTimeout(500);
      // Type a command that would trigger agent
      const input = page.locator('.chat-input, [data-testid="chat-input"], textarea').first();
      if (await input.isVisible({ timeout: 1000 })) {
        await input.fill('Go to github.com and search for electron');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(2000); // Wait for approval modal
        await page.keyboard.press('Escape'); // Dismiss
      }
      await page.keyboard.press('Control+Shift+A'); // Close sidebar
    },
  },

  // ========== SECURITY ==========
  {
    name: '36-security-settings',
    description: 'Security settings: HTTPS-only, DoH, HIBP, CSP',
    duration: 3,
    action: async (page) => {
      await page.keyboard.press('Control+Comma');
      await page.click('text=Security, [data-testid="settings-security"]');
      await page.waitForTimeout(1000);
      // Scroll through options
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(500);
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(500);
    },
  },
  {
    name: '37-privacy-settings',
    description: 'Privacy: adblock, breach check, private windows',
    duration: 2,
    action: async (page) => {
      await page.click('text=Privacy, [data-testid="settings-privacy"]');
      await page.waitForTimeout(800);
    },
  },

  // ========== BROWSER BASICS ==========
  {
    name: '38-address-bar',
    description: 'Address bar: URL entry, search, suggestions',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Escape'); // Close settings
      await page.waitForTimeout(300);
      await page.keyboard.press('Control+L');
      await page.waitForTimeout(200);
      await page.locator('.address-bar input, [data-testid="address-bar"] input').first().fill('https://example.com');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(2000);
    },
  },
  {
    name: '39-navigation-buttons',
    description: 'Back, Forward, Reload, Home',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Alt+Left');
      await page.waitForTimeout(500);
      await page.keyboard.press('Alt+Right');
      await page.waitForTimeout(500);
      await page.keyboard.press('Control+R');
      await page.waitForTimeout(1000);
    },
  },
  {
    name: '40-find-in-page',
    description: 'Find in page (Ctrl+F)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+F');
      await page.waitForTimeout(300);
      await page.locator('.find-input, [data-testid="find"] input').first().fill('example');
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
    },
  },
  {
    name: '41-zoom-controls',
    description: 'Zoom in/out/reset (Ctrl+/-, Ctrl+0)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Equal');
      await page.waitForTimeout(300);
      await page.keyboard.press('Control+Minus');
      await page.waitForTimeout(300);
      await page.keyboard.press('Control+0');
      await page.waitForTimeout(300);
    },
  },
  {
    name: '42-bookmarks-bar',
    description: 'Bookmarks bar toggle (Ctrl+Shift+B)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+Shift+B');
      await page.waitForTimeout(800);
      await page.keyboard.press('Control+Shift+B');
    },
  },
  {
    name: '43-history-page',
    description: 'History page (Ctrl+H)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+H');
      await page.waitForTimeout(1000);
      await page.keyboard.press('Escape');
    },
  },
  {
    name: '44-downloads-panel',
    description: 'Downloads panel (Ctrl+J)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+J');
      await page.waitForTimeout(1000);
      await page.keyboard.press('Escape');
    },
  },
  {
    name: '45-new-tab-page',
    description: 'New tab page with top sites',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+T');
      await page.waitForTimeout(800);
    },
  },
  {
    name: '46-private-window',
    description: 'Private window (Ctrl+Shift+N)',
    duration: 3,
    action: async (page, app) => {
      await page.keyboard.press('Control+Shift+N');
      await page.waitForTimeout(1500);
      const windows = app.windows();
      if (windows.length > 1) {
        const privateWindow = windows[windows.length - 1];
        await captureWindow(privateWindow, '46-private-window');
        await privateWindow.close();
      }
    },
  },
  {
    name: '47-devtools',
    description: 'DevTools (F12)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('F12');
      await page.waitForTimeout(1000);
      await page.keyboard.press('F12');
    },
  },
  {
    name: '48-view-source',
    description: 'View source (Ctrl+U)',
    duration: 2,
    action: async (page) => {
      await page.keyboard.press('Control+U');
      await page.waitForTimeout(1000);
      await page.keyboard.press('Control+W');
    },
  },

  // ========== STATUS BAR ==========
  {
    name: '49-status-bar',
    description: 'Status bar: loading, zoom, security, split, account badges',
    duration: 3,
  },

  // ========== CLOSING ==========
  {
    name: '50-final-workspace',
    description: 'Final workspace overview',
    duration: 3,
  },
];

let frameCounter = 0;

function ensureFrameDir() {
  if (!fs.existsSync(FRAME_DIR)) {
    fs.mkdirSync(FRAME_DIR, { recursive: true });
  }
  // Clear old frames
  for (const file of fs.readdirSync(FRAME_DIR)) {
    if (file.startsWith(FRAME_PREFIX) && file.endsWith('.png')) {
      fs.unlinkSync(path.join(FRAME_DIR, file));
    }
  }
}

function nextFrameName(stepName: string): string {
  const num = String(++frameCounter).padStart(4, '0');
  return `${FRAME_PREFIX}${num}-${stepName}.png`;
}

async function capturePage(page: Page, stepName: string) {
  const filename = nextFrameName(stepName);
  const filepath = path.join(FRAME_DIR, filename);
  await page.screenshot({ path: filepath, fullPage: true });
  console.log(`  📸 ${filename}`);
}

async function captureWindow(window: Page, stepName: string) {
  const filename = nextFrameName(stepName);
  const filepath = path.join(FRAME_DIR, filename);
  await window.screenshot({ path: filepath, fullPage: true });
  console.log(`  📸 ${filename} (window)`);
}

async function runDemoStep(page: Page, app: ElectronApplication, step: DemoStep) {
  console.log(`\n🎬 ${step.name}: ${step.description}`);

  if (step.action) {
    try {
      await step.action(page, app);
    } catch (e) {
      console.warn(`  ⚠️ Action failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (step.waitFor) {
    try {
      await page.waitForSelector(step.waitFor, { timeout: 10000 });
    } catch {
      console.warn(`  ⚠️ Selector not found: ${step.waitFor}`);
    }
  }

  // Capture frames during the duration
  const framesToCapture = Math.max(1, Math.floor(step.duration * TARGET_FPS));
  for (let i = 0; i < framesToCapture; i++) {
    await capturePage(page, step.name);
    if (i < framesToCapture - 1) {
      await page.waitForTimeout(1000 / TARGET_FPS);
    }
  }
}

async function main() {
  console.log('🚀 Ariadne Browser Demo Frame Capture');
  console.log('=====================================\n');

  ensureFrameDir();

  // Build check
  const distMain = path.join(APP_PATH, 'dist', 'main', 'index.js');
  if (!fs.existsSync(distMain)) {
    console.error('❌ App not built. Run: npm run build');
    process.exit(1);
  }

  console.log('🔧 Launching Electron with CDP...');
  const app = await electron.launch({
    args: ['.', `--remote-debugging-port=${DEBUG_PORT}`],
    cwd: APP_PATH,
    env: { ...process.env, NODE_ENV: 'production' },
    timeout: 60000,
  });

  // Get the first window (main page)
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(2000); // Let UI settle

  console.log('✅ App launched, starting capture...\n');

  try {
    for (const step of DEMO_STEPS) {
      await runDemoStep(page, app, step);
    }
  } catch (e) {
    console.error('❌ Demo failed:', e);
  } finally {
    await app.close();
    console.log(`\n✅ Capture complete: ${frameCounter} frames in ${FRAME_DIR}`);
    console.log('\n📹 To create video:');
    console.log(`   ffmpeg -framerate 30 -i ${FRAME_DIR}/${FRAME_PREFIX}%04d-*.png -c:v libx264 -pix_fmt yuv420p -vf "fps=30,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2" demo.mp4`);
    console.log('\n   Or for faster GIF:');
    console.log(`   ffmpeg -framerate 10 -i ${FRAME_DIR}/${FRAME_PREFIX}%04d-*.png -vf "fps=10,scale=1280:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" demo.gif`);
  }
}

main().catch(console.error);