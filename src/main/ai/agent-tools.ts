import { BrowserWindow, nativeImage, webContents, app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { ToolDefinition } from './types';
import { pageExtractor } from './context/PageExtractor';
import { AgentPermissions, normalizePlanItems, permissionDeniedMessage } from '../../shared/agent';
import { CitationStyle, NewSourceInput, ResearchSource } from '../../shared/research';
import { researchStore } from '../research/store';
import { designStore } from '../design/store';
import { docsStore } from '../docs/store';
import { chatSessionStore } from './chat-sessions';
import {
  ensureResearchForChat,
  linkArtifactToSession,
  prepareArtifactLinks,
  syncArtifactChatLink,
  type LinkContext,
} from '../sessions/links';
import { activeDesignPage, designOutline, type DesignDocument } from '../../shared/design';
import { fetchDesignImage, generateDesignImage, searchDesignImages, upscaleDesignImage } from '../studio/images';
import { docOutline, docWordCount } from '../../shared/docs';
import { writeDocModel } from '../docs/docx-io';
import { writePptxFromDesign, writePptxFromDoc } from '../docs/pptx-io';
import { personalityVault } from '../personality/vault';
import type { SwarmEvent } from './swarm';
import { isSearchEngineHost, rankSearchResults, isChallengePage } from './search-results';

export interface AgentTabInfo {
  id: string;
  title: string;
  url: string;
  active: boolean;
  isPrivate?: boolean;
}

/** A human verification step that stopped the agent on a page. */
export interface PageChallenge {
  kind: 'recaptcha' | 'hcaptcha' | 'turnstile' | 'cloudflare' | 'captcha' | 'otp' | 'verification';
  label: string;
  message: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface AgentHandoffInfo {
  kind: string;
  reason: string;
  label?: string;
  url?: string;
  tabId?: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface AgentToolContext {
  tabId: string;
  webContentsId: number;
  window: BrowserWindow;
  /** The tab page tools currently operate on. open_tabs/switch_tab mutate this. */
  activeTabId?: string;
  permissions?: AgentPermissions;
  sessionId?: string;
  /** Chat session that owns this agent run; research/design/docs links derive from it. */
  chatSessionId?: string;
  /** Resolve a tab's live WebContents without changing the visible tab. */
  getTabContents?: (tabId: string) => Electron.WebContents | null;
  listTabs?: () => AgentTabInfo[];
  /** Open real browser tabs and resolve once their first load settles. */
  openTabs?: (urls: string[], options: { background: boolean; waitTimeoutMs?: number }) => Promise<AgentTabInfo[]>;
  switchTab?: (tabId: string) => Promise<boolean>;
  waitForTab?: (tabId: string, timeoutMs: number) => Promise<boolean>;
  /** Ask the user (via the renderer) to approve a mutating action. */
  requestApproval?: (toolCall: { id: string; type: 'function'; function: { name: string; arguments: string } }, preview: string) => Promise<boolean>;
  /** Retrieve ranked passages from the cross-tab embedding store (RAG). */
  ragContext?: (query: string, options?: { maxChunks?: number; tabIds?: string[]; minScore?: number; includePrivate?: boolean }) => Promise<{
    context: string;
    sources: Array<{ tabId: string; title: string; url: string }>;
    totalChunks: number;
  }>;
  /** Feed a tab into the RAG store after the agent reads it. */
  ingestTab?: (tabId: string) => Promise<void>;
  /** Write a paper or the session summary to a real DOCX/PDF/HTML file. */
  exportDocument?: (input: {
    target: 'paper' | 'summary';
    paperId?: string;
    format: 'docx' | 'html' | 'pdf';
    templateDocumentId?: string;
    templatePath?: string;
  }) => Promise<{ path: string; format: 'docx' | 'html' | 'pdf'; title: string }>;
  /** Cancellation signal for the current agent run (Stop button / window closed). */
  signal?: AbortSignal;
  /** Absolute epoch ms deadline shared by the run and its swarm sub-agents. */
  deadlineAt?: number;
  /** Active model for the current run (used by swarm sub-agents). */
  activeModelId?: string;
  /** Restrict tools available inside a swarm sub-agent. */
  allowedTools?: string[];
  /** Nesting depth of swarm sub-agents. */
  swarmDepth?: number;
  /** Progress callback for parallel swarm subtasks. */
  onSwarm?: (event: SwarmEvent) => void;
  /** Bring the user's window forward and highlight a blocking verification step. */
  onHandoff?: (info: AgentHandoffInfo) => void | Promise<void>;
}

export interface ToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
  denied?: boolean;
  requiresApproval?: boolean;
  preview?: string;
}

/** Tools that change the page, navigate, open tabs or export files require user approval. */
export const AGENT_APPROVAL_TOOLS = new Set(['navigate', 'search', 'research', 'open_tabs', 'click', 'type', 'select', 'check', 'uncheck', 'submit', 'fileUpload', 'export_document', 'docs_export', 'design_export', 'social_post']);

/** Tools that do not need a live page (research workspace + tab management). */
const LOCAL_TOOLS = new Set([
  'open_tabs',
  'list_tabs',
  'switch_tab',
  'read_session',
  'update_summary',
  'add_finding',
  'add_source',
  'write_paper',
  'append_paper_section',
  'read_paper',
  'export_document',
  'design_list',
  'design_read',
  'design_create',
  'design_apply',
  'design_from_html',
  'design_export',
  'design_draw',
  'image_search',
  'image_fetch',
  'image_upscale',
  'social_post',
  'docs_list',
  'docs_read',
  'docs_create',
  'docs_edit',
  'docs_apply_template',
  'docs_export',
  'swarm',
  'read_personality',
  'request_user_action',
  'retrieve',
  'update_plan',
]);

const NAV_TIMEOUT_MS = 30000;
const SEARCH_NAV_TIMEOUT_MS = 15000;
const SCRIPT_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function currentTabId(context: AgentToolContext): string {
  return context.activeTabId || context.tabId;
}

function getContents(context: AgentToolContext, tabId?: string): Electron.WebContents | null {
  const target = tabId || currentTabId(context);
  try {
    if (context.getTabContents) {
      const resolved = context.getTabContents(target);
      if (resolved && !resolved.isDestroyed()) return resolved;
    }
    if (target === context.tabId && webContents) {
      const wc = webContents.fromId(context.webContentsId);
      if (wc && !wc.isDestroyed()) return wc;
    }
  } catch {
    // A closed tab or a non-Electron test harness has no live contents.
  }
  return null;
}

function tabInfo(context: AgentToolContext, tabId: string): AgentTabInfo | null {
  return context.listTabs?.().find((tab) => tab.id === tabId) ?? null;
}

function pageUrl(wc: Electron.WebContents): string | undefined {
  try {
    return wc.getURL() || undefined;
  } catch {
    return undefined;
  }
}

const CHALLENGE_SCRIPT = `
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const cssEscape = (value) => (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(String(value)) : String(value).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
  const selectorOf = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + cssEscape(el.id);
    const name = el.getAttribute('name');
    if (name) return el.tagName.toLowerCase() + '[name="' + String(name).replace(/"/g, '\\\\"') + '"]';
    const classes = Array.from(el.classList || []).filter((c) => c.length < 40 && !/^(ng-|css-|sc-|jsx-|svelte-)/.test(c)).slice(0, 2);
    if (classes.length) return el.tagName.toLowerCase() + '.' + classes.map(cssEscape).join('.');
    const path = [];
    let node = el;
    for (let i = 0; i < 4 && node && node.nodeType === 1; i++) {
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const sibs = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
      }
      path.unshift(part);
      node = parent;
    }
    return path.join(' > ');
  };
  const findVisible = (selectors, minWidth, minHeight) => {
    for (const selector of selectors) {
      let list = [];
      try { list = Array.from(document.querySelectorAll(selector)); } catch (e) { list = []; }
      for (const el of list) {
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < (minWidth || 1) || rect.height < (minHeight || 1)) continue;
        return el;
      }
    }
    return null;
  };
  const widget = (kind, label, message, el, container) => {
    const target = container && isVisible(container) ? container : el;
    return { kind, label, message, selector: selectorOf(target), rect: rectOf(target) };
  };

  // Cloudflare Turnstile widget on a normal form.
  const turnstile = findVisible(['iframe[src*="challenges.cloudflare.com"]'], 70, 30);
  if (turnstile) {
    return widget('turnstile', 'Cloudflare Turnstile', 'Complete the Cloudflare Turnstile human verification in the browser window.', turnstile, turnstile.closest('.cf-turnstile, [data-turnstile], form'));
  }

  // Google reCAPTCHA (skip the invisible badge that sits in a page corner).
  const recaptchaIframes = Array.from(document.querySelectorAll('iframe[src*="recaptcha"]')).filter((el) => {
    if (!isVisible(el) || el.closest('.grecaptcha-badge')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 60 && rect.height >= 30;
  });
  if (recaptchaIframes.length > 0) {
    const el = recaptchaIframes[0];
    return widget('recaptcha', 'Google reCAPTCHA', 'Complete the Google reCAPTCHA verification in the browser window.', el, el.closest('.g-recaptcha, form'));
  }
  const recaptchaBox = findVisible(['.g-recaptcha:not([data-size="invisible"]), [data-sitekey].g-recaptcha'], 40, 30);
  if (recaptchaBox) {
    return widget('recaptcha', 'Google reCAPTCHA', 'Complete the Google reCAPTCHA verification in the browser window.', recaptchaBox, recaptchaBox);
  }

  // hCaptcha.
  const hcaptcha = findVisible(['iframe[src*="hcaptcha.com"]', '.h-captcha', '[data-hcaptcha-widget-id]'], 40, 30);
  if (hcaptcha) {
    return widget('hcaptcha', 'hCaptcha verification', 'Complete the hCaptcha human verification in the browser window.', hcaptcha, hcaptcha.closest('.h-captcha, form'));
  }

  // Generic image/text CAPTCHA fields or widgets.
  const generic = findVisible(['input[name*="captcha" i]', 'input[id*="captcha" i]', 'img[src*="captcha" i]', '[class*="captcha" i]:not(body):not(html)', '[id*="captcha" i]:not(body):not(html)'], 30, 18);
  if (generic) {
    return widget('captcha', 'CAPTCHA verification', 'Solve the CAPTCHA / human verification in the browser window.', generic, generic.closest('form, [role="dialog"]') || generic);
  }

  const title = (document.title || '').trim();
  const bodyText = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 5000);

  // Cloudflare interstitial / browser check page.
  const cfMarker = findVisible(['#challenge-running', '#challenge-stage', '#challenge-form', '#cf-challenge-running', '.cf-browser-verification'], 20, 12);
  const cfText = /just a moment|attention required|checking your browser|verify you are human|enable javascript and cookies to continue/i.test(title + '\\n' + bodyText) &&
    /cloudflare|checking your browser|just a moment|ray id/i.test(title + '\\n' + bodyText + '\\n' + location.hostname);
  if (cfMarker || cfText) {
    const el = cfMarker || document.body || document.documentElement;
    return { kind: 'cloudflare', label: 'Cloudflare security check', message: 'Cloudflare is checking this browser. Complete the security check in the browser window.', selector: selectorOf(el), rect: rectOf(el) };
  }

  // One-time verification codes.
  const otpCandidates = Array.from(document.querySelectorAll('input')).filter(isVisible).filter((el) => {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (['password', 'email', 'checkbox', 'radio', 'submit', 'button', 'file', 'hidden'].includes(type)) return false;
    const direct = ((el.getAttribute('autocomplete') || '') + ' ' + (el.getAttribute('name') || '') + ' ' + (el.id || '')).toLowerCase();
    if (/one-time-code|otp|verification[_-]?code|two[_-]?factor|2fa|mfa|passcode|security[_-]?code/.test(direct)) return true;
    const labels = el.labels ? Array.from(el.labels).map((label) => label.innerText || '').join(' ') : '';
    const hint = [labels, el.getAttribute('aria-label') || '', el.getAttribute('placeholder') || '', (el.closest('form') ? el.closest('form').innerText || '' : '').slice(0, 800)].join(' ');
    return /verification code|one[- ]time|two[- ]factor|2fa|security code|enter (the )?code|verify your/i.test(hint) && /numeric|tel|text/.test(type + ' ' + (el.getAttribute('inputmode') || '') + ' ' + (el.getAttribute('maxlength') || ''));
  });
  if (otpCandidates.length > 0) {
    const el = otpCandidates[0];
    return widget('otp', 'Verification code', 'This page is asking for a one-time verification code. Enter the code in the browser window.', el, el.closest('form') || el);
  }

  // Identity / human verification interstitials without a known widget.
  const heading = (() => {
    const el = document.querySelector('h1, h2, [role="heading"]');
    return el ? (el.innerText || '').trim() : '';
  })();
  if (/verify (you are|your identity|it's you)|human verification|security check|are you a robot|bot check|two-factor authentication|confirm your identity/i.test(title + ' ' + heading)) {
    const el = document.querySelector('h1, h2, [role="heading"]') || document.body;
    return { kind: 'verification', label: 'Identity verification', message: 'This page requires human verification before continuing.', selector: selectorOf(el), rect: rectOf(el) };
  }
  return null;
`;

/** Detect CAPTCHA, Cloudflare, OTP or human-verification blocks on the page. */
async function detectChallenge(wc: Electron.WebContents): Promise<PageChallenge | null> {
  try {
    const output = (await runScript(wc, CHALLENGE_SCRIPT)) as (PageChallenge & { __error?: string }) | null;
    if (!output || output.__error || !output.kind) return null;
    return output;
  } catch {
    return null;
  }
}

/** Visually flag the blocking element inside the page until the user interacts. */
async function highlightChallenge(wc: Electron.WebContents, selector: string | undefined, label: string): Promise<void> {
  if (!selector) return;
  try {
    await runScript(
      wc,
      `
      const selector = ${JSON.stringify(selector)};
      const label = ${JSON.stringify(label)};
      let target = null;
      try { target = document.querySelector(selector); } catch (e) { target = null; }
      if (!target) {
        const candidates = Array.from(document.querySelectorAll('iframe, input, .g-recaptcha, .h-captcha, .cf-turnstile, #challenge-running, [class*="captcha" i], h1, h2'));
        target = candidates.find((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }) || null;
      }
      document.querySelectorAll('[data-ariadne-handoff-banner], [data-ariadne-handoff-style]').forEach((node) => node.remove());
      document.querySelectorAll('[data-ariadne-handoff-target]').forEach((node) => {
        node.removeAttribute('data-ariadne-handoff-target');
      });
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'center' });
        target.setAttribute('data-ariadne-handoff-target', '1');
      }
      const style = document.createElement('style');
      style.setAttribute('data-ariadne-handoff-style', '1');
      style.textContent = '@keyframes ariadneHandoffPulse { 0%,100% { box-shadow: 0 0 0 5px rgba(245,158,11,.38), 0 0 0 14px rgba(245,158,11,.16); } 50% { box-shadow: 0 0 0 9px rgba(245,158,11,.5), 0 0 0 22px rgba(245,158,11,.08); } } [data-ariadne-handoff-target="1"] { outline: 4px solid #f59e0b !important; outline-offset: 4px !important; animation: ariadneHandoffPulse 1.3s ease-in-out infinite !important; border-radius: 6px !important; }';
      document.documentElement.appendChild(style);
      const banner = document.createElement('div');
      banner.setAttribute('data-ariadne-handoff-banner', '1');
      banner.textContent = 'Ariadne needs you: ' + label;
      banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:10px 16px;border-radius:999px;background:#b45309;color:#fff;font:600 13px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3);pointer-events:none;max-width:90vw;text-align:center;';
      document.documentElement.appendChild(banner);
      const cleanup = () => {
        document.querySelectorAll('[data-ariadne-handoff-banner], [data-ariadne-handoff-style]').forEach((node) => node.remove());
        document.querySelectorAll('[data-ariadne-handoff-target="1"]').forEach((node) => {
          try { node.removeAttribute('data-ariadne-handoff-target'); } catch (e) {}
        });
      };
      setTimeout(cleanup, 180000);
      document.addEventListener('pointerdown', () => {
        document.querySelectorAll('[data-ariadne-handoff-banner]').forEach((node) => node.remove());
      }, { once: true, capture: true });
      return { highlighted: Boolean(target) };
      `
    );
  } catch {
    // Highlighting is cosmetic; the handoff still works when the page has navigated.
  }
}

/** Hand control to the user, notify the window and highlight the blocker. */
async function handoffToUser(
  context: AgentToolContext,
  wc: Electron.WebContents,
  info: AgentHandoffInfo
): Promise<ToolResult> {
  try {
    await context.onHandoff?.(info);
  } catch {
    // Window attention/notifications are best-effort.
  }
  return {
    success: true,
    result: {
      handoff: true,
      reason: info.reason,
      challenge: {
        kind: info.kind,
        label: info.label,
        selector: info.selector,
        rect: info.rect,
      },
      url: info.url || pageUrl(wc),
      tabId: info.tabId,
      note: 'The user has been notified and the blocking element is highlighted. Stop the plan and wait for the user to resume.',
    },
  };
}

/** If a CAPTCHA/Cloudflare/OTP/verification block is visible, hand off. */
async function challengeGuard(
  context: AgentToolContext,
  wc: Electron.WebContents,
  tabId?: string
): Promise<ToolResult | null> {
  const challenge = await detectChallenge(wc);
  if (!challenge) return null;
  await highlightChallenge(wc, challenge.selector, challenge.label);
  const reason = `${challenge.label}: ${challenge.message} Ariadne paused and highlighted the blocking element. Complete it in the browser window, then click Resume (or tell Ariadne to continue).`;
  return handoffToUser(context, wc, {
    kind: challenge.kind,
    label: challenge.label,
    reason,
    selector: challenge.selector,
    rect: challenge.rect,
    tabId: tabId || currentTabId(context),
    url: pageUrl(wc),
  });
}

/** Login forms are user-only. The guard returns details so tools can refuse. */
async function loginGuard(wc: Electron.WebContents, selector: string): Promise<{
  blocked: boolean;
  reason?: string;
  kind?: string;
  label?: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
} | null> {
  try {
    const output = (await runScript(
      wc,
      `
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { blocked: false, missing: true };
      const form = el.closest('form');
      const type = (el.getAttribute('type') || '').toLowerCase();
      const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
      const passwordInForm = Boolean(form && form.querySelector('input[type="password"]'));
      const passwordInPage = Boolean(document.querySelector('input[type="password"]'));
      const passwordField =
        type === 'password' ||
        autocomplete.includes('current-password') ||
        autocomplete.includes('new-password') ||
        (el.getAttribute('name') || '').toLowerCase().includes('password');
      const accountField = Boolean(
        form &&
        form.querySelector('input[type="password"]') &&
        /email|user|login|account|phone/i.test(
          (el.getAttribute('name') || '') + ' ' + (el.getAttribute('autocomplete') || '') + ' ' + (el.id || '')
        )
      );
      const text = (el.innerText || el.textContent || el.value || '').trim().slice(0, 160);
      const submitLike = /sign\\s*in|log\\s*in|login|authenticate|continue with|sign up|register/i.test(text);
      const path = location.pathname.toLowerCase();
      const authPage = /\\/(login|signin|sign-in|auth|account|session)/.test(path);
      const rect = el.getBoundingClientRect();
      const selectorOf = (node) => {
        if (node.id) return '#' + (window.CSS && CSS.escape ? CSS.escape(node.id) : node.id);
        const name = node.getAttribute('name');
        if (name) return node.tagName.toLowerCase() + '[name="' + String(name).replace(/"/g, '\\\\"') + '"]';
        return ${JSON.stringify(selector)};
      };
      return {
        blocked: passwordField || Boolean(accountField) || (submitLike && (passwordInForm || authPage)) || (passwordInPage && submitLike),
        kind: passwordField ? 'password' : accountField ? 'account' : submitLike ? 'submit' : undefined,
        label: passwordField ? 'Password field' : accountField ? 'Account sign-in field' : 'Sign-in control',
        selector: selectorOf(el),
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        passwordInForm,
        passwordInPage,
        text
      };
      `
    )) as {
      blocked?: boolean;
      kind?: string;
      label?: string;
      selector?: string;
      rect?: { x: number; y: number; width: number; height: number };
      passwordInPage?: boolean;
      passwordInForm?: boolean;
      text?: string;
    } | null;
    if (!output) return null;
    if (output.blocked) {
      return {
        blocked: true,
        kind: output.kind,
        label: output.label,
        selector: output.selector,
        rect: output.rect,
        reason:
          'This is a login or account form. Logins are user-only: Ariadne never types credentials or submits authentication forms. Sign in directly in the browser window, then resume.',
      };
    }
    return { blocked: false };
  } catch {
    return null;
  }
}

async function loginPageGuard(
  wc: Electron.WebContents,
  actionText: string
): Promise<{ reason: string; label: string; selector?: string; rect?: { x: number; y: number; width: number; height: number } } | null> {
  try {
    const output = (await runScript(
      wc,
      `
      const text = ${JSON.stringify(actionText)}.toLowerCase();
      const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      });
      const hasPassword = passwords.length > 0;
      const authPath = /\\/(login|signin|sign-in|auth|account|session|checkpoint)/.test(location.pathname.toLowerCase());
      const action = /sign\\s*in|log\\s*in|login|submit|continue|next|verify|authenticate/.test(text);
      const first = passwords[0];
      const rect = first ? first.getBoundingClientRect() : null;
      return {
        blocked: hasPassword && (action || !text),
        authPath,
        hasPassword,
        selector: first ? (first.id ? '#' + (window.CSS && CSS.escape ? CSS.escape(first.id) : first.id) : 'input[type="password"]') : undefined,
        rect: rect ? { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : undefined
      };
      `
    )) as {
      blocked?: boolean;
      selector?: string;
      rect?: { x: number; y: number; width: number; height: number };
    } | null;
    if (output?.blocked) {
      return {
        reason:
          'This page contains a login form and the action would authenticate or advance it. Logins are user-only: sign in directly in the browser window, then resume.',
        label: 'Sign-in form',
        selector: output.selector,
        rect: output.rect,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function asSourceInput(raw: Record<string, unknown>): NewSourceInput {
  return {
    title: raw.title ? String(raw.title) : '',
    authors: raw.authors ? String(raw.authors) : '',
    year: raw.year ? String(raw.year) : '',
    type: (raw.type as NewSourceInput['type']) || 'website',
    container: raw.container ? String(raw.container) : '',
    publisher: raw.publisher ? String(raw.publisher) : '',
    place: raw.place ? String(raw.place) : '',
    volume: raw.volume ? String(raw.volume) : '',
    issue: raw.issue ? String(raw.issue) : '',
    pages: raw.pages ? String(raw.pages) : '',
    url: raw.url ? String(raw.url) : '',
    doi: raw.doi ? String(raw.doi) : '',
    notes: raw.notes ? String(raw.notes) : '',
  };
}

/** Resolve a citation entry, pulling metadata from a research source when sourceId is given. */
function resolveCitationInput(context: AgentToolContext, raw: unknown): Record<string, unknown> {
  const record: Record<string, unknown> =
    typeof raw === 'string' ? { sourceId: raw } : raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
  const sourceId = record.sourceId ? String(record.sourceId) : '';
  if (!sourceId) return record;
  try {
    const session = researchStore.getSession(context.sessionId);
    const source = session.sources.find((entry) => entry.id === sourceId);
    if (source) {
      if (!record.title) record.title = source.title;
      if (!record.url && source.url) record.url = source.url;
      if (!record.author && source.authors) record.author = source.authors;
      if (!record.year && source.year) record.year = source.year;
      if (!record.publisher && source.publisher) record.publisher = source.publisher;
      if (!record.text) {
        const details = [
          source.authors ? `${source.authors.replace(/[.]+$/, '')}.` : '',
          source.year ? `(${source.year}).` : '',
          source.title ? `${source.title.replace(/[.]+$/, '')}.` : '',
          source.container ? `${source.container}.` : '',
          source.url || '',
        ]
          .filter(Boolean)
          .join(' ');
        if (details) record.text = details;
      }
    }
  } catch {
    // Keep the supplied citation when no research session is available.
  }
  return record;
}

/** Normalize doc operations so citation entries can reference session sources by id. */
function resolveDocOperations(context: AgentToolContext, rawOperations: unknown[]): Array<Record<string, unknown>> {
  return rawOperations.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry as Record<string, unknown>;
    const operation = { ...(entry as Record<string, unknown>) };
    if (operation.op === 'add-citation') {
      operation.citation = resolveCitationInput(context, operation.citation);
    } else if (operation.op === 'update-citation' && operation.patch && typeof operation.patch === 'object') {
      operation.patch = resolveCitationInput(context, operation.patch);
    } else if (operation.op === 'citations' && Array.isArray(operation.citations)) {
      operation.citations = operation.citations.map((citation) => resolveCitationInput(context, citation));
    }
    return operation;
  });
}

/** Compact template metadata for tool results (raw OOXML parts are omitted to save tokens). */
function templateSummary(template: import('../../shared/docs').DocTemplate | undefined): Record<string, unknown> | undefined {
  if (!template) return undefined;
  return {
    name: template.name,
    sourcePath: template.sourcePath,
    fontFamily: template.fontFamily,
    headingFontFamily: template.headingFontFamily,
    fontSizePt: template.fontSizePt,
    textColor: template.textColor,
    headingColor: template.headingColor,
    accentColor: template.accentColor,
    pageSize: template.pageSize,
    marginPreset: template.marginPreset,
    margins: template.margins,
    headerText: template.headerText,
    footerText: template.footerText,
    hasPageNumbers: template.hasPageNumbers,
    rawParts: [
      template.stylesXml ? 'styles' : '',
      template.themeXml ? 'theme' : '',
      template.headerXml ? 'header' : '',
      template.footerXml ? 'footer' : '',
    ].filter(Boolean),
  };
}

function linkContextFor(context: AgentToolContext): LinkContext {
  return prepareArtifactLinks({
    chatSessionId: context.chatSessionId,
    researchSessionId: context.sessionId,
  });
}

/**
 * Make sure the run's research workspace belongs to the chat session. If a
 * caller handed us a research session owned by a different chat, switch to the
 * chat's own workspace instead of stealing it.
 */
function ensureChatResearch(context: AgentToolContext): void {
  const chatSessionId = context.chatSessionId;
  if (!chatSessionId) return;
  if (context.sessionId) {
    const existing = researchStore.findSession(context.sessionId);
    if (existing) {
      if (!existing.chatSessionId || existing.chatSessionId === chatSessionId) {
        const linked = linkArtifactToSession('research', existing.id, { chatSessionId });
        if (linked) return;
      }
    }
  }
  const ensured = ensureResearchForChat(chatSessionId);
  if (ensured?.researchSessionId) context.sessionId = ensured.researchSessionId;
}

/** Attach a chat reference so the source survives beyond the tool result. */
function addChatReference(
  context: AgentToolContext,
  reference: { id?: string; title?: string; url?: string }
): void {
  if (!context.chatSessionId) return;
  const url =
    typeof reference.url === 'string' && /^https?:\/\//i.test(reference.url.trim())
      ? reference.url.trim()
      : undefined;
  const title = String(reference.title || url || '').trim();
  if (!title && !url) return;
  chatSessionStore.addReference(context.chatSessionId, {
    id: reference.id || url || title.toLowerCase(),
    title: title || url || 'Untitled source',
    url,
  });
}

/**
 * Link an artifact touched by an agent tool to the current chat when it is
 * unowned (or already belongs to this chat). Artifacts owned by another chat
 * keep their existing ownership.
 */
function attachArtifactToContext(
  context: AgentToolContext,
  kind: 'design' | 'docs',
  artifact: { id: string; chatSessionId?: string }
): void {
  if (!context.chatSessionId) return;
  if (artifact.chatSessionId && artifact.chatSessionId !== context.chatSessionId) {
    chatSessionStore.linkArtifact(artifact.chatSessionId, kind, artifact.id);
    return;
  }
  const links = linkContextFor(context);
  linkArtifactToSession(kind, artifact.id, links);
}

function sourceForUrl(context: AgentToolContext, url: string): ResearchSource {
  const openTab = context.listTabs?.().find((tab) => tab.url && url && tab.url.startsWith(url));
  const source = researchStore.addOrUpdateSource(
    {
      title: openTab?.title || url,
      url,
      type: 'website',
      accessedAt: Date.now(),
    },
    context.sessionId
  );
  addChatReference(context, { id: source.id, title: source.title || openTab?.title || url, url: source.url || url });
  return source;
}

async function runScript(wc: Electron.WebContents, body: string): Promise<unknown> {
  const code = `(() => { try { ${body} } catch (e) { return { __error: String(e) }; } })()`;
  return withTimeout(wc.executeJavaScript(code, true), SCRIPT_TIMEOUT_MS, 'Page script');
}

/**
 * `capturePage()` can fail on Windows with "Current display surface not
 * available" while the compositor is busy, the view is partly occluded or a
 * tab switch has only just reattached the view. A viewport-rect capture uses a
 * different path; the DevTools capture renders the page without relying on the
 * compositor surface at all, so it also works for background tabs.
 */
async function captureViaDebugger(
  wc: Electron.WebContents,
  rect?: Electron.Rectangle
): Promise<Electron.NativeImage> {
  const client = wc.debugger
  const alreadyAttached = client.isAttached()
  try {
    if (!alreadyAttached) client.attach('1.3')
    // CDP clips use document coordinates, while getBoundingClientRect() is
    // viewport-relative. Add the scroll offset so selector shots stay aligned.
    let clip: Record<string, number> | undefined
    if (rect && rect.width > 0 && rect.height > 0) {
      const scroll = (await runScript(wc, `({ x: window.scrollX || 0, y: window.scrollY || 0 })`)) as {
        x?: number;
        y?: number;
      }
      clip = {
        x: Math.max(0, Number(rect.x) + Number(scroll?.x || 0)),
        y: Math.max(0, Number(rect.y) + Number(scroll?.y || 0)),
        width: Math.max(1, Number(rect.width) || 1),
        height: Math.max(1, Number(rect.height) || 1),
        scale: 1,
      }
    }
    const result = (await client.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      ...(clip ? { clip } : {}),
    })) as { data?: string }
    if (!result?.data) throw new Error('DevTools screenshot returned no data')
    const image = nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'))
    if (image.getSize().width <= 0 || image.getSize().height <= 0) {
      throw new Error('DevTools screenshot returned an empty image')
    }
    return image
  } finally {
    if (!alreadyAttached && client.isAttached()) {
      try {
        client.detach()
      } catch {
        /* the tab may have navigated while the debugger was attached */
      }
    }
  }
}

async function capturePageWithFallback(
  wc: Electron.WebContents,
  rect?: Electron.Rectangle
): Promise<Electron.NativeImage> {
  let viewport: { width?: number; height?: number } | null = null
  try {
    viewport = (await runScript(wc, `({ width: window.innerWidth, height: window.innerHeight })`)) as {
      width?: number;
      height?: number;
    }
  } catch {
    // The page may be mid-navigation; the plain capture below can still work.
  }
  const width = Math.max(0, Math.round(Number(viewport?.width) || 0))
  const height = Math.max(0, Math.round(Number(viewport?.height) || 0))
  const attempts: Array<Electron.Rectangle | undefined> = rect ? [rect] : [undefined]
  if (width > 1 && height > 1) attempts.push({ x: 0, y: 0, width, height })
  if (rect) attempts.push(undefined)
  let lastError: unknown
  for (const bounds of attempts) {
    try {
      const image = await withTimeout(
        bounds ? wc.capturePage(bounds) : wc.capturePage(),
        10000,
        'Screenshot'
      )
      if (image.getSize().width > 0 && image.getSize().height > 0) return image
      lastError = new Error(`Screenshot capture returned an empty image`)
    } catch (error) {
      lastError = error
    }
  }
  try {
    return await withTimeout(captureViaDebugger(wc, rect), 10000, 'Screenshot')
  } catch (error) {
    lastError = error
  }
  throw lastError instanceof Error ? lastError : new Error('Screenshot capture failed')
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Human-readable preview shown in the approval UI. */
export function buildToolPreview(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case 'navigate':
      return `Navigate to ${String(args.url ?? '')}`;
    case 'search':
      return `Search ${String(args.engine ?? 'google')} for "${String(args.query ?? '')}"`;
    case 'research':
      return `Research "${String(args.query ?? '')}" across up to ${Number(args.maxSources) || 4} sources`;
    case 'swarm': {
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      return `Run ${tasks.length} sub-agent task${tasks.length === 1 ? '' : 's'} in parallel: ${tasks
        .slice(0, 3)
        .map((task) => (task && typeof task === 'object' ? String((task as Record<string, unknown>).title || 'task') : String(task)))
        .join(', ')}${tasks.length > 3 ? '…' : ''}`;
    }
    case 'open_tabs': {
      const urls = Array.isArray(args.urls) ? args.urls : [];
      return `Open ${urls.length} research tab${urls.length === 1 ? '' : 's'}: ${urls.slice(0, 4).join(', ')}${urls.length > 4 ? '…' : ''}`;
    }
    case 'switch_tab':
      return `Switch agent target to tab ${String(args.tabId ?? args.index ?? '')}`;
    case 'click':
      return args.selector
        ? `Click element ${String(args.selector)}${args.index ? ` [${String(args.index)}]` : ''}`
        : `Click element containing "${String(args.text ?? '')}"`;
    case 'type':
      return `Type into ${String(args.selector ?? 'field')}: "${String(args.text ?? '')}"${
        args.pressEnter ? ' + Enter' : ''
      }`;
    case 'select':
      return `Select option in ${String(args.selector ?? 'dropdown')}${args.value ? ` value="${String(args.value)}"` : args.label ? ` label="${String(args.label)}"` : args.index !== undefined ? ` index=${args.index}` : ''}`;
    case 'check':
      return `Check ${String(args.selector ?? 'checkbox/radio')}`;
    case 'uncheck':
      return `Uncheck ${String(args.selector ?? 'checkbox')}`;
    case 'submit':
      return `Submit form ${String(args.selector ?? '')}`;
    case 'fileUpload':
      return `Upload ${Array.isArray(args.files) ? args.files.length : 0} file(s) to ${String(args.selector ?? 'input')}`;
    case 'retrieve': {
      const tabIds = Array.isArray(args.tabIds) ? args.tabIds : [];
      return `Retrieve context for "${String(args.query ?? '')}"${args.maxChunks ? ` (max ${args.maxChunks} chunks)` : ''}${tabIds.length ? ` from ${tabIds.length} tab(s)` : ''}${args.minScore ? ` (min score ${args.minScore})` : ''}`;
    }
    case 'update_plan': {
      const plan = normalizePlanItems(args.plan ?? args.todos ?? args.items ?? args.steps);
      const active = plan.find((item) => item.status === 'in_progress');
      return `Update plan (${plan.filter((item) => item.status === 'completed').length}/${plan.length} done)${active ? `: ${active.content}` : ''}`;
    }
    case 'read_paper':
      return `Read paper ${String(args.paperId ?? 'active')}`;
    case 'append_paper_section':
      return `Add paper section "${String(args.heading ?? 'Section')}"`;
    case 'export_document':
      return `Export ${String(args.target ?? 'paper')} as ${String(args.format ?? 'docx').toUpperCase()}${
        args.templateDocumentId ? ` using template ${String(args.templateDocumentId)}` : ''
      }`;
    case 'design_create':
      return `Create design "${String(args.title ?? 'Untitled design')}"`;
    case 'design_apply':
      return `Edit design ${String(args.documentId ?? 'active')} (${Array.isArray(args.operations) ? args.operations.length : 0} operations)`;
    case 'design_from_html':
      return `Turn HTML into a design "${String(args.title ?? 'HTML import')}"`;
    case 'design_export':
      return `Export design ${String(args.documentId ?? 'active')} as ${String(args.format ?? 'png').toUpperCase()}`;
    case 'design_draw':
      return `Draw "${String(args.prompt ?? '').slice(0, 120)}" and place it on the design canvas`;
    case 'image_search':
      return `Search free images for "${String(args.query ?? '').slice(0, 120)}"`;
    case 'image_fetch':
      return `Fetch image ${String(args.url ?? '').slice(0, 140)}${
        args.addToCanvas === false ? '' : ' and add it to the design canvas'
      }`;
    case 'image_upscale':
      return `Upscale image ${args.nodeId ? `layer ${String(args.nodeId)}` : String(args.imageUrl ?? 'image').slice(0, 120)} ${Number(args.scale) || 2}×`;
    case 'social_post':
      return `Post to ${String(args.platform ?? 'social media')} as the signed-in user: "${String(args.caption ?? args.title ?? '').slice(0, 140)}"${
        args.designDocumentId || args.imageUrl || args.imageDataUrl ? ' with image' : ''
      }`;
    case 'docs_create':
      return `Create document "${String(args.title ?? 'Untitled document')}"`;
    case 'docs_edit':
      return `Edit document ${String(args.documentId ?? 'active')} (${Array.isArray(args.operations) ? args.operations.length : 0} operations)`;
    case 'docs_apply_template':
      return `Apply Word template ${String(args.filePath ?? '')} to document ${String(args.documentId ?? 'active')}`;
    case 'docs_export':
      return `Export document "${String(args.title ?? args.documentId ?? 'active')}" as ${String(args.format ?? 'docx').toUpperCase()}`;
    default:
      return toolName;
  }
}

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'navigate',
      description:
        'Navigate the current tab to a URL. Accepts a full URL (https://...) or a plain query, which is turned into a web search. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to navigate to, or a search query' },
          engine: {
            type: 'string',
            description: 'Search engine to use when url is a query',
            enum: ['google', 'duckduckgo', 'bing', 'brave', 'startpage', 'wikipedia'],
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search the web in the current tab. Returns the top result links (title, URL, snippet) directly, so no follow-up extract is needed. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
          engine: {
            type: 'string',
            description: 'Search engine to use',
            enum: ['google', 'duckduckgo', 'bing', 'brave', 'startpage', 'wikipedia'],
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'research',
      description:
        'Deep research in one call: searches the web, opens several real source tabs in the background, reads each page, indexes the full text for retrieval, and saves the sources in the workspace. Use this for any question that needs more than one page (comparisons, papers, literature reviews, fact-checking). Prefer it over navigate+extract chains. Requires user permission.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Research question or search query' },
          engine: {
            type: 'string',
            description: 'Search engine to use',
            enum: ['google', 'duckduckgo', 'bing', 'brave', 'startpage', 'wikipedia'],
          },
          maxSources: {
            type: 'number',
            description: 'How many pages to open and read (2–8, defaults to 4). Respects the tab limit in Settings → Agent.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'swarm',
      description:
        'Run several independent subtasks in parallel with focused sub-agents that have their own small context and share research/workspace tools. Each sub-agent returns only a concise result, saving tokens and wall-clock time. Use for broad multi-part requests (e.g. compare 3 products, research separate sections, or draft a document while designing a matching page). Never pass overlapping tasks or call it for a simple lookup. Safe to call; sub-tools keep their own permissions and approvals.',
      parameters: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            description: '2-6 independent subtasks (each self-contained)',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Short label shown in progress UI' },
                prompt: { type: 'string', description: 'Complete, self-contained instruction for this sub-agent' },
              },
              required: ['title', 'prompt'],
            },
          },
          maxConcurrency: { type: 'number', description: 'How many sub-agents run at once (1-4, default 3)' },
          tokenBudget: { type: 'number', description: 'Optional shared token budget before queued subtasks are skipped' },
          maxStepsPerTask: { type: 'number', description: 'Tool steps per sub-agent (1-8, default 4)' },
        },
        required: ['tasks'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_tabs',
      description:
        'Open one or more real browser tabs for research. Use this to read several sources in parallel. Tabs open in the background by default; follow with extract(tabId) to read each one, or switch_tab before clicking/typing. Requires user permission.',
      parameters: {
        type: 'object',
        properties: {
          urls: {
            type: 'array',
            items: { type: 'string' },
            description: 'URLs to open. Full http(s) URLs or search queries.',
          },
          background: {
            type: 'boolean',
            description: 'Keep the current tab visible. Defaults to true for research.',
            default: true,
          },
        },
        required: ['urls'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tabs',
      description: 'List the open tabs in this window with their ids, titles and URLs. Safe.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'switch_tab',
      description:
        'Make an open tab the agent target and bring it into view. Use after open_tabs when you need to click or fill a form on that tab. Safe.',
      parameters: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id from list_tabs/open_tabs' },
          index: { type: 'number', description: 'Tab index when tabId is omitted (0-based)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Click a visible page control or link by CSS selector or its visible/accessible text. Supports links, buttons, menus, tabs and custom clickable elements. Use text when the selector is unknown; if a click fails, inspect/extract the page and try a different selector or exact label. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of element to click' },
          text: { type: 'string', description: 'Alternative: visible text of element to click' },
          index: { type: 'number', description: 'If multiple matches, which index to click (0-based)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type',
      description:
        'Type text into an input, textarea, or contenteditable element. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of input element' },
          text: { type: 'string', description: 'Text to type' },
          clearFirst: { type: 'boolean', description: 'Clear field before typing', default: true },
          pressEnter: { type: 'boolean', description: 'Press Enter after typing', default: false },
        },
        required: ['selector', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select',
      description: 'Select an option from a <select> dropdown by value, label, or index. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the select element' },
          value: { type: 'string', description: 'Option value to select' },
          label: { type: 'string', description: 'Option visible text to select' },
          index: { type: 'number', description: 'Option index to select (0-based)' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check',
      description: 'Check a checkbox or radio button. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the checkbox/radio input' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'uncheck',
      description: 'Uncheck a checkbox. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the checkbox input' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'submit',
      description: 'Submit a form. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the form or submit button' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fileUpload',
      description: 'Set files on an <input type="file"> element. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the file input' },
          files: { type: 'array', items: { type: 'string' }, description: 'Array of file paths to upload' },
        },
        required: ['selector', 'files'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: 'Scroll the page or scroll an element into view. Safe, runs without approval.',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], description: 'Scroll direction' },
          amount: { type: 'number', description: 'Pixels to scroll (for up/down)' },
          selector: { type: 'string', description: 'Scroll to element matching selector' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find',
      description: 'Find text on the page and optionally highlight matches. Returns matching elements. Safe.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to find' },
          highlight: { type: 'boolean', description: 'Highlight all matches', default: true },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'highlight',
      description: 'Highlight elements on the page with a colored overlay. Safe.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of elements to highlight' },
          color: { type: 'string', description: 'Highlight color (hex or rgba)', default: 'rgba(66,133,244,0.3)' },
          label: { type: 'string', description: 'Optional label to show on highlight' },
          duration: { type: 'number', description: 'Duration in ms before auto-remove (0 = permanent)', default: 5000 },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract',
      description:
        'Extract readable content from the current page. Use this to read what is on the page. Safe, runs without approval.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector to extract (optional, defaults to full page)' },
          maxChars: { type: 'number', description: 'Maximum characters to return', default: 6000 },
          tabId: { type: 'string', description: 'Read this tab instead of the current agent target' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve',
      description:
        'Retrieve relevant passages from the cross-tab context store (RAG). Use this to search pages that were previously extracted, including tabs opened during this run. Ranked locally with BM25. Safe, runs without approval.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query for retrieval' },
          maxChunks: { type: 'number', description: 'Maximum chunks to return (default: 8)', default: 8 },
          tabIds: { type: 'array', items: { type: 'string' }, description: 'Restrict to specific tab IDs (default: all accessible tabs)' },
          minScore: { type: 'number', description: 'Minimum normalized relevance score 0-1 (default: 0.0 = no threshold)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screenshot',
      description: 'Capture a PNG screenshot of the viewport or element. Returns a base64 data URL that vision-enabled models can see. Safe.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of element to capture (optional, defaults to viewport)' },
          fullPage: { type: 'boolean', description: 'Capture full page', default: false },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: 'Wait for an element to appear, a navigation to finish, or a fixed time. Safe.',
      parameters: {
        type: 'object',
        properties: {
          condition: { type: 'string', enum: ['element', 'navigation', 'networkIdle', 'timeout'], description: 'What to wait for' },
          selector: { type: 'string', description: 'Selector for element condition' },
          timeout: { type: 'number', description: 'Timeout in ms', default: 10000 },
        },
        required: ['condition'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_session',
      description:
        'Read the current research session: its summary, findings, saved references and papers. Call this before updating the workspace so you do not overwrite the user\'s edits. Safe.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_summary',
      description:
        'Edit the session summary page. Use replace mode to rewrite it, or append to add a section. The user can edit the same page and sees the change immediately. The summary supports Markdown and [[cite:source-id]] tokens.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'New Markdown summary (replace mode)' },
          append: { type: 'string', description: 'Markdown to append instead of replacing' },
          title: { type: 'string', description: 'Optional new session title' },
          topic: { type: 'string', description: 'Optional topic line' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_finding',
      description:
        'Record a research finding on the session summary page. Include the URLs you read so Ariadne creates citation-ready sources automatically.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Finding heading' },
          body: { type: 'string', description: 'Markdown finding, with claims and evidence' },
          sourceUrls: {
            type: 'array',
            items: { type: 'string' },
            description: 'URLs supporting this finding',
          },
          sourceIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Existing reference ids to attach',
          },
        },
        required: ['title', 'body'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_source',
      description:
        'Add a Mendeley-ready reference to the session. Use the page metadata you read. Returns the source id for [[cite:id]] tokens. Safe.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          authors: { type: 'string', description: 'Author list, e.g. "Doe, Jane; Smith, John"' },
          year: { type: 'string' },
          type: {
            type: 'string',
            enum: ['journal', 'book', 'chapter', 'conference', 'website', 'report', 'thesis', 'news', 'other'],
          },
          container: { type: 'string', description: 'Journal, site or book title' },
          publisher: { type: 'string' },
          place: { type: 'string' },
          volume: { type: 'string' },
          issue: { type: 'string' },
          pages: { type: 'string' },
          url: { type: 'string' },
          doi: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_paper',
      description:
        'Create or update an editable paper in the session. Write full academic prose in Markdown, cite with [[cite:source-id]], and keep the analysis in sections. The paper can be exported to DOCX with its bibliography.',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: 'Existing paper id to update; omit to create a new paper' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          abstract: { type: 'string' },
          citationStyle: {
            type: 'string',
            enum: ['apa', 'mla', 'chicago', 'ieee', 'vancouver', 'harvard'],
          },
          sourceIds: { type: 'array', items: { type: 'string' } },
          sections: {
            type: 'array',
            description: 'Ordered paper sections',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                body: { type: 'string', description: 'Markdown body for this section' },
              },
              required: ['heading', 'body'],
            },
          },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_paper_section',
      description:
        'Add a section to an existing paper, or continue an existing section by reusing its heading. Use this to write long papers in focused chunks instead of regenerating every section. Safe workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: 'Paper id from read_session/read_paper; defaults to the active paper' },
          title: { type: 'string', description: 'Paper title, only when creating a new paper' },
          heading: { type: 'string', description: 'Section heading' },
          body: { type: 'string', description: 'Markdown prose for this section' },
          sourceIds: { type: 'array', items: { type: 'string' }, description: 'Reference ids cited in this section' },
          citationStyle: { type: 'string', enum: ['apa', 'mla', 'chicago', 'ieee', 'vancouver', 'harvard'] },
        },
        required: ['heading', 'body'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_paper',
      description:
        'Read one paper with its full section text and attached references. Use this before editing an existing paper so you preserve what the user wrote. Safe.',
      parameters: {
        type: 'object',
        properties: {
          paperId: { type: 'string', description: 'Paper id; defaults to the active paper' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'export_document',
      description:
        'Export a paper or the session summary to a real DOCX, PDF or shareable HTML file in Downloads. Use only when the user asks for a document/file. Safe workspace action.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['paper', 'summary'], description: 'What to export', default: 'paper' },
          paperId: { type: 'string', description: 'Paper id when target=paper; defaults to the active paper' },
          format: { type: 'string', enum: ['docx', 'pdf', 'html'], description: 'File format', default: 'docx' },
          templateDocumentId: { type: 'string', description: 'Use the uploaded Word template applied to this Studio document id' },
          templatePath: { type: 'string', description: 'Path to an uploaded .docx/.dotx template to format the export' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_list',
      description:
        'List the user\'s editable design documents in Ariadne Studio, with ids, dimensions, revision and layer counts. Safe.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_read',
      description:
        'Read a design document, including every layer and its id, type, geometry, text and style. Call this before editing a user design. Safe.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Design id from design_list; defaults to the active design' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_create',
      description:
        'Create a new editable design canvas. Use template for a prompt-driven layout, or omit it for an empty, unbounded canvas. Add frames to group content and define export bounds. Returns the new document id. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          width: { type: 'number', description: 'Legacy default view width in px (default 1440); does not constrain canvas content' },
          height: { type: 'number', description: 'Legacy default view height in px (default 900); does not constrain canvas content' },
          template: { type: 'string', description: 'Optional natural-language layout brief, e.g. "SaaS analytics dashboard"' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_apply',
      description:
        'Apply a batch of edits to a design canvas. Coordinates are unrestricted canvas-space px; frame children keep their parent relationship and are clipped by their frame. Node types: frame, rect, ellipse, text, image, line, group. Common node fields: type, name, x, y, width, height, fill, stroke, strokeWidth, radius, opacity, rotation, parentId; text nodes also text, fontSize, fontWeight, fontFamily, color, textAlign, lineHeight, letterSpacing; images also src, objectFit. Operations: {"op":"add","node":{...}}, {"op":"update","id":"...","patch":{...}}, {"op":"delete","id":"..."}, {"op":"duplicate","id":"..."}, {"op":"reorder","id":"...","index":0}, {"op":"replace-nodes","nodes":[...]}, {"op":"clear"}, {"op":"title","title":"..."}, {"op":"background","background":"#0b0d12"}, {"op":"size","width":1440,"height":900}. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Design id; defaults to the active design' },
          operations: {
            type: 'array',
            description: 'Ordered design operations (max 80)',
            items: { type: 'object' },
          },
        },
        required: ['operations'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_from_html',
      description:
        'Convert a complete HTML page or fragment into real editable design layers (frames, text, shapes, images). Use for "turn this page into a design". Replaces the target design when documentId is supplied; otherwise creates a new design. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          html: { type: 'string', description: 'Self-contained HTML with inline CSS' },
          title: { type: 'string' },
          documentId: { type: 'string', description: 'Existing design to replace' },
          width: { type: 'number', description: 'Imported layout width (default 1440)' },
          height: { type: 'number', description: 'Imported layout height (auto when omitted)' },
        },
        required: ['html'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_export',
      description:
        'Export a design canvas to a real PNG, JPG, PDF or editable PPTX file in Downloads. Only use when the user asks for an exported file. Requires approval.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Design id; defaults to the active design' },
          format: { type: 'string', enum: ['png', 'jpg', 'pdf', 'pptx'], description: 'Export format (default png)' },
          scale: { type: 'number', description: 'Raster scale for PNG/JPG (1–4, default 2)' },
          selectedFrameIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional frame IDs; export is cropped to the union of those frame bounds and includes nested content',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'design_draw',
      description:
        'Draw/generate a new illustration from a text prompt and place it as an editable image layer on the active design canvas (creates a design when none exists). Use when the user asks to draw, paint or generate a picture, e.g. "draw a girl like Columbina on this canvas". Optionally accepts referenceImages (URLs or data URLs) to guide style/subject. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Detailed description of the image to draw' },
          style: { type: 'string', description: 'Optional style direction, e.g. anime, watercolor, flat vector' },
          width: { type: 'number', description: 'Image width in px (256–2048, default 1024)' },
          height: { type: 'number', description: 'Image height in px (256–2048, default 1024)' },
          documentId: { type: 'string', description: 'Design id; defaults to the active design or creates one' },
          name: { type: 'string', description: 'Layer name' },
          x: { type: 'number', description: 'Optional x position in canvas coordinates' },
          y: { type: 'number', description: 'Optional y position in canvas coordinates' },
          referenceImages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional reference image URLs or data URLs (max 3)',
          },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_search',
      description:
        'Search free, openly licensed images (Openverse and Wikimedia Commons). Returns image URLs, thumbnails, dimensions, creators and licenses. Use image_fetch to embed a chosen result in a design. Safe.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What the image should show' },
          count: { type: 'number', description: 'Maximum results (1–24, default 12)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_fetch',
      description:
        'Download and validate a remote image URL (http/https), then add it as an image layer on the active design canvas by default. Use for pictures found via image_search or direct image URLs. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Image URL to fetch' },
          name: { type: 'string', description: 'Optional layer/file name' },
          documentId: { type: 'string', description: 'Design id; defaults to the active design or creates one' },
          addToCanvas: { type: 'boolean', description: 'Add as an image layer on the canvas (default true)' },
          x: { type: 'number', description: 'Optional x position in canvas coordinates' },
          y: { type: 'number', description: 'Optional y position in canvas coordinates' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_upscale',
      description:
        'Upscale/enhance an image with Lanczos resampling and sharpening (1–4×). Pass nodeId to replace an existing image layer in place (optionally enlargeLayer to scale its box), or imageUrl/dataUrl to process a new image and place it on the canvas. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Existing image layer id to upscale in place' },
          documentId: { type: 'string', description: 'Design id; defaults to the active design' },
          imageUrl: { type: 'string', description: 'Remote image URL to upscale when no nodeId is given' },
          dataUrl: { type: 'string', description: 'Image data URL to upscale when no nodeId is given' },
          scale: { type: 'number', description: 'Upscale factor 1–4 (default 2)' },
          sharpen: { type: 'boolean', description: 'Apply detail sharpening (default true)' },
          denoise: { type: 'boolean', description: 'Apply light median denoise before upscaling' },
          enlargeLayer: { type: 'boolean', description: 'Also enlarge the existing layer box to match the new pixels' },
          addToCanvas: { type: 'boolean', description: 'For imageUrl/dataUrl input, place the result on the canvas (default true)' },
          includeDataUrl: { type: 'boolean', description: 'Include the full data URL in the tool result (large; default false)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'social_post',
      description:
        'Publish a post (text and optionally a design/exported image) to social media using the browser session where the user is already signed in. Supports X/Twitter, LinkedIn, Facebook, Reddit, Mastodon (pass instanceUrl), Bluesky and Threads. Requires explicit user approval and the user must already be logged in to that site in Ariadne; never ask for or type passwords. Use only after the user confirms the platform and caption.',
      parameters: {
        type: 'object',
        properties: {
          platform: {
            type: 'string',
            enum: ['auto', 'x', 'twitter', 'linkedin', 'facebook', 'reddit', 'mastodon', 'bluesky', 'threads', 'instagram'],
            description: 'Target social network (auto detects from the open tab)',
          },
          caption: { type: 'string', description: 'Post text / body' },
          title: { type: 'string', description: 'Title for platforms that require one, e.g. Reddit' },
          designDocumentId: { type: 'string', description: 'Design document to export as a PNG and attach' },
          imageUrl: { type: 'string', description: 'Remote image URL to attach' },
          imageDataUrl: { type: 'string', description: 'Image data URL to attach' },
          instanceUrl: { type: 'string', description: 'Mastodon instance URL, e.g. https://mastodon.social' },
        },
        required: ['caption'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_list',
      description: 'List editable Word documents in Ariadne Documents with ids, word counts and revision. Safe.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_read',
      description:
        'Read a document with its full block structure and outline. Blocks: title, subtitle, heading1-3, paragraph, bullet, number, quote, code, caption, table, image, page-break, divider. Call before editing so you preserve the user\'s writing. Safe.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Document id; defaults to the active document' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_create',
      description:
        'Create a real editable Word document from Markdown. Use headings, lists, tables and finished prose. Optional citations become a numbered References list and markers can be inserted as <sup>[1]</sup>. Pass templateDocumentId to write in the same Word template as an existing Studio document. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          markdown: { type: 'string', description: 'Full document body in Markdown' },
          citations: {
            type: 'array',
            description: 'Reference list entries; each may reference a research sourceId or provide title/author/year/url/text',
            items: { type: 'object' },
          },
          templateDocumentId: { type: 'string', description: 'Reuse the Word template from this existing Studio document' },
        },
        required: ['title', 'markdown'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_edit',
      description:
        'Edit an existing Word document as ordered block operations. Operations: {"op":"insert","index":2,"block":{"type":"paragraph","html":"..."}}, {"op":"update","id":"...","patch":{"html":"..."}}, {"op":"delete","id":"..."}, {"op":"move","id":"...","index":1}, {"op":"replace-blocks","blocks":[...]}, {"op":"title","title":"..."}, {"op":"page","page":{"size":"a4","margins":"normal"}}, {"op":"add-citation","citation":{"title":"...","url":"...","sourceId":"..."}}, {"op":"update-citation","id":"...","patch":{...}}, {"op":"delete-citation","id":"..."} (also renumbers/removes matching <sup>[n]</sup> markers), {"op":"citations","citations":[...]}, {"op":"template","template":null} (remove template). HTML supports strong, em, u, s, code, sup, sub, a and br. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Document id; defaults to the active document' },
          operations: { type: 'array', items: { type: 'object' }, description: 'Ordered edit operations (max 80)' },
        },
        required: ['operations'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_apply_template',
      description:
        'Import an uploaded Word template (.docx or .dotx) and apply its styles, theme, header/footer, page size and margins to a Studio document. Use when the user wants a document in an uploaded format/template. Workspace edit.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Absolute path to the .docx or .dotx template file' },
          documentId: { type: 'string', description: 'Document to format; defaults to the active document (creates one if none exists)' },
        },
        required: ['filePath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'docs_export',
      description:
        'Write the current editable document to a real .docx or .pptx slide deck file in Downloads. Only use when the user asks for a file. Requires approval.',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: 'Document id; defaults to the active document' },
          title: { type: 'string', description: 'Optional file title' },
          format: { type: 'string', enum: ['docx', 'pptx'], description: 'File format (default docx)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_personality',
      description:
        'Read the local personality vault (Obsidian Markdown notes) for form answers and user preferences. Safe. Never use it for passwords, logins or government identifiers.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_plan',
      description:
        'Create or update the task plan as a short ordered checklist. Use before starting any task that needs two or more tool calls, keep exactly one item in_progress, and mark items completed as you finish them. Safe and local; does not count as taking an action.',
      parameters: {
        type: 'object',
        properties: {
          plan: {
            type: 'array',
            description: 'Ordered plan items (1-12 concise concrete steps)',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'Short imperative step description' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['content', 'status'],
            },
          },
        },
        required: ['plan'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_user_action',
      description:
        'Hand control back to the user. Use when a login, CAPTCHA, payment or other verification blocks the task. Do not try to solve logins or human checks yourself. Safe.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'What the user needs to do, e.g. "Sign in to LinkedIn in the open tab, then tell me to continue."' },
          url: { type: 'string', description: 'Optional page the user should use' },
        },
        required: ['reason'],
      },
    },
  },
];

const SEARCH_URLS: Record<string, string> = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
  startpage: 'https://www.startpage.com/sp/search?query=',
  wikipedia: 'https://en.wikipedia.org/w/index.php?search=',
};

function resolveTargetUrl(raw: string, engine = 'google'): string {
  if (/^https?:\/\//i.test(raw)) return raw;
  const prefix = SEARCH_URLS[engine] || SEARCH_URLS.google;
  return prefix + encodeURIComponent(raw);
}

async function navigateTo(
  wc: Electron.WebContents,
  url: string,
  timeoutMs: number = NAV_TIMEOUT_MS
): Promise<ToolResult> {
  try {
    await withTimeout(wc.loadURL(url), timeoutMs, 'Navigation');
  } catch (error) {
    const message = describeError(error);
    if (/timed out/i.test(message)) {
      try {
        wc.stop();
      } catch {
        // The tab may already be gone.
      }
      return { success: false, error: `Navigation failed: ${message}` };
    }
    const ignored = /ERR_ABORTED|ERR_FAILED \(-3\)/.test(message);
    if (!ignored || !wc.getURL()) {
      return { success: false, error: `Navigation failed: ${message}` };
    }
  }
  await sleep(600);
  return {
    success: true,
    result: {
      url: wc.getURL(),
      title: wc.getTitle(),
      status: 'loaded',
    },
  };
}

interface ScrapedSearchResult {
  title: string;
  url: string;
  snippet?: string;
  score?: number;
}

interface SearchAttempt {
  engine: string;
  url: string;
}

/**
 * Candidate search URLs in fallback order. A blocked/timed-out primary engine
 * (consent wall, captcha, regional block) should not leave the agent with zero
 * results, so try a small chain of engines that answer plain HTTP/Electron
 * loads before giving up.
 */
function buildSearchAttempts(query: string, engine: string): SearchAttempt[] {
  const requested = String(engine || 'google').toLowerCase();
  const primaryEngine = requested in SEARCH_URLS ? requested : 'google';
  const encoded = encodeURIComponent(query);
  const attempts: SearchAttempt[] = [
    { engine: primaryEngine, url: resolveTargetUrl(query, primaryEngine) },
  ];
  const add = (entry: SearchAttempt) => {
    if (!attempts.some((existing) => existing.url === entry.url)) attempts.push(entry);
  };
  const ddgHtml: SearchAttempt = {
    engine: 'duckduckgo-html',
    url: `https://html.duckduckgo.com/html/?q=${encoded}`,
  };
  const bing: SearchAttempt = {
    engine: 'bing',
    url: `https://www.bing.com/search?q=${encoded}`,
  };
  const ddgLite: SearchAttempt = {
    engine: 'duckduckgo-lite',
    url: `https://lite.duckduckgo.com/lite/?q=${encoded}`,
  };
  if (primaryEngine === 'duckduckgo' || primaryEngine === 'duckduckgo-html') {
    add(bing);
    add(ddgHtml);
    add(ddgLite);
  } else {
    add(ddgHtml);
    add(bing);
    add(ddgLite);
  }
  return attempts;
}

/** Pull result links and nearby snippets out of a search results page. */
async function scrapeSearchResults(
  wc: Electron.WebContents,
  query = ''
): Promise<{ results: ScrapedSearchResult[]; bodyText: string; url: string }> {
  const output = await runScript(
    wc,
    `
    const raw = [];
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const href = (a.getAttribute('href') || a.href || '').trim();
      if (!href || href.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(href)) continue;
      const cls = String(a.className || '');
      if (/result__snippet|(?:^|[\\s_-])snippet(?:$|[\\s_-])|b_caption/i.test(cls)) continue;
      const title = (a.innerText || a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
      if (title.length < 2) continue;
      let snippet = '';
      let node = a;
      for (let i = 0; i < 5 && node; i++) {
        node = node.parentElement;
        if (!node) break;
        const t = (node.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t.length > title.length + 30 && t.length < 1500) { snippet = t.slice(0, 420); break; }
      }
      raw.push({ title: title.slice(0, 240), url: href, snippet: snippet || undefined });
      if (raw.length >= 160) break;
    }
    const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 2500);
    return { url: location.href, title: document.title, results: raw, bodyText };
    `
  );
  const data = output as {
    url?: string;
    results?: Array<{ title?: string; url?: string; snippet?: string }>;
    bodyText?: string;
    __error?: string;
  };
  const pageUrl = data?.url || wc.getURL();
  const raw = Array.isArray(data?.results) ? data.results : [];
  const excludeWiki = /\b(exclude|excluding|without|no)\b.{0,50}\b(wikipedia|wiki|fan\s*wiki)\b/i.test(query);
  const bodyText = typeof data?.bodyText === 'string' ? data.bodyText : '';
  // Detect challenge/CAPTCHA pages so the fallback chain kicks in.
  if (isChallengePage(bodyText)) {
    return { results: [], bodyText, url: pageUrl };
  }
  return {
    // Unwrap engine redirects (DuckDuckGo uddg, Bing ck/a, Google /url, Yahoo RU)
    // and rank matches instead of dropping everything that lacks a literal term.
    results: rankSearchResults(raw, query, { pageUrl, excludeWiki, limit: 12 }),
    bodyText,
    url: pageUrl,
  };
}

interface SearchAttemptOutcome {
  results: ScrapedSearchResult[];
  bodyText: string;
  url: string;
  engine: string;
  tried: string[];
  loaded: boolean;
  error?: string;
}

async function runSearchAttempts(
  wc: Electron.WebContents,
  query: string,
  engine: string,
  options: { skipPrimary?: boolean } = {}
): Promise<SearchAttemptOutcome> {
  const attempts = buildSearchAttempts(query, engine);
  const outcome: SearchAttemptOutcome = {
    results: [],
    bodyText: '',
    url: wc.getURL(),
    engine: attempts[0]?.engine || 'google',
    tried: [],
    loaded: false,
  };
  let lastError: string | undefined;

  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    if (index === 0 && options.skipPrimary) continue;
    outcome.tried.push(attempt.engine);
    const navigated = await navigateTo(wc, attempt.url, SEARCH_NAV_TIMEOUT_MS);
    if (!navigated.success) {
      lastError = navigated.error || `Could not load ${attempt.engine}`;
      continue;
    }
    const scraped = await scrapeSearchResults(wc, query);
    // Treat challenge pages (CAPTCHA, block pages) as failed loads so fallback triggers.
    if (isChallengePage(scraped.bodyText)) {
      lastError = `${attempt.engine} returned a challenge page`;
      continue;
    }
    outcome.loaded = true;
    if (scraped.results.length > 0) {
      outcome.results = scraped.results;
      outcome.bodyText = scraped.bodyText;
      outcome.url = scraped.url;
      outcome.engine = attempt.engine;
      return outcome;
    }
    // Keep the latest loaded page so callers can inspect its text.
    outcome.bodyText = scraped.bodyText;
    outcome.url = scraped.url;
    outcome.engine = attempt.engine;
  }

  if (!outcome.loaded && lastError) outcome.error = lastError;
  return outcome;
}

/**
 * Search, then read the results page. Returns result links directly so the
 * model does not have to chain extract calls (or repeat the search) to see
 * what was found. If the chosen engine yields nothing (consent wall, captcha,
 * layout change, blocked network), fall back through other engines.
 */
async function performSearch(wc: Electron.WebContents, query: string, engine: string): Promise<ToolResult> {
  const outcome = await runSearchAttempts(wc, query, engine);
  if (!outcome.loaded) {
    return { success: false, error: outcome.error || 'Search failed: could not load any search engine.' };
  }

  return {
    success: true,
    result: {
      query,
      engine: outcome.engine,
      url: outcome.url,
      resultCount: outcome.results.length,
      results: outcome.results,
      pageText: outcome.results.length === 0 ? outcome.bodyText : undefined,
      note:
        outcome.results.length === 0
          ? 'No result links could be read from the search page. Use the pageText if present, or navigate directly to a known URL.'
          : undefined,
    },
  };
}

async function extractPage(
  context: AgentToolContext,
  selector?: string,
  maxChars = 6000,
  tabId?: string
): Promise<ToolResult> {
  const targetTabId = tabId || currentTabId(context);
  if (selector) {
    const wc = getContents(context, targetTabId);
    if (!wc) return { success: false, error: `Tab ${targetTabId} is not available` };
    const output = await runScript(
      wc,
      `
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { __error: 'Selector not found' };
      return {
        text: (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, ${maxChars}),
        htmlLength: (el.innerHTML || '').length,
      };
      `
    );
    const data = output as { __error?: string; text?: string; htmlLength?: number };
    if (data && data.__error) return { success: false, error: data.__error };
    return { success: true, result: { selector, text: data?.text ?? '', url: wc.getURL() } };
  }

  const page = await pageExtractor.extractPage(targetTabId);
  if (!page) {
    // Fallback: extract directly from webContents if tab not registered
    const wc = getContents(context, targetTabId);
    if (!wc) return { success: false, error: `Tab ${targetTabId} is not available` };
    try {
      const output = await runScript(
        wc,
        `
        const title = document.title || '';
        const text = (document.body?.innerText || document.body?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, ${maxChars});
        const headings = Array.from(document.querySelectorAll('h1,h2,h3')).map((h) => ({ level: parseInt(h.tagName[1]), text: h.textContent.trim().slice(0, 200) })).slice(0, 25);
        const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 25).map((a) => ({ url: a.href, text: a.textContent.trim().slice(0, 100) }));
        return { url: window.location.href, title, text, headings, links };
        `
      );
      const data = output as { __error?: string; url?: string; title?: string; text?: string; headings?: unknown; links?: unknown };
      if (data && data.__error) return { success: false, error: data.__error };
      const interactive = await runScript(
        wc,
        `
        const describe = (el) => {
          const id = el.id ? '#' + el.id : '';
          const name = el.getAttribute('name');
          const type = el.getAttribute('type');
          const tag = el.tagName.toLowerCase();
          let selector = tag + id;
          if (!id && name) selector = tag + '[name="' + name + '"]';
          return { selector, tag, type: type || undefined, name: name || undefined, placeholder: el.getAttribute('placeholder') || undefined, text: (el.innerText || el.value || '').trim().slice(0, 80) || undefined };
        };
        const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea, select')).slice(0, 15);
        const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], a[href]')).slice(0, 25);
        return { inputs: inputs.map(describe), clickable: buttons.map(describe) };
        `
      );
      return {
        success: true,
        result: {
          url: data?.url ?? wc.getURL(),
          title: data?.title ?? wc.getTitle(),
          text: data?.text ?? '',
          truncated: false,
          headings: Array.isArray(data?.headings) ? data.headings : [],
          links: Array.isArray(data?.links) ? data.links : [],
          interactive: interactive || [],
        },
      };
    } catch (error) {
      return { success: false, error: `Direct extraction failed: ${String(error)}` };
    }
  }
  const text = (page.readableText || '').slice(0, maxChars);
  const headings = Array.isArray(page.headings) ? page.headings.slice(0, 25) : [];
  const links = Array.isArray(page.links) ? page.links.slice(0, 25) : [];

  // Give the model concrete selectors for interactive elements so it can act
  // on the page instead of guessing CSS.
  let interactive: unknown = [];
  let loginWall = false;
  const wc = getContents(context, targetTabId);
  if (wc) {
    try {
      const data = (await runScript(
        wc,
        `
        const describe = (el, i) => {
          const id = el.id ? '#' + el.id : '';
          const name = el.getAttribute('name');
          const type = el.getAttribute('type');
          const tag = el.tagName.toLowerCase();
          const form = el.closest('form');
          let selector = tag + id;
          if (!id && name) selector = tag + '[name="' + name + '"]';
          if (!id && !name) selector = tag + ':nth-of-type(' + (i + 1) + ')';
          return {
            selector,
            tag,
            type: type || undefined,
            name: name || undefined,
            placeholder: el.getAttribute('placeholder') || undefined,
            autocomplete: el.getAttribute('autocomplete') || undefined,
            text: (el.innerText || el.value || '').trim().slice(0, 80) || undefined,
            inPasswordForm: Boolean(form && form.querySelector('input[type="password"]'))
          };
        };
        const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea, select')).slice(0, 20);
        const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], a[href]')).slice(0, 30);
        return {
          inputs: inputs.map(describe),
          clickable: buttons.map(describe),
          hasPassword: Boolean(document.querySelector('input[type="password"]'))
        };
        `
      )) as { inputs?: unknown; clickable?: unknown; hasPassword?: boolean };
      interactive = { inputs: data.inputs || [], clickable: data.clickable || [] };
      loginWall = data.hasPassword === true;
    } catch {
      interactive = [];
    }
  }

  return {
    success: true,
    result: {
      tabId: targetTabId,
      url: page.url,
      title: page.title,
      text,
      truncated: (page.readableText || '').length > maxChars,
      headings,
      links,
      interactive,
      loginWall,
      note: loginWall
        ? 'A password field is present. Logins are user-only: do not type credentials or submit the login form. Ask the user to sign in with request_user_action.'
        : undefined,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Design image helpers (design_draw / image_fetch / image_upscale)            */
/* -------------------------------------------------------------------------- */

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function addDesignImageLayer(
  documentId: string | undefined,
  input: {
    src: string;
    width: number;
    height: number;
    name: string;
    x?: unknown;
    y?: unknown;
  },
  context?: AgentToolContext
): { documentId: string; nodeId: string; document: DesignDocument; width: number; height: number } {
  let document = documentId ? designStore.getDocument(documentId) : designStore.getDocument();
  if (documentId && !document) throw new Error(`Design ${documentId} not found`);
  let createdDocument = false;
  if (!document) {
    const canvasWidth = clampNumber(Math.round(input.width * 0.9), 768, 2048);
    const canvasHeight = clampNumber(Math.round(input.height * 0.9), 768, 2048);
    const links = context ? linkContextFor(context) : {};
    document = designStore.createDocument({
      title: input.name.slice(0, 60) || 'Untitled design',
      width: canvasWidth,
      height: canvasHeight,
      source: 'ai',
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    });
    createdDocument = true;
  } else if (context) {
    attachArtifactToContext(context, 'design', document);
  }
  if (createdDocument && context) {
    const links = linkContextFor(context);
    syncArtifactChatLink('design', document.id, undefined, links);
  }
  const page = activeDesignPage(document);
  const existingImages = page.nodes.filter((node) => node.type === 'image').length;
  const maxWidth = Math.max(120, document.width * 0.72);
  const maxHeight = Math.max(120, document.height * 0.72);
  const fit = Math.min(1, maxWidth / Math.max(1, input.width), maxHeight / Math.max(1, input.height));
  const width = Math.max(80, Math.round(input.width * fit));
  const height = Math.max(80, Math.round(input.height * fit));
  const cascade = (existingImages % 4) * 24;
  const rawX =
    input.x !== undefined && input.x !== null && Number.isFinite(Number(input.x))
      ? Number(input.x)
      : (document.width - width) / 2 + cascade;
  const rawY =
    input.y !== undefined && input.y !== null && Number.isFinite(Number(input.y))
      ? Number(input.y)
      : (document.height - height) / 2 + cascade;
  const x = Math.round(clampNumber(rawX, 0, Math.max(0, document.width - width)));
  const y = Math.round(clampNumber(rawY, 0, Math.max(0, document.height - height)));
  const before = new Set(page.nodes.map((node) => node.id));
  const updated = designStore.applyOperations(document.id, [
    {
      op: 'add',
      node: {
        type: 'image',
        name: input.name.slice(0, 80) || 'Image',
        x,
        y,
        width,
        height,
        src: input.src,
        fill: '#14171f',
        objectFit: 'cover',
      },
    } as any,
  ]);
  if (!updated) throw new Error(`Design ${document.id} not found`);
  const created = activeDesignPage(updated).nodes.find((node) => !before.has(node.id));
  return {
    documentId: updated.id,
    nodeId: created?.id || '',
    document: updated,
    width,
    height,
  };
}

/* -------------------------------------------------------------------------- */
/* Social posting via the user's signed-in browser session                    */
/* -------------------------------------------------------------------------- */

interface SocialPlatformConfig {
  platform: string;
  label: string;
  composeUrl: string;
  editorSelectors: string[];
  postButtonSelectors: string[];
  postButtonText: string;
  fileInputSelectors: string[];
  openerText?: string;
  mediaButtonText?: string;
  titleSelectors?: string[];
  requiresTitle?: boolean;
}

function detectSocialPlatform(args: Record<string, unknown>, context: AgentToolContext): string {
  const raw = String(args.platform ?? 'auto').trim().toLowerCase();
  if (raw && raw !== 'auto') return raw === 'twitter' ? 'x' : raw;
  const tabs = context.listTabs?.() || [];
  const active = tabs.find((tab) => tab.id === currentTabId(context));
  const urls = [active?.url, ...tabs.map((tab) => tab.url)].filter((url): url is string => Boolean(url));
  for (const url of urls) {
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      continue;
    }
    if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) return 'x';
    if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return 'linkedin';
    if (host === 'facebook.com' || host.endsWith('.facebook.com')) return 'facebook';
    if (host === 'reddit.com' || host.endsWith('.reddit.com')) return 'reddit';
    if (host === 'bsky.app') return 'bluesky';
    if (host === 'threads.net' || host === 'threads.com') return 'threads';
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram';
  }
  if (args.instanceUrl) return 'mastodon';
  return '';
}

function socialPlatformConfig(platform: string, args: Record<string, unknown>): SocialPlatformConfig {
  const fileSelectors = ['input[type="file"][accept*="image"]', 'input[type="file"]'];
  switch (platform) {
    case 'x':
      return {
        platform: 'x',
        label: 'X',
        composeUrl: 'https://x.com/compose/post',
        editorSelectors: [
          '[data-testid="tweetTextarea_0"]',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"]',
          'textarea',
        ],
        postButtonSelectors: ['[data-testid="tweetButton"]', '[data-testid="tweetButtonInline"]'],
        postButtonText: '^(post|tweet)$',
        fileInputSelectors: ['input[data-testid="fileInput"]', ...fileSelectors],
      };
    case 'linkedin':
      return {
        platform: 'linkedin',
        label: 'LinkedIn',
        composeUrl: 'https://www.linkedin.com/feed/',
        openerText: 'start a post|create a post',
        mediaButtonText: 'add a photo|add media|add a video|media',
        editorSelectors: [
          'div.ql-editor[contenteditable="true"]',
          'div[role="dialog"] div[contenteditable="true"]',
          'div[contenteditable="true"]',
        ],
        postButtonSelectors: ['button.share-actions__primary-action'],
        postButtonText: '^post$',
        fileInputSelectors: [...fileSelectors, 'input[type="file"][accept*="video"]'],
      };
    case 'facebook':
      return {
        platform: 'facebook',
        label: 'Facebook',
        composeUrl: 'https://www.facebook.com/',
        openerText: "what'?s on your mind|create post|write something",
        mediaButtonText: 'photo/video|photo or video|add photos',
        editorSelectors: [
          'div[role="dialog"] div[contenteditable="true"][role="textbox"]',
          'div[role="dialog"] div[contenteditable="true"]',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"]',
        ],
        postButtonSelectors: ['div[role="dialog"] [aria-label="Post"]', 'div[role="dialog"] button[type="submit"]'],
        postButtonText: '^post$',
        fileInputSelectors: [...fileSelectors, 'input[type="file"][accept*="video"]'],
      };
    case 'reddit':
      return {
        platform: 'reddit',
        label: 'Reddit',
        composeUrl: 'https://www.reddit.com/submit',
        requiresTitle: true,
        titleSelectors: [
          'textarea[name="title"]',
          'input[name="title"]',
          '#post-title',
          'textarea[placeholder*="Title" i]',
          'input[placeholder*="Title" i]',
        ],
        mediaButtonText: 'images?\\s*&\\s*video|upload|image',
        editorSelectors: [
          'div[contenteditable="true"]',
          'textarea[name="body"]',
          'textarea[placeholder*="Body" i]',
          'textarea[placeholder*="Text" i]',
          'textarea',
        ],
        postButtonSelectors: ['button[type="submit"]'],
        postButtonText: '^(post|submit)$',
        fileInputSelectors: fileSelectors,
      };
    case 'mastodon': {
      let instance = String(args.instanceUrl ?? '').trim().replace(/\/+$/, '');
      if (!instance) throw new Error('Pass instanceUrl for Mastodon, e.g. https://mastodon.social');
      if (!/^https?:\/\//i.test(instance)) instance = `https://${instance}`;
      return {
        platform: 'mastodon',
        label: 'Mastodon',
        composeUrl: `${instance}/web/statuses/new`,
        editorSelectors: [
          'textarea#status',
          'textarea[placeholder*="message" i]',
          'div[contenteditable="true"]',
          'textarea',
        ],
        postButtonSelectors: ['button[type="submit"]'],
        postButtonText: '^(post|publish|toot|send)$',
        fileInputSelectors: fileSelectors,
      };
    }
    case 'bluesky':
      return {
        platform: 'bluesky',
        label: 'Bluesky',
        composeUrl: 'https://bsky.app/',
        openerText: 'new post|compose',
        mediaButtonText: 'add image|add media',
        editorSelectors: [
          '[data-testid="composerTextInput"]',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"]',
          'textarea',
        ],
        postButtonSelectors: ['[data-testid="composerPublishBtn"]'],
        postButtonText: 'publish post|^post$',
        fileInputSelectors: fileSelectors,
      };
    case 'threads':
      return {
        platform: 'threads',
        label: 'Threads',
        composeUrl: 'https://www.threads.net/',
        openerText: 'new thread|create|compose',
        mediaButtonText: 'attach media|add media|image',
        editorSelectors: [
          'div[role="dialog"] div[contenteditable="true"]',
          'div[contenteditable="true"]',
          'textarea',
        ],
        postButtonSelectors: [],
        postButtonText: '^post$',
        fileInputSelectors: fileSelectors,
      };
    default:
      throw new Error(
        `Unsupported social platform "${platform}". Use x, linkedin, facebook, reddit, mastodon, bluesky or threads.`
      );
  }
}

async function clickSocialButtonByText(
  wc: Electron.WebContents,
  pattern: string
): Promise<{ ok: boolean; label?: string }> {
  const result = await runScript(
    wc,
    `const rx = new RegExp(${JSON.stringify(pattern)}, 'i');
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], a'));
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const label = ((el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '') + '').replace(/\\s+/g, ' ').trim();
      if (!label || label.length > 90) continue;
      if (rx.test(label)) {
        el.click();
        return { ok: true, label: label.slice(0, 80) };
      }
    }
    return { ok: false };`
  );
  return (result as { ok: boolean; label?: string }) || { ok: false };
}

async function fillSocialField(
  wc: Electron.WebContents,
  selectors: string[],
  text: string
): Promise<{ ok: boolean; kind?: string; selector?: string }> {
  const focused = await runScript(
    wc,
    `const selectors = ${JSON.stringify(selectors)};
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (rect.width === 0 && rect.height === 0 && !el.isContentEditable) continue;
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        el.scrollIntoView({ block: 'center' });
        el.focus();
        if (el.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = window.getSelection();
          if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
          }
          return { ok: true, kind: 'contenteditable', selector };
        }
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, '');
          else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return { ok: true, kind: 'input', selector };
        }
      }
    }
    return { ok: false };`
  );
  const info = (focused as { ok: boolean; kind?: string; selector?: string }) || { ok: false };
  if (!info.ok || !info.selector) return info;
  await sleep(120);
  if (info.kind === 'contenteditable') {
    let inserted = false;
    try {
      (wc as unknown as { insertText?: (value: string) => void }).insertText?.(text);
      inserted = true;
    } catch {
      inserted = false;
    }
    await sleep(180);
    const hasText = await runScript(
      wc,
      `const el = document.querySelector(${JSON.stringify(info.selector)});
      return Boolean(el && ((el.innerText || el.textContent || '') + '').trim().length > 0);`
    );
    if (!inserted || hasText !== true) {
      await runScript(
        wc,
        `const el = document.querySelector(${JSON.stringify(info.selector)});
        if (!el) return false;
        el.focus();
        try {
          const ok = document.execCommand('insertText', false, ${JSON.stringify(text)});
          if (ok && ((el.innerText || el.textContent || '') + '').trim().length > 0) return true;
        } catch {}
        el.textContent = ${JSON.stringify(text)};
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(text)} }));
        return true;`
      );
    }
    await sleep(180);
    return info;
  }
  await runScript(
    wc,
    `const el = document.querySelector(${JSON.stringify(info.selector)});
    if (!el) return false;
    const value = ${JSON.stringify(text)};
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
    return true;`
  );
  await sleep(150);
  return info;
}

async function setSocialFileInput(
  wc: Electron.WebContents,
  selectors: string[],
  filePath: string
): Promise<boolean> {
  const alreadyAttached = wc.debugger.isAttached();
  try {
    if (!alreadyAttached) wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('DOM.enable');
    const documentNode = (await wc.debugger.sendCommand('DOM.getDocument', {
      depth: 1,
      pierce: true,
    })) as { root?: { nodeId?: number } };
    const rootId = documentNode?.root?.nodeId;
    if (!rootId) return false;
    for (const selector of selectors) {
      const found = (await wc.debugger
        .sendCommand('DOM.querySelector', { nodeId: rootId, selector })
        .catch(() => null)) as { nodeId?: number } | null;
      if (found?.nodeId) {
        await wc.debugger.sendCommand('DOM.setFileInputFiles', {
          nodeId: found.nodeId,
          files: [filePath],
        });
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (!alreadyAttached) {
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach();
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

async function performSocialPost(
  args: Record<string, unknown>,
  context: AgentToolContext
): Promise<ToolResult> {
  const platform = detectSocialPlatform(args, context);
  if (!platform) {
    return {
      success: false,
      error:
        'Specify a platform (x, linkedin, facebook, reddit, mastodon, bluesky, threads) or open that social network in a tab first.',
    };
  }
  if (platform === 'instagram') {
    return {
      success: false,
      error:
        'Instagram does not support publishing posts from its desktop website. Post from the Instagram mobile app, or use X, LinkedIn, Facebook, Reddit, Mastodon or Bluesky.',
    };
  }
  const caption = String(args.caption ?? '').trim();
  if (!caption) return { success: false, error: 'A caption is required.' };

  let config: SocialPlatformConfig;
  try {
    config = socialPlatformConfig(platform, args);
  } catch (error) {
    return { success: false, error: describeError(error) };
  }

  let imagePath = '';
  let tempImage = false;
  let attachmentSource = '';
  try {
    if (args.designDocumentId) {
      const exported = await designStore.exportDesign(String(args.designDocumentId), 'png', { scale: 2 });
      imagePath = exported.path;
      attachmentSource = `Design "${exported.title}"`;
    } else if (args.imageDataUrl) {
      const dataUrl = String(args.imageDataUrl);
      const match = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!match) throw new Error('imageDataUrl must be a base64 image data URL.');
      const ext = match[1].split('/')[1].replace('jpeg', 'jpg').replace('+xml', 'svg').replace(/[^a-z0-9]/gi, '') || 'png';
      imagePath = path.join(
        app.getPath('temp'),
        `ariadne-social-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`
      );
      fs.writeFileSync(imagePath, Buffer.from(match[2], 'base64'));
      tempImage = true;
      attachmentSource = 'data URL';
    } else if (args.imageUrl) {
      const fetched = await fetchDesignImage(String(args.imageUrl));
      const match = fetched.dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!match) throw new Error('The fetched image could not be prepared for upload.');
      const ext = match[1].split('/')[1].replace('jpeg', 'jpg').replace('+xml', 'svg').replace(/[^a-z0-9]/gi, '') || 'png';
      imagePath = path.join(
        app.getPath('temp'),
        `ariadne-social-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`
      );
      fs.writeFileSync(imagePath, Buffer.from(match[2], 'base64'));
      tempImage = true;
      attachmentSource = fetched.source;
    }
  } catch (error) {
    return { success: false, error: describeError(error) };
  }

  const session = context.window.isDestroyed() ? null : context.window.webContents.session;
  if (!session) {
    if (tempImage && imagePath) {
      try {
        fs.unlinkSync(imagePath);
      } catch {
        // Ignore cleanup errors.
      }
    }
    return { success: false, error: 'The browser window is not available to post.' };
  }

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    const wc = win.webContents;
    try {
      wc.setUserAgent(context.window.webContents.getUserAgent());
    } catch {
      // Use the default user agent if the source window is gone.
    }
    let loadError = '';
    try {
      await withTimeout(wc.loadURL(config.composeUrl), 35000, `${config.label} load`);
    } catch (error) {
      loadError = describeError(error);
    }
    await sleep(2600);
    const probe = (await runScript(
      wc,
      `return {
        href: location.href,
        ready: document.readyState,
        hasPassword: Boolean(document.querySelector('input[type="password"]')),
        body: (document.body?.innerText || '').slice(0, 600)
      };`
    ).catch(() => null)) as { href?: string; ready?: string; hasPassword?: boolean; body?: string } | null;
    if (!probe || loadError) {
      return {
        success: false,
        error: `${config.label} could not be opened${loadError ? `: ${loadError}` : ''}. Check your connection and try again.`,
      };
    }
    if (
      probe.hasPassword ||
      /\/login|\/signin|\/accounts\/login|\/i\/flow\/login/i.test(probe.href || '') ||
      /(?:sign|log) in to (?:x|twitter|linkedin|facebook|reddit|bluesky|threads|mastodon)/i.test(probe.body || '')
    ) {
      return {
        success: false,
        error: `You are not signed in to ${config.label} in Ariadne. Open ${config.label} in a tab, sign in yourself, then ask again — the agent never types passwords or login codes.`,
        result: { needsLogin: true, platform: config.platform, url: probe.href },
      };
    }

    if (config.openerText) {
      const opened = await clickSocialButtonByText(wc, config.openerText);
      if (opened.ok) await sleep(2000);
    }

    if (config.requiresTitle) {
      const titleSelectors = config.titleSelectors || ['input[name="title"]', 'textarea[name="title"]'];
      const titleText =
        String(args.title ?? '').trim() || caption.split(/\r?\n/)[0].trim().slice(0, 120) || 'Post';
      const titleFilled = await fillSocialField(wc, titleSelectors, titleText);
      if (!titleFilled.ok) {
        return {
          success: false,
          error: `Could not find the title field on ${config.label}. The site layout may have changed, or it did not finish loading. Nothing was posted.`,
        };
      }
      const bodyText = String(args.title ?? '').trim() ? caption : caption;
      const bodyFilled = await fillSocialField(wc, config.editorSelectors, bodyText);
      if (!bodyFilled.ok) {
        return {
          success: false,
          error: `Could not find the post body editor on ${config.label}. Nothing was posted.`,
        };
      }
    } else {
      const filled = await fillSocialField(wc, config.editorSelectors, caption);
      if (!filled.ok) {
        return {
          success: false,
          error: `Could not find the post editor on ${config.label}. The site layout may have changed, or it did not finish loading. Nothing was posted.`,
        };
      }
    }
    await sleep(400);

    if (imagePath) {
      let uploaded = await setSocialFileInput(wc, config.fileInputSelectors, imagePath);
      if (!uploaded && config.mediaButtonText) {
        const clickedMedia = await clickSocialButtonByText(wc, config.mediaButtonText);
        if (clickedMedia.ok) await sleep(1400);
        uploaded = await setSocialFileInput(wc, config.fileInputSelectors, imagePath);
      }
      if (!uploaded) {
        return {
          success: false,
          error: `Could not find the image upload control on ${config.label}. Nothing was posted.`,
        };
      }
      await sleep(3500);
    }

    const publish = (await runScript(
      wc,
      `const selectors = ${JSON.stringify(config.postButtonSelectors)};
      const buttonRx = new RegExp(${JSON.stringify(config.postButtonText)}, 'i');
      const isVisible = (el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (rect.width > 0 || rect.height > 0) && style.display !== 'none' && style.visibility !== 'hidden';
      };
      for (const selector of selectors) {
        const els = Array.from(document.querySelectorAll(selector));
        const el = els.find((entry) => !entry.disabled && isVisible(entry)) || els.find((entry) => !entry.disabled);
        if (el) {
          el.click();
          return { ok: true, label: ((el.innerText || el.getAttribute('aria-label') || selector) + '').trim().slice(0, 80) };
        }
      }
      const candidates = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(
        (el) => !el.disabled && isVisible(el)
      );
      const match = candidates.find((el) => {
        const label = ((el.innerText || el.value || el.getAttribute('aria-label') || '') + '').replace(/\\s+/g, ' ').trim();
        return label.length > 0 && label.length <= 40 && buttonRx.test(label);
      });
      if (match) {
        match.click();
        return { ok: true, label: ((match.innerText || match.value || match.getAttribute('aria-label') || '') + '').trim().slice(0, 80) };
      }
      return { ok: false };`
    )) as { ok: boolean; label?: string };
    if (!publish?.ok) {
      return {
        success: false,
        error: `Could not find the ${config.label} publish button. The caption was filled but nothing was posted.`,
      };
    }
    await sleep(4200);
    const after = (await runScript(
      wc,
      `return { href: location.href, title: document.title, body: (document.body?.innerText || '').slice(0, 400) };`
    ).catch(() => null)) as { href?: string; title?: string; body?: string } | null;
    return {
      success: true,
      result: {
        platform: config.platform,
        composeUrl: config.composeUrl,
        caption: caption.slice(0, 280),
        imageAttached: Boolean(imagePath),
        attachmentSource: attachmentSource || undefined,
        action: publish.label,
        url: after?.href,
        note: `Submitted the post to ${config.label} using your signed-in browser session. Open ${config.label} to verify it was published.`,
      },
    };
  } catch (error) {
    return { success: false, error: describeError(error) };
  } finally {
    if (tempImage && imagePath) {
      try {
        fs.unlinkSync(imagePath);
      } catch {
        // Ignore cleanup errors.
      }
    }
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {
      // Window may already be destroyed.
    }
  }
}

export async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  context: AgentToolContext
): Promise<ToolResult> {
  const isLocal = LOCAL_TOOLS.has(toolName);
  const contents = isLocal ? null : getContents(context);
  if (!contents && !isLocal) {
    return { success: false, error: `The agent target tab ${currentTabId(context)} is not available. Use open_tabs or switch_tab first.` };
  }
  const wc = contents as Electron.WebContents;

  try {
    // Every tool run inside a chat belongs to that chat's research workspace,
    // even before the renderer has saved the chat session on disk.
    if (context.chatSessionId) ensureChatResearch(context);

    switch (toolName) {
      case 'open_tabs': {
        const requested = Array.isArray(args.urls) ? args.urls.map((url) => String(url)).filter(Boolean) : [];
        if (requested.length === 0) return { success: false, error: 'At least one URL is required' };
        if (!context.openTabs) return { success: false, error: 'Opening tabs is not available in this window' };
        const limit = Math.max(1, Math.min(20, Number(context.permissions?.maxTabs) || 6));
        const urls = Array.from(new Set(requested.slice(0, limit).map((raw) => resolveTargetUrl(raw, 'google'))));
        const background = args.background !== false;
        const opened = await context.openTabs(urls, { background });
        if (!background && opened.length > 0) {
          // Keep the agent target aligned with the tab the user can see.
          context.activeTabId = opened[opened.length - 1].id;
        }
        return {
          success: true,
          result: {
            count: opened.length,
            tabs: opened,
            activeTabId: currentTabId(context),
            note: background
              ? 'Tabs opened in the background. Use research or extract with a tabId to read each source, or switch_tab before interacting.'
              : 'Tabs opened and the last one is active.',
          },
        };
      }

      case 'list_tabs': {
        const tabs = context.listTabs?.() || [];
        return { success: true, result: { tabs, activeTabId: currentTabId(context) } };
      }

      case 'switch_tab': {
        const tabs = context.listTabs?.() || [];
        const requestedId = args.tabId ? String(args.tabId) : '';
        const index = Number(args.index);
        const target = requestedId
          ? tabs.find((tab) => tab.id === requestedId)
          : Number.isFinite(index)
            ? tabs[index]
            : null;
        if (!target) return { success: false, error: 'Tab not found. Use list_tabs to see open tabs.' };
        if (context.switchTab) {
          const switched = await context.switchTab(target.id);
          if (!switched) return { success: false, error: `Could not activate tab ${target.id}` };
        }
        context.activeTabId = target.id;
        return { success: true, result: { activeTabId: target.id, title: target.title, url: target.url } };
      }

      case 'read_session': {
        return {
          success: true,
          result: {
            context: researchStore.getContext(context.sessionId, 14000),
            state: researchStore.getSession(context.sessionId),
          },
        };
      }

      case 'update_summary': {
        const session = researchStore.updateSession(context.sessionId, {
          title: args.title !== undefined ? String(args.title) : undefined,
          topic: args.topic !== undefined ? String(args.topic) : undefined,
          summary: args.summary !== undefined ? String(args.summary) : undefined,
          appendSummary: args.append !== undefined ? String(args.append) : undefined,
        });
        return {
          success: true,
          result: {
            sessionId: session.id,
            title: session.title,
            summaryLength: session.summary.length,
            link: '//ariadne/session/summary',
          },
        };
      }

      case 'add_finding': {
        const title = String(args.title ?? '').trim();
        const body = String(args.body ?? '');
        if (!title || !body) return { success: false, error: 'Finding title and body are required' };
        const sourceIds = Array.isArray(args.sourceIds) ? args.sourceIds.map((id) => String(id)) : [];
        const sourceUrls = Array.isArray(args.sourceUrls) ? args.sourceUrls.map((url) => String(url)) : [];
        for (const url of sourceUrls) {
          if (!/^https?:/i.test(url)) continue;
          const source = sourceForUrl(context, url);
          if (!sourceIds.includes(source.id)) sourceIds.push(source.id);
        }
        const finding = researchStore.addFinding({ title, body, sourceIds }, context.sessionId);
        return {
          success: true,
          result: {
            finding,
            attachedSourceIds: finding.sourceIds,
            link: '//ariadne/session/findings',
          },
        };
      }

      case 'add_source': {
        if (!String(args.title ?? '').trim()) return { success: false, error: 'Source title is required' };
        const source = researchStore.addOrUpdateSource(asSourceInput(args), context.sessionId);
        addChatReference(context, { id: source.id, title: source.title, url: source.url });
        return {
          success: true,
          result: {
            source,
            citationToken: `[[cite:${source.id}]]`,
          },
        };
      }

      case 'write_paper': {
        const title = String(args.title ?? '').trim();
        if (!title) return { success: false, error: 'Paper title is required' };
        const validStyles = new Set<CitationStyle>(['apa', 'mla', 'chicago', 'ieee', 'vancouver', 'harvard']);
        const citationStyle = validStyles.has(args.citationStyle as CitationStyle)
          ? (args.citationStyle as CitationStyle)
          : undefined;
        const sections = Array.isArray(args.sections)
          ? (args.sections as Array<Record<string, unknown>>).map((section) => ({
              id: '',
              heading: String(section.heading ?? 'Section'),
              body: String(section.body ?? ''),
            }))
          : undefined;
        const paperId = args.paperId ? String(args.paperId) : '';
        if (paperId) {
          const updated = researchStore.updatePaper(
            paperId,
            {
              title,
              subtitle: args.subtitle !== undefined ? String(args.subtitle) : undefined,
              abstract: args.abstract !== undefined ? String(args.abstract) : undefined,
              citationStyle,
              sections,
              sourceIds: Array.isArray(args.sourceIds) ? args.sourceIds.map((id) => String(id)) : undefined,
            },
            context.sessionId
          );
          if (!updated) return { success: false, error: `Paper ${paperId} not found` };
          return { success: true, result: { paper: updated, link: '//ariadne/session/papers' } };
        }
        const paper = researchStore.createPaper(
          {
            title,
            subtitle: args.subtitle ? String(args.subtitle) : '',
            abstract: args.abstract ? String(args.abstract) : '',
            citationStyle,
            sections: sections?.map((section) => ({
              id: '',
              heading: section.heading,
              body: section.body,
            })),
          },
          context.sessionId
        );
        return { success: true, result: { paper, link: '//ariadne/session/papers' } };
      }

      case 'append_paper_section': {
        const heading = String(args.heading ?? '').trim();
        const body = String(args.body ?? '');
        if (!heading || !body) return { success: false, error: 'Heading and body are required' };
        const validStyles = new Set<CitationStyle>(['apa', 'mla', 'chicago', 'ieee', 'vancouver', 'harvard']);
        const citationStyle = validStyles.has(args.citationStyle as CitationStyle)
          ? (args.citationStyle as CitationStyle)
          : undefined;
        const sourceIds = Array.isArray(args.sourceIds)
          ? args.sourceIds.map((id) => String(id))
          : [];
        const session = researchStore.getSession(context.sessionId);
        const requestedId = args.paperId ? String(args.paperId) : session.activePaperId || '';
        const paper = requestedId
          ? session.papers.find((candidate) => candidate.id === requestedId)
          : session.papers[0];
        if (!paper) {
          const title = String(args.title ?? '').trim();
          if (!title) {
            return {
              success: false,
              error: 'No paper exists yet. Pass a title (and paperId when editing) to create one.',
            };
          }
          // Start with exactly the requested section. The store's blank
          // template is only useful for papers created manually in the UI.
          const created = researchStore.createPaper(
            { title, citationStyle, sections: [{ id: '', heading, body }] },
            context.sessionId
          );
          const updated = sourceIds.length
            ? researchStore.updatePaper(created.id, { sourceIds }, context.sessionId) || created
            : created;
          const written = updated.sections.find(
            (section) => section.heading.trim().toLowerCase() === heading.toLowerCase()
          );
          return {
            success: true,
            result: {
              paperId: updated.id,
              sectionId: written?.id,
              sectionCount: updated.sections.length,
              appendedToExisting: false,
              link: '//ariadne/session/papers',
            },
          };
        }

        const sections = paper.sections.map((section) => ({ ...section }));
        const existing = sections.find(
          (section) => section.heading.trim().toLowerCase() === heading.toLowerCase()
        );
        if (existing) {
          existing.body = existing.body.trim() ? `${existing.body.trim()}\n\n${body}` : body;
        } else {
          sections.push({ id: '', heading, body });
        }
        const updated = researchStore.updatePaper(
          paper.id,
          {
            sections,
            citationStyle,
            sourceIds: Array.from(new Set([...paper.sourceIds, ...sourceIds])),
          },
          context.sessionId
        );
        if (!updated) return { success: false, error: `Paper ${paper.id} not found` };
        const written = updated.sections.find(
          (section) => section.heading.trim().toLowerCase() === heading.toLowerCase()
        );
        return {
          success: true,
          result: {
            paperId: updated.id,
            sectionId: written?.id,
            sectionCount: updated.sections.length,
            appendedToExisting: Boolean(existing),
            link: '//ariadne/session/papers',
          },
        };
      }

      case 'read_paper': {
        const session = researchStore.getSession(context.sessionId);
        const paper = args.paperId
          ? session.papers.find((candidate) => candidate.id === String(args.paperId))
          : session.papers.find((candidate) => candidate.id === session.activePaperId) ||
            session.papers[0];
        if (!paper) return { success: false, error: 'No paper exists in this session yet' };
        return {
          success: true,
          result: {
            paper,
            sources: session.sources.filter((source) => paper.sourceIds.includes(source.id)),
            link: '//ariadne/session/papers',
          },
        };
      }

      case 'export_document': {
        if (!context.exportDocument) {
          return { success: false, error: 'Document export is not available in this window' };
        }
        const target = args.target === 'summary' ? 'summary' : 'paper';
        const format =
          args.format === 'pdf' ? 'pdf' : args.format === 'html' ? 'html' : 'docx';
        try {
          const exported = await context.exportDocument({
            target,
            paperId: args.paperId ? String(args.paperId) : undefined,
            format,
            templateDocumentId: args.templateDocumentId ? String(args.templateDocumentId) : undefined,
            templatePath: args.templatePath ? String(args.templatePath) : undefined,
          });
          return {
            success: true,
            result: {
              ...exported,
              note: `Exported ${target} to ${exported.path}. Tell the user where the file is.`,
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'design_list': {
        const state = designStore.getState();
        return {
          success: true,
          result: {
            activeDocumentId: state.activeDocumentId,
            documents: state.documents.map((document) => ({
              id: document.id,
              title: document.title,
              width: document.width,
              height: document.height,
              pages: document.pages.length,
              layers: document.pages.reduce((count, page) => count + page.nodes.length, 0),
              revision: document.revision,
              updatedAt: document.updatedAt,
              source: document.source,
            })),
            link: '//ariadne/design',
          },
        };
      }

      case 'design_read': {
        const document = designStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No design document exists yet. Use design_create first.' };
        return {
          success: true,
          result: {
            document,
            outline: designOutline(document, 160),
            link: '//ariadne/design',
          },
        };
      }

      case 'design_create': {
        const title = String(args.title ?? '').trim() || 'Untitled design';
        const template = args.template ? String(args.template) : '';
        const links = linkContextFor(context);
        const document = template
          ? designStore.createFromTemplate(template, title, links)
          : designStore.createDocument({
              title,
              width: Number(args.width) || undefined,
              height: Number(args.height) || undefined,
              source: 'ai',
              chatSessionId: links.chatSessionId,
              researchSessionId: links.researchSessionId,
            });
        syncArtifactChatLink('design', document.id, undefined, links);
        return {
          success: true,
          result: {
            documentId: document.id,
            document,
            outline: designOutline(document, 120),
            note: 'The canvas is open in Ariadne Studio. Add layers with design_apply.',
            link: '//ariadne/design',
          },
        };
      }

      case 'design_apply': {
        const document = designStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No design document exists. Use design_create first.' };
        const operations = Array.isArray(args.operations) ? args.operations.slice(0, 80) : [];
        if (operations.length === 0) return { success: false, error: 'At least one operation is required' };
        const updated = designStore.applyOperations(document.id, operations as any);
        if (!updated) return { success: false, error: `Design ${document.id} not found` };
        attachArtifactToContext(context, 'design', updated);
        return {
          success: true,
          result: {
            documentId: updated.id,
            revision: updated.revision,
            layers: updated.pages.reduce((count, page) => count + page.nodes.length, 0),
            outline: designOutline(updated, 120),
            link: '//ariadne/design',
          },
        };
      }

      case 'design_from_html': {
        const html = String(args.html ?? '').trim();
        if (!html) return { success: false, error: 'HTML is required' };
        const replaceId = args.documentId ? String(args.documentId) : undefined;
        const existing = replaceId ? designStore.getDocument(replaceId) : null;
        const links = linkContextFor(context);
        const keepExisting = Boolean(
          existing?.chatSessionId && links.chatSessionId && existing.chatSessionId !== links.chatSessionId
        );
        const document = designStore.createFromHtml(html, args.title ? String(args.title) : undefined, {
          width: Number(args.width) || undefined,
          height: Number(args.height) || undefined,
          replaceId,
          chatSessionId: keepExisting ? undefined : links.chatSessionId,
          researchSessionId: keepExisting ? undefined : links.researchSessionId,
        });
        syncArtifactChatLink('design', document.id, existing?.chatSessionId, {
          chatSessionId: document.chatSessionId || (!existing ? links.chatSessionId : undefined),
          researchSessionId: document.researchSessionId || (!existing ? links.researchSessionId : undefined),
        });
        return {
          success: true,
          result: {
            documentId: document.id,
            layers: document.pages.reduce((count, page) => count + page.nodes.length, 0),
            outline: designOutline(document, 120),
            note: 'The converted layers are editable on the canvas.',
            link: '//ariadne/design',
          },
        };
      }

      case 'design_export': {
        const document = designStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No design document exists to export. Use design_create first.' };
        const rawFormat = String(args.format ?? 'png').toLowerCase();
        const format = rawFormat === 'jpeg' ? 'jpg' : rawFormat === 'jpg' || rawFormat === 'pdf' || rawFormat === 'pptx' ? rawFormat : 'png';
        try {
          if (format === 'pptx') {
            const filename = `${(document.title || 'design').replace(/[<>:"/\\|?*]/g, '').slice(0, 100) || 'design'}-${Date.now()}.pptx`;
            const filePath = path.join(app.getPath('downloads'), filename);
            const slideCount = writePptxFromDesign(filePath, document);
            return {
              success: true,
              result: {
                path: filePath,
                format: 'pptx',
                title: document.title,
                slides: slideCount,
                note: `Exported design as ${slideCount}-slide PPTX to ${filePath}. Tell the user where it is.`,
              },
            };
          }
          const selectedFrameIds = Array.isArray(args.selectedFrameIds)
            ? args.selectedFrameIds.map(String).filter(Boolean)
            : undefined;
          const exported = await designStore.exportDesign(document.id, format, {
            scale: Number(args.scale) || 2,
            selectedFrameIds,
          });
          return {
            success: true,
            result: {
              ...exported,
              note: `Exported design to ${exported.path}. Tell the user where the file is.`,
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'design_draw': {
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return { success: false, error: 'Describe what the image should show.' };
        try {
          const referenceImages = Array.isArray(args.referenceImages)
            ? args.referenceImages
                .map((value) => String(value))
                .filter((value) => /^(data:image\/|https?:\/\/)/i.test(value))
                .slice(0, 3)
            : undefined;
          const generated = await generateDesignImage(prompt, {
            width: Number(args.width) || undefined,
            height: Number(args.height) || undefined,
            style: args.style ? String(args.style) : undefined,
            referenceImages,
            title: args.name ? String(args.name) : undefined,
          });
          const placed = addDesignImageLayer(args.documentId ? String(args.documentId) : undefined, {
            src: generated.dataUrl,
            width: generated.width,
            height: generated.height,
            name: String(args.name ?? '').trim() || prompt.slice(0, 60),
            x: args.x,
            y: args.y,
          }, context);
          return {
            success: true,
            result: {
              documentId: placed.documentId,
              nodeId: placed.nodeId,
              width: placed.width,
              height: placed.height,
              engine: generated.engine,
              prompt: generated.prompt,
              note: generated.note
                ? `${generated.note} The illustration was placed on the canvas as layer ${placed.nodeId}.`
                : `Drew the illustration and placed it on the canvas as layer ${placed.nodeId}.`,
              link: '//ariadne/design',
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'image_search': {
        const query = String(args.query ?? '').trim();
        if (!query) return { success: false, error: 'Describe what the image should show.' };
        try {
          const found = await searchDesignImages(query, {
            count: Number(args.count) || undefined,
          });
          return {
            success: true,
            result: {
              query: found.query,
              count: found.results.length,
              results: found.results.map((result) => ({
                id: result.id,
                title: result.title,
                url: result.url,
                thumbnail: result.thumbnail,
                width: result.width,
                height: result.height,
                creator: result.creator,
                license: result.license,
                source: result.source,
                pageUrl: result.pageUrl,
              })),
              note:
                'Pick a result and call image_fetch with its url to place it on the design canvas. Credit the creator and license when sharing.',
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'image_fetch': {
        const url = String(args.url ?? '').trim();
        if (!url) return { success: false, error: 'An image URL is required.' };
        try {
          const fetched = await fetchDesignImage(url, args.name ? String(args.name) : undefined);
          if (args.addToCanvas === false) {
            return {
              success: true,
              result: {
                name: fetched.name,
                width: fetched.width,
                height: fetched.height,
                mime: fetched.mime,
                source: fetched.source,
                dataUrl: args.includeDataUrl === true ? fetched.dataUrl : undefined,
                note: 'Fetched and validated the image. Pass addToCanvas (default true) to place it on a design canvas.',
              },
            };
          }
          const placed = addDesignImageLayer(args.documentId ? String(args.documentId) : undefined, {
            src: fetched.dataUrl,
            width: fetched.width,
            height: fetched.height,
            name: String(args.name ?? '').trim() || fetched.name,
            x: args.x,
            y: args.y,
          }, context);
          return {
            success: true,
            result: {
              documentId: placed.documentId,
              nodeId: placed.nodeId,
              name: fetched.name,
              width: placed.width,
              height: placed.height,
              originalWidth: fetched.width,
              originalHeight: fetched.height,
              source: fetched.source,
              note: `Downloaded the image (${fetched.width}x${fetched.height}) from ${fetched.source} and added it to the canvas as layer ${placed.nodeId}.`,
              link: '//ariadne/design',
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'image_upscale': {
        const scale = Number(args.scale) || 2;
        const sharpen = args.sharpen !== false;
        const denoise = args.denoise === true;
        const includeDataUrl = args.includeDataUrl === true;
        try {
          if (args.nodeId) {
            const document = designStore.getDocument(args.documentId ? String(args.documentId) : undefined);
            if (!document) {
              return { success: false, error: 'No design document exists. Use design_list or design_create first.' };
            }
            const nodeId = String(args.nodeId);
            let node = activeDesignPage(document).nodes.find((entry) => entry.id === nodeId);
            if (!node) {
              for (const page of document.pages) {
                node = page.nodes.find((entry) => entry.id === nodeId);
                if (node) break;
              }
            }
            if (!node) return { success: false, error: `Layer ${nodeId} was not found in the design.` };
            if (node.type !== 'image' || !node.src) {
              return { success: false, error: `Layer ${nodeId} is not an image layer with a source.` };
            }
            if (!/^(data:image\/|https?:\/\/)/i.test(node.src)) {
              return { success: false, error: 'Only image layers stored as data URLs or http(s) URLs can be upscaled.' };
            }
            const upscaled = await upscaleDesignImage({
              src: node.src,
              scale,
              sharpen,
              denoise,
            });
            const patch: Record<string, unknown> = { src: upscaled.dataUrl };
            if (args.enlargeLayer === true) {
              patch.width = Math.max(16, Math.round(node.width * upscaled.scale));
              patch.height = Math.max(16, Math.round(node.height * upscaled.scale));
            }
            const updated = designStore.applyOperations(document.id, [
              { op: 'update', id: node.id, patch: patch as any },
            ]);
            if (!updated) return { success: false, error: `Design ${document.id} not found` };
            attachArtifactToContext(context, 'design', updated);
            return {
              success: true,
              result: {
                documentId: updated.id,
                nodeId: node.id,
                width: (patch.width as number | undefined) ?? node.width,
                height: (patch.height as number | undefined) ?? node.height,
                originalWidth: upscaled.originalWidth,
                originalHeight: upscaled.originalHeight,
                scale: upscaled.scale,
                engine: upscaled.engine,
                node: activeDesignPage(updated).nodes.find((entry) => entry.id === node!.id) || node,
                dataUrl: includeDataUrl ? upscaled.dataUrl : undefined,
                note: `${upscaled.note} Replaced layer ${node.id} in place${
                  args.enlargeLayer === true ? ' and enlarged its box' : ''
                }.`,
                link: '//ariadne/design',
              },
            };
          }
          const dataUrl = args.dataUrl ? String(args.dataUrl) : '';
          const imageUrl = args.imageUrl ? String(args.imageUrl) : '';
          if (!dataUrl && !imageUrl) {
            return {
              success: false,
              error: 'Pass nodeId to upscale an existing image layer, or imageUrl/dataUrl to process a new image.',
            };
          }
          const upscaled = await upscaleDesignImage({
            ...(dataUrl ? { dataUrl } : { src: imageUrl }),
            scale,
            sharpen,
            denoise,
          });
          if (args.addToCanvas === false) {
            return {
              success: true,
              result: {
                width: upscaled.width,
                height: upscaled.height,
                originalWidth: upscaled.originalWidth,
                originalHeight: upscaled.originalHeight,
                scale: upscaled.scale,
                engine: upscaled.engine,
                dataUrl: includeDataUrl ? upscaled.dataUrl : undefined,
                note: `${upscaled.note} Set addToCanvas to place it on a design canvas.`,
              },
            };
          }
          const placed = addDesignImageLayer(args.documentId ? String(args.documentId) : undefined, {
            src: upscaled.dataUrl,
            width: upscaled.width,
            height: upscaled.height,
            name: String(args.name ?? '').trim() || 'Upscaled image',
            x: args.x,
            y: args.y,
          }, context);
          return {
            success: true,
            result: {
              documentId: placed.documentId,
              nodeId: placed.nodeId,
              width: placed.width,
              height: placed.height,
              originalWidth: upscaled.originalWidth,
              originalHeight: upscaled.originalHeight,
              scale: upscaled.scale,
              engine: upscaled.engine,
              dataUrl: includeDataUrl ? upscaled.dataUrl : undefined,
              note: `${upscaled.note} Added the upscaled image to the canvas as layer ${placed.nodeId}.`,
              link: '//ariadne/design',
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'social_post': {
        return performSocialPost(args, context);
      }

      case 'docs_list': {
        const state = docsStore.getState();
        return {
          success: true,
          result: {
            activeDocumentId: state.activeDocumentId,
            documents: state.documents.map((document) => ({
              id: document.id,
              title: document.title,
              words: docWordCount(document),
              blocks: document.blocks.length,
              citations: document.citations?.length || 0,
              template: document.template?.name || undefined,
              revision: document.revision,
              page: document.page,
              updatedAt: document.updatedAt,
             })),
            link: '//ariadne/docs',
          },
        };
      }

      case 'docs_read': {
        const document = docsStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No document exists yet. Use docs_create first.' };
        return {
          success: true,
          result: {
            document: {
              ...document,
              template: templateSummary(document.template),
              blocks: document.blocks.map((block) =>
                block.type === 'image' && block.image
                  ? { ...block, image: { ...block.image, src: block.image.src.slice(0, 60) + (block.image.src.length > 60 ? '…' : '') } }
                  : block
              ),
            },
            citations: (document.citations || []).map((citation) => ({
              id: citation.id,
              title: citation.title,
              url: citation.url,
              sourceId: citation.sourceId,
              text: citation.text,
            })),
            outline: docOutline(document),
            words: docWordCount(document),
            link: '//ariadne/docs',
          },
        };
      }

      case 'docs_create': {
        const title = String(args.title ?? '').trim() || 'Untitled document';
        const markdown = String(args.markdown ?? '');
        if (!markdown.trim()) return { success: false, error: 'Document Markdown is required' };
        let template: import('../../shared/docs').DocTemplate | undefined;
        if (args.templateDocumentId) {
          const source = docsStore.getDocument(String(args.templateDocumentId));
          if (!source) return { success: false, error: `Template source document not found: ${String(args.templateDocumentId)}` };
          template = source.template;
          if (!template) {
            return { success: false, error: `Document ${source.id} has no uploaded Word template to reuse.` };
          }
        }
        const citations = Array.isArray(args.citations)
          ? args.citations.map((citation) => resolveCitationInput(context, citation))
          : [];
        const links = linkContextFor(context);
        const document = docsStore.createDocument({
          title,
          markdown,
          source: 'ai',
          template,
          citations: citations.length > 0 ? citations : undefined,
          chatSessionId: links.chatSessionId,
          researchSessionId: links.researchSessionId,
        });
        syncArtifactChatLink('docs', document.id, undefined, links);
        return {
          success: true,
          result: {
            documentId: document.id,
            document: {
              ...document,
              template: templateSummary(document.template),
              blocks: document.blocks.map((block) => ({ ...block, html: block.html.slice(0, 400) })),
            },
            citations: (document.citations || []).map((citation) => ({ id: citation.id, title: citation.title, url: citation.url })),
            outline: docOutline(document),
            words: docWordCount(document),
            link: '//ariadne/docs',
          },
        };
      }

      case 'docs_edit': {
        const document = docsStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No document exists. Use docs_create first.' };
        const operations = Array.isArray(args.operations) ? args.operations.slice(0, 80) : [];
        if (operations.length === 0) return { success: false, error: 'At least one operation is required' };
        const updated = docsStore.applyOperations(document.id, resolveDocOperations(context, operations) as any);
        if (!updated) return { success: false, error: `Document ${document.id} not found` };
        attachArtifactToContext(context, 'docs', updated);
        return {
          success: true,
          result: {
            documentId: updated.id,
            revision: updated.revision,
            words: docWordCount(updated),
            citations: (updated.citations || []).map((citation) => ({
              id: citation.id,
              title: citation.title,
              url: citation.url,
              marker: `<sup>[${(updated.citations || []).findIndex((entry) => entry.id === citation.id) + 1}]</sup>`,
            })),
            template: templateSummary(updated.template),
            outline: docOutline(updated),
            link: '//ariadne/docs',
          },
        };
      }

      case 'docs_apply_template': {
        const filePath = String(args.filePath ?? '').trim();
        if (!filePath) return { success: false, error: 'Template file path is required' };
        const resolved = path.resolve(filePath);
        if (!fs.existsSync(resolved)) return { success: false, error: `Template file not found: ${resolved}` };
        if (!/\.(docx|dotx)$/i.test(resolved)) {
          return { success: false, error: 'Template must be a Word .docx or .dotx file' };
        }
        try {
          if (fs.statSync(resolved).size > 40 * 1024 * 1024) {
            return { success: false, error: 'Template file is too large (max 40 MB)' };
          }
        } catch {
          return { success: false, error: 'Could not read the template file' };
        }
        const applied = docsStore.importTemplate(resolved, args.documentId ? String(args.documentId) : undefined);
        attachArtifactToContext(context, 'docs', applied.document);
        return {
          success: true,
          result: {
            documentId: applied.document.id,
            title: applied.document.title,
            revision: applied.document.revision,
            template: templateSummary(applied.template),
            page: applied.document.page,
            note: 'Template applied. Export with docs_export to write a DOCX in this format.',
            link: '//ariadne/docs',
          },
        };
      }

      case 'docs_export': {
        const document = docsStore.getDocument(args.documentId ? String(args.documentId) : undefined);
        if (!document) return { success: false, error: 'No document exists to export' };
        const format = String(args.format ?? 'docx').toLowerCase() === 'pptx' ? 'pptx' : 'docx';
        const stem = String(args.title || document.title || 'document').replace(/[<>:"/\\|?*]/g, '').slice(0, 100) || 'document';
        const filePath = path.join(app.getPath('downloads'), `${stem}.${format}`);
        if (format === 'pptx') {
          const slideCount = writePptxFromDoc(filePath, document);
          return {
            success: true,
            result: {
              path: filePath,
              format: 'pptx',
              title: document.title,
              slides: slideCount,
              note: `Wrote a ${slideCount}-slide PowerPoint presentation to ${filePath}. Tell the user where it is.`,
            },
          };
        }
        writeDocModel(filePath, document);
        return {
          success: true,
          result: {
            path: filePath,
            format: 'docx',
            title: document.title,
            words: docWordCount(document),
            note: `Wrote a real Word document to ${filePath}. Tell the user where it is.`,
          },
        };
      }

      case 'read_personality': {
        return { success: true, result: { vaultPath: personalityVault.getPath(), content: personalityVault.getContext(12000) } };
      }

      case 'update_plan': {
        const plan = normalizePlanItems(args.plan ?? args.todos ?? args.items ?? args.steps);
        if (plan.length === 0) {
          return { success: false, error: 'update_plan requires a non-empty plan array of { content, status } items.' };
        }
        const completed = plan.filter((item) => item.status === 'completed').length;
        const active = plan.find((item) => item.status === 'in_progress');
        return {
          success: true,
          result: {
            plan,
            completed,
            total: plan.length,
            current: active?.content || null,
            note:
              active
                ? `Plan saved. Now execute the in-progress step: ${active.content}. Do not stop after updating the plan.`
                : completed === plan.length
                  ? 'Plan saved — all items are completed. Verify the result and write the final answer.'
                  : 'Plan saved. Mark the next step in_progress and execute it now.',
          },
        };
      }

      case 'request_user_action': {
        const reason = String(args.reason ?? 'The user needs to complete this step.');
        const url = args.url ? String(args.url) : pageUrl(wc);
        try {
          await context.onHandoff?.({
            kind: 'user_action',
            reason,
            label: 'User action needed',
            url,
            tabId: currentTabId(context),
          });
        } catch {
          // Window attention is best-effort.
        }
        return {
          success: true,
          result: {
            handoff: true,
            reason,
            challenge: { kind: 'user_action', label: 'User action needed' },
            url,
            instruction:
              'Stop the current plan. The user has been notified; wait for them to say continue or click Resume.',
          },
        };
      }

      case 'navigate': {
        const raw = String(args.url ?? '').trim();
        if (!raw) return { success: false, error: 'URL required' };
        const outcome = await navigateTo(wc, resolveTargetUrl(raw, String(args.engine ?? 'google')));
        if (!outcome.success) return outcome;
        await sleep(250);
        const blocked = await challengeGuard(context, wc);
        return blocked || outcome;
      }

      case 'search': {
        const query = String(args.query ?? '').trim();
        if (!query) return { success: false, error: 'Query required' };
        const outcome = await performSearch(wc, query, String(args.engine ?? 'google'));
        if (!outcome.success) return outcome;
        await sleep(250);
        const blocked = await challengeGuard(context, wc);
        return blocked || outcome;
      }

      case 'research': {
        const query = String(args.query ?? '').trim();
        if (!query) return { success: false, error: 'Query required' };
        const permissions = context.permissions;
        if (permissions && !permissions.allowSearch) {
          return { success: false, denied: true, error: permissionDeniedMessage('allowSearch') };
        }
        if (permissions && !permissions.allowOpenTabs) {
          return { success: false, denied: true, error: permissionDeniedMessage('allowOpenTabs') };
        }
        if (!context.openTabs) {
          return { success: false, error: 'Opening research tabs is not available in this window' };
        }

        const engine = String(args.engine ?? 'google');
        const tabLimit = Math.max(2, Math.min(8, Number(permissions?.maxTabs) || 6));
        const maxSources = Math.max(2, Math.min(tabLimit, Number(args.maxSources) || 4));

        // Run the search in its own background tab: deep research must never
        // navigate away from the page the user is reading. The search tab is
        // reused for the first source, so N sources cost N tabs, not N + 1.
        let searchUrl = resolveTargetUrl(query, engine);
        let searchTab: AgentTabInfo | null = null;
        let searchWc: Electron.WebContents | null = null;
        let searchPayload: { results?: ScrapedSearchResult[]; url?: string; pageText?: string; engine?: string } = {};
        try {
          // Don't let one unresponsive search page block the whole research
          // sweep for the full 15s navigation budget before fallbacks begin.
          const searchTabs = await context.openTabs([searchUrl], { background: true, waitTimeoutMs: 7000 });
          searchTab = searchTabs[0] || null;
          searchWc = searchTab ? context.getTabContents?.(searchTab.id) || null : null;
          if (searchWc) {
            let scraped = await scrapeSearchResults(searchWc, query);
            let usedEngine = String(engine || 'google').toLowerCase() in SEARCH_URLS ? String(engine || 'google').toLowerCase() : 'google';
            if (scraped.results.length === 0) {
              const outcome = await runSearchAttempts(searchWc, query, engine, { skipPrimary: true });
              if (outcome.loaded) {
                scraped = { results: outcome.results, url: outcome.url, bodyText: outcome.bodyText };
                usedEngine = outcome.engine;
                searchUrl = outcome.url || searchUrl;
              }
            }
            searchPayload = {
              results: scraped.results,
              url: scraped.url,
              pageText: scraped.bodyText,
              engine: usedEngine,
            };
          }
        } catch {
          // Dedicated search tab failed; fall back to the current tab below.
        }

        if (!searchWc) {
          const searchResult = await performSearch(wc, query, engine);
          if (!searchResult.success) return searchResult;
          searchPayload = (searchResult.result || {}) as typeof searchPayload;
        }

        // Search engines often answer automated queries with a CAPTCHA. Hand
        // that to the user instead of silently returning zero results.
        const searchChallenge = await challengeGuard(context, searchWc || wc, searchTab?.id);
        if (searchChallenge) return searchChallenge;

        const candidates = Array.isArray(searchPayload.results) ? searchPayload.results : [];
        const picked: ScrapedSearchResult[] = [];
        const seenHosts = new Set<string>();
        let currentHost = '';
        try {
          currentHost = new URL(wc.getURL()).hostname.replace(/^www\./, '').toLowerCase();
        } catch {
          currentHost = '';
        }

        for (const candidate of candidates) {
          try {
            const parsed = new URL(candidate.url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
            const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
            // Skip search-engine redirects and other results pages.
            if (isSearchEngineHost(parsed.hostname)) continue;
            if (host === currentHost) continue;
            if (seenHosts.has(host)) continue;
            seenHosts.add(host);
            picked.push(candidate);
          } catch {
            // Ignore malformed result URLs.
          }
          if (picked.length >= maxSources) break;
        }

        if (picked.length === 0) {
          return {
            success: true,
            result: {
              query,
              engine: searchPayload.engine || engine,
              searchUrl: searchPayload.url || searchUrl,
              resultCount: candidates.length,
              pages: [],
              sources: [],
              note:
                'The search page had no usable result links. Try another query or engine, or navigate directly to known URLs.',
            },
          };
        }

        const opened: AgentTabInfo[] = [];
        if (searchTab && searchWc) {
          const first = picked[0];
          const firstResult = await navigateTo(searchWc, first.url);
          if (firstResult.success) {
            // Read the URL/title from the live tab: `listTabs` can still hold
            // the search URL until the next tab broadcast.
            opened.push({
              id: searchTab.id,
              title: searchWc.getTitle() || first.title,
              url: searchWc.getURL() || first.url,
              active: false,
            });
          }
        }
        if (context.signal?.aborted) return { success: false, denied: true, error: 'CANCELLED' };
        const remaining = picked.slice(opened.length);
        if (remaining.length > 0) {
          const extra = await context.openTabs(remaining.map((candidate) => candidate.url), {
            background: true,
          });
          opened.push(...extra);
        }
        if (context.signal?.aborted) return { success: false, denied: true, error: 'CANCELLED' };

        // Read every opened tab in parallel, index it for RAG, and create a
        // citation-ready reference. This is the part the old single-tab flow
        // skipped, and it is why the agent now actually gathers several sources.
        const pages: Array<{
          tabId: string;
          title: string;
          url: string;
          text: string;
          truncated: boolean;
        }> = [];
        const sources: Array<{ id: string; title: string; url: string; citationToken: string }> = [];
        let firstSourceChallenge: { challenge: PageChallenge; tab: AgentTabInfo; wc: Electron.WebContents } | null = null;
        await Promise.all(
          opened.map(async (tab) => {
            try {
              // Give client-rendered pages a beat after first load before
              // reading, otherwise SPAs return only their shell.
              await sleep(400);
              const tabWc = context.getTabContents?.(tab.id) || null;
              if (tabWc) {
                const challenge = await detectChallenge(tabWc);
                if (challenge) {
                  if (!firstSourceChallenge) firstSourceChallenge = { challenge, tab, wc: tabWc };
                  return;
                }
              }
              const extraction = await extractPage(context, undefined, 1800, tab.id);
              if (!extraction.success) return;
              const data = (extraction.result || {}) as {
                text?: string;
                truncated?: boolean;
              };
              pages.push({
                tabId: tab.id,
                title: tab.title,
                url: tab.url,
                text: String(data.text ?? '').slice(0, 1800),
                truncated: data.truncated === true,
              });
              try {
                await context.ingestTab?.(tab.id);
              } catch {
                // Retrieval will retry ingestion on its next cold-cache query.
              }
              const source = sourceForUrl(context, tab.url);
              sources.push({
                id: source.id,
                title: source.title || tab.title,
                url: source.url,
                citationToken: `[[cite:${source.id}]]`,
              });
            } catch {
              // One broken page must not abort the whole research sweep.
            }
          })
        );

        const order = new Map(opened.map((tab, index) => [tab.id, index]));
        pages.sort((a, b) => (order.get(a.tabId) ?? 99) - (order.get(b.tabId) ?? 99));
        sources.sort((a, b) => {
          const aIndex = opened.findIndex((tab) => tab.url === a.url);
          const bIndex = opened.findIndex((tab) => tab.url === b.url);
          return aIndex - bIndex;
        });

        if (firstSourceChallenge) {
          const blocked = firstSourceChallenge as { challenge: PageChallenge; tab: AgentTabInfo; wc: Electron.WebContents };
          await highlightChallenge(blocked.wc, blocked.challenge.selector, blocked.challenge.label);
          const partialNote = pages.length > 0
            ? `Ariadne read ${pages.length} other source${pages.length === 1 ? '' : 's'} before reaching this blocked page. `
            : 'Ariadne could not read any source because the result page is blocked. '
          return handoffToUser(context, blocked.wc, {
            kind: blocked.challenge.kind,
            label: blocked.challenge.label,
            reason: `${blocked.challenge.label}: ${blocked.challenge.message} ${partialNote}Complete the human verification in the browser window, then click Resume (or tell Ariadne to continue).`,
            selector: blocked.challenge.selector,
            rect: blocked.challenge.rect,
            tabId: blocked.tab.id,
            url: blocked.tab.url,
          });
        }

        return {
          success: true,
          result: {
            query,
            engine: searchPayload.engine || engine,
            searchUrl: searchPayload.url || searchUrl,
            resultCount: candidates.length,
            opened: opened.map((tab) => ({ tabId: tab.id, title: tab.title, url: tab.url })),
            pages,
            sources,
            note:
              'All pages were read and indexed. Use retrieve({ "query": "..." }) for deeper passages, add_finding for evidence, and cite saved sources with the printed citation tokens. Do not stop after one source.',
          },
        };
      }

      case 'click': {
        const selector = args.selector ? String(args.selector) : '';
        const text = args.text ? String(args.text) : '';
        const index = Number(args.index) || 0;
        if (!selector && !text) return { success: false, error: 'Either selector or text required' };

        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const guard = selector ? await loginGuard(wc, selector) : null;
        const loginDetails = guard?.blocked
          ? {
              reason: guard.reason || 'This is a login or account form. Sign in directly in the browser window, then resume.',
              label: guard.label || 'Sign-in control',
              kind: guard.kind || 'login',
              selector: guard.selector || selector,
              rect: guard.rect,
            }
          : text
            ? await loginPageGuard(wc, text).then((blocked) =>
                blocked
                  ? {
                      reason: blocked.reason,
                      label: blocked.label,
                      kind: 'login',
                      selector: blocked.selector,
                      rect: blocked.rect,
                    }
                  : null
              )
            : null;
        if (loginDetails) {
          await highlightChallenge(wc, loginDetails.selector, loginDetails.label);
          return handoffToUser(context, wc, {
            kind: loginDetails.kind,
            label: loginDetails.label,
            reason: loginDetails.reason,
            selector: loginDetails.selector,
            rect: loginDetails.rect,
            tabId: currentTabId(context),
            url: pageUrl(wc),
          });
        }

        const output = await runScript(
          wc,
          `
          const selector = ${JSON.stringify(selector)};
          const needle = ${JSON.stringify(text)}.trim().toLowerCase();
          const wantedIndex = ${Math.max(0, Math.floor(index))};
          const isVisible = (el) => {
            if (!el || el.nodeType !== 1) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          const labelOf = (el) => [
            el.innerText, el.textContent, el.getAttribute('aria-label'), el.getAttribute('aria-labelledby') ? (el.getAttribute('aria-labelledby').split(/\\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ')) : '', el.getAttribute('title'), el.getAttribute('alt'), el.getAttribute('value'), el.value
          ].filter((value) => typeof value === 'string' && value.trim()).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
          const safeSelector = (value) => {
            try { return Array.from(document.querySelectorAll(value)); } catch { return null; }
          };
          const isEnabled = (el) => {
            if (el.matches(':disabled, [aria-disabled="true"]')) return false;
            const fieldset = el.closest('fieldset[disabled]');
            return !fieldset;
          };
          const clickableSelector = 'a[href], area[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], summary, input[type="submit"], input[type="button"], input[type="reset"], input[type="checkbox"], input[type="radio"], input[type="image"], label[for], [onclick], [tabindex]:not([tabindex="-1"])';
          const candidates = Array.from(document.querySelectorAll(clickableSelector)).filter(isVisible).filter(isEnabled);
          let selected = [];
          let matchedBy = 'selector';
          if (selector) {
            const found = safeSelector(selector);
            if (found === null) return { __error: 'Invalid selector: ' + selector };
            if (found.length > 0) selected = found.filter(isVisible).filter(isEnabled);
            if (!selected.length && !needle) {
              return { __error: found.length ? 'Element is not visible or enabled: ' + selector : 'Element not found: ' + selector, candidateCount: candidates.length };
            }
          }
          if (!selected.length && needle) {
            const exact = candidates.filter((el) => labelOf(el) === needle);
            const prefix = exact.length ? [] : candidates.filter((el) => labelOf(el).startsWith(needle));
            const includes = exact.length || prefix.length ? [] : candidates.filter((el) => labelOf(el).includes(needle));
            if (exact.length) { selected = exact; matchedBy = 'exact'; }
            else if (prefix.length) { selected = prefix; matchedBy = 'prefix'; }
            else if (includes.length) { selected = includes; matchedBy = 'includes'; }
          }
          if (!selected.length) {
            return {
              __error: 'No visible clickable element found for: ' + (selector || ${JSON.stringify(text)}),
              candidateCount: candidates.length,
              sample: candidates.slice(0, 12).map((el) => ({ tag: el.tagName.toLowerCase(), text: labelOf(el).slice(0, 80) })),
            };
          }
          const el = selected[wantedIndex];
          if (!el) {
            return { __error: 'Only ' + selected.length + ' matching clickable element(s) found (wanted index ' + wantedIndex + ')', matchCount: selected.length };
          }
          const beforeUrl = location.href;
          try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
          try { el.focus({ preventScroll: true }); } catch {}
          const label = (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
          const href = el.href || el.closest('a[href]')?.href || null;
          const selectorOf = (node) => {
            if (!node) return null;
            if (node.id) return '#' + (window.CSS && CSS.escape ? CSS.escape(node.id) : node.id);
            const name = node.getAttribute('name');
            if (name) return node.tagName.toLowerCase() + '[name="' + String(name).replace(/"/g, '\\\\"') + '"]';
            return node.tagName.toLowerCase();
          };
          const targetSelector = selectorOf(el);
          el.click();
          return {
            clicked: true,
            tag: el.tagName.toLowerCase(),
            text: label,
            href,
            beforeUrl,
            selector: targetSelector,
            matchedBy,
            matchCount: selected.length,
            candidateCount: candidates.length
          };
          `
        );
        const data = output as {
          __error?: string;
          clicked?: boolean;
          tag?: string;
          text?: string;
          href?: string | null;
          beforeUrl?: string;
          selector?: string;
          matchedBy?: string;
          matchCount?: number;
          candidateCount?: number;
          sample?: unknown;
        };
        if (data && data.__error) {
          return { success: false, error: data.__error, result: { candidateCount: data.candidateCount, matchCount: data.matchCount, sample: data.sample } };
        }
        await sleep(400);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'type': {
        const selector = String(args.selector ?? '');
        const text = String(args.text ?? '');
        const clearFirst = args.clearFirst !== false;
        const pressEnter = args.pressEnter === true;
        if (!selector || !text) return { success: false, error: 'Selector and text required' };

        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        // Runtime login barrier: even if a model ignores the prompt, a password
        // or account field on an authentication form is never filled by AI.
        const guard = await loginGuard(wc, selector);
        if (guard?.blocked) {
          const label = guard.label || 'Sign-in field';
          await highlightChallenge(wc, guard.selector || selector, label);
          return handoffToUser(context, wc, {
            kind: guard.kind || 'password',
            label,
            reason: guard.reason || 'This is a login or account form. Logins are user-only: sign in directly in the browser window, then resume.',
            selector: guard.selector || selector,
            rect: guard.rect,
            tabId: currentTabId(context),
            url: pageUrl(wc),
          });
        }

        const output = await runScript(
          wc,
          `
          const selector = ${JSON.stringify(selector)};
          const text = ${JSON.stringify(text)};
          const clearFirst = ${clearFirst};
          let el = null;
          try { el = document.querySelector(selector); } catch (e) { return { __error: 'Invalid selector: ' + selector }; }
          if (!el) return { __error: 'Element not found: ' + selector };
          const tag = el.tagName;
          const inputType = (el.getAttribute('type') || 'text').toLowerCase();
          const editable = Boolean(el.isContentEditable);
          const textControl = tag === 'TEXTAREA' || (tag === 'INPUT' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'hidden', 'range', 'color', 'image'].includes(inputType));
          if (!editable && !textControl) {
            return { __error: 'Element is not an editable input, textarea or contenteditable: ' + selector };
          }
          try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
          try { el.focus({ preventScroll: true }); } catch {}
          let value = '';
          let inputEventFired = false;
          if (editable) {
            const before = el.textContent || '';
            if (clearFirst) {
              const range = document.createRange();
              range.selectNodeContents(el);
              const selection = window.getSelection();
              selection.removeAllRanges();
              selection.addRange(range);
              try { document.execCommand('delete', false); } catch (e) {}
              if ((el.textContent || '').length > 0) el.textContent = '';
              const end = document.createRange();
              end.selectNodeContents(el);
              end.collapse(false);
              selection.removeAllRanges();
              selection.addRange(end);
            } else {
              const selection = window.getSelection();
              if (!selection.rangeCount || !el.contains(selection.anchorNode)) {
                const end = document.createRange();
                end.selectNodeContents(el);
                end.collapse(false);
                selection.removeAllRanges();
                selection.addRange(end);
              }
            }
            let inserted = false;
            try { inserted = document.execCommand('insertText', false, text); } catch (e) {}
            if (!inserted) {
              el.textContent = (clearFirst ? '' : before) + text;
              const end = document.createRange();
              end.selectNodeContents(el);
              end.collapse(false);
              const selection = window.getSelection();
              selection.removeAllRanges();
              selection.addRange(end);
            }
            if (!inserted) {
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
              inputEventFired = true;
            }
            value = el.textContent || '';
          } else {
            const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            const next = (clearFirst ? '' : (el.value || '')) + text;
            if (setter) setter.call(el, next); else el.value = next;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
            inputEventFired = true;
            value = el.value || '';
          }
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (${pressEnter}) {
            const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
            el.dispatchEvent(new KeyboardEvent('keydown', init));
            el.dispatchEvent(new KeyboardEvent('keypress', init));
            el.dispatchEvent(new KeyboardEvent('keyup', init));
            const form = el.form || el.closest('form');
            if (form && typeof form.requestSubmit === 'function') {
              try { form.requestSubmit(); } catch (e) {}
            }
          }
          return { typed: true, tag: tag.toLowerCase(), value: String(value).slice(0, 300), inputEventFired };
          `
        );
        const data = output as { __error?: string; typed?: boolean; tag?: string; value?: string; inputEventFired?: boolean };
        if (data && data.__error) return { success: false, error: data.__error };
        if (pressEnter) {
          await sleep(800);
          const postChallenge = await challengeGuard(context, wc);
          if (postChallenge) return postChallenge;
          const login = await loginPageGuard(wc, '');
          if (login) {
            await highlightChallenge(wc, login.selector, login.label);
            return handoffToUser(context, wc, {
              kind: 'login',
              label: login.label,
              reason: login.reason,
              selector: login.selector,
              rect: login.rect,
              tabId: currentTabId(context),
              url: pageUrl(wc),
            });
          }
        } else {
          await sleep(200);
        }
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'scroll': {
        const direction = String(args.direction ?? 'down');
        const amount = Number(args.amount) || 500;
        const selector = args.selector ? String(args.selector) : '';
        const output = await runScript(
          wc,
          selector
            ? `
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { __error: 'Element not found' };
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return { scrolled: true, to: 'element' };
            `
            : `
            const delta = ${direction === 'up' ? -amount : direction === 'down' ? amount : 0};
            if (${JSON.stringify(direction)} === 'top') window.scrollTo(0, 0);
            else if (${JSON.stringify(direction)} === 'bottom') window.scrollTo(0, document.body.scrollHeight);
            else window.scrollBy(0, delta);
            return { scrolled: true, y: window.scrollY, height: document.body.scrollHeight };
            `
        );
        const data = output as { __error?: string };
        if (data && data.__error) return { success: false, error: data.__error };
        return { success: true, result: data };
      }

      case 'find': {
        const text = String(args.text ?? '');
        if (!text) return { success: false, error: 'Text required' };
        const shouldHighlight = args.highlight !== false;
        const output = await runScript(
          wc,
          `
          const needle = ${JSON.stringify(text)}.toLowerCase();
          if (!needle) return { count: 0, highlighted: 0, matches: [] };

          if (window.__ariadneFindTimer) {
            clearTimeout(window.__ariadneFindTimer);
            window.__ariadneFindTimer = 0;
          }
          // Undo any marks from the previous search so repeated finds don't nest.
          document.querySelectorAll('mark[data-ariadne-find]').forEach((mark) => {
            const parent = mark.parentNode;
            if (!parent) return;
            while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
            parent.removeChild(mark);
            if (parent.normalize) parent.normalize();
          });

          const textNodes = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
              const parent = node.parentElement;
              if (!parent) return NodeFilter.FILTER_REJECT;
              const tag = parent.tagName.toLowerCase();
              if (['script', 'style', 'noscript', 'textarea', 'input', 'select', 'option', 'template', 'svg', 'canvas'].includes(tag)) {
                return NodeFilter.FILTER_REJECT;
              }
              const style = getComputedStyle(parent);
              if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
                return NodeFilter.FILTER_REJECT;
              }
              return NodeFilter.FILTER_ACCEPT;
            }
          });
          let node;
          while ((node = walker.nextNode())) textNodes.push(node);

          const matches = [];
          let total = 0;
          for (const textNode of textNodes) {
            const content = textNode.textContent || '';
            const lower = content.toLowerCase();
            const indices = [];
            let searchFrom = 0;
            while (true) {
              const idx = lower.indexOf(needle, searchFrom);
              if (idx === -1) break;
              indices.push(idx);
              searchFrom = idx + needle.length;
            }
            if (indices.length === 0) continue;
            total += indices.length;
            if (matches.length < 50) {
              const snippetStart = Math.max(0, indices[0] - 40);
              matches.push({
                tag: textNode.parentElement ? textNode.parentElement.tagName.toLowerCase() : '',
                text: content.trim().slice(0, 160),
                snippet: content.slice(snippetStart, snippetStart + 120).trim(),
                occurrences: indices.length
              });
            }
            if (!${shouldHighlight}) continue;
            // Wrap from the end so earlier offsets stay valid in this text node.
            for (let i = indices.length - 1; i >= 0; i--) {
              try {
                const range = document.createRange();
                range.setStart(textNode, indices[i]);
                range.setEnd(textNode, indices[i] + needle.length);
                const mark = document.createElement('mark');
                mark.setAttribute('data-ariadne-find', '1');
                mark.style.cssText = 'background: rgba(250, 204, 21, 0.55); color: inherit; padding: 0; border-radius: 2px;';
                range.surroundContents(mark);
              } catch (e) {
                // Node may have been altered by a page script between passes.
              }
            }
          }

          const firstMark = document.querySelector('mark[data-ariadne-find]');
          if (firstMark) {
            try { firstMark.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
            window.__ariadneFindTimer = setTimeout(() => {
              document.querySelectorAll('mark[data-ariadne-find]').forEach((mark) => {
                const parent = mark.parentNode;
                if (!parent) return;
                while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
                parent.removeChild(mark);
                if (parent.normalize) parent.normalize();
              });
              window.__ariadneFindTimer = 0;
            }, 15000);
          }
          return { count: total, highlighted: ${shouldHighlight} ? total : 0, matches: matches.slice(0, 50) };
          `
        );
        const data = output as { __error?: string; count?: number; highlighted?: number; matches?: unknown[] };
        if (data && data.__error) return { success: false, error: data.__error };
        return { success: true, result: data };
      }

      case 'highlight': {
        const selector = String(args.selector ?? '');
        if (!selector) return { success: false, error: 'Selector required' };
        const color = String(args.color ?? 'rgba(66,133,244,0.3)');
        const label = args.label ? String(args.label) : '';
        const duration = args.duration === undefined ? 5000 : Math.max(0, Number(args.duration) || 0);
        const output = await runScript(
          wc,
          `
          const selector = ${JSON.stringify(selector)};
          const color = ${JSON.stringify(color)};
          const label = ${JSON.stringify(label)};
          const duration = ${duration};
          if (window.__ariadneHighlightCleanup) {
            try { window.__ariadneHighlightCleanup(); } catch (e) {}
            window.__ariadneHighlightCleanup = null;
          }
          document.querySelectorAll('[data-ariadne-highlight], [data-ariadne-highlight-layer]').forEach((node) => node.remove());
          let found = [];
          try { found = Array.from(document.querySelectorAll(selector)); } catch (e) { return { __error: 'Invalid selector: ' + selector }; }
          if (found.length === 0) return { highlighted: 0, note: 'No elements matched selector' };
          const els = found.slice(0, 50);
          const firstRect = els[0].getBoundingClientRect();
          if (firstRect.top < 0 || firstRect.bottom > innerHeight || firstRect.left < 0 || firstRect.right > innerWidth) {
            try { els[0].scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
          }
          const root = document.createElement('div');
          root.setAttribute('data-ariadne-highlight-layer', '1');
          root.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483646;overflow:hidden;';
          document.documentElement.appendChild(root);
          const boxes = els.map((el) => {
            const box = document.createElement('div');
            box.setAttribute('data-ariadne-highlight', '1');
            box.style.cssText = [
              'position:fixed',
              'pointer-events:none',
              'box-sizing:border-box',
              'display:none',
              'z-index:2147483647',
              'background:' + color,
              'outline:2px solid rgba(66,133,244,0.9)',
              'border-radius:4px'
            ].join(';');
            if (label) box.title = label;
            root.appendChild(box);
            return box;
          });
          let badge = null;
          if (label) {
            badge = document.createElement('div');
            badge.setAttribute('data-ariadne-highlight', '1');
            badge.textContent = label;
            badge.style.cssText = [
              'position:fixed',
              'pointer-events:none',
              'display:none',
              'z-index:2147483647',
              'background:#1d4ed8',
              'color:#fff',
              'font:600 11px/1.4 system-ui,-apple-system,sans-serif',
              'padding:2px 7px',
              'border-radius:4px',
              'white-space:nowrap',
              'box-shadow:0 2px 8px rgba(0,0,0,.25)'
            ].join(';');
            root.appendChild(badge);
          }
          let raf = 0;
          let timer = 0;
          const place = () => {
            raf = 0;
            els.forEach((el, i) => {
              const box = boxes[i];
              if (!box) return;
              if (!el.isConnected) { box.style.display = 'none'; return; }
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) {
                box.style.display = 'none';
                if (badge && i === 0) badge.style.display = 'none';
                return;
              }
              box.style.display = 'block';
              box.style.left = r.left + 'px';
              box.style.top = r.top + 'px';
              box.style.width = r.width + 'px';
              box.style.height = r.height + 'px';
              if (badge && i === 0) {
                badge.style.display = 'block';
                const left = Math.max(4, Math.min(r.left, innerWidth - 160));
                badge.style.left = left + 'px';
                badge.style.top = (r.top > 24 ? r.top - 22 : r.bottom + 4) + 'px';
              }
            });
          };
          const schedule = () => { if (!raf) raf = requestAnimationFrame(place); };
          const cleanup = () => {
            window.removeEventListener('scroll', schedule, true);
            window.removeEventListener('resize', schedule);
            try { resizeObserver.disconnect(); } catch (e) {}
            if (raf) cancelAnimationFrame(raf);
            if (timer) clearTimeout(timer);
            try { root.remove(); } catch (e) {}
            if (window.__ariadneHighlightCleanup === cleanup) window.__ariadneHighlightCleanup = null;
          };
          window.addEventListener('scroll', schedule, true);
          window.addEventListener('resize', schedule);
          const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : { observe() {}, disconnect() {} };
          els.forEach((el) => { try { resizeObserver.observe(el); } catch (e) {} });
          window.__ariadneHighlightCleanup = cleanup;
          place();
          if (duration > 0) timer = setTimeout(cleanup, duration);
          return {
            highlighted: els.length,
            duration,
            targets: els.slice(0, 5).map((el) => el.id ? '#' + el.id : el.tagName.toLowerCase())
          };
          `
        );
        const data = output as { __error?: string; highlighted?: number; note?: string };
        if (data && data.__error) return { success: false, error: data.__error };
        return { success: true, result: data };
      }

      case 'retrieve': {
        if (!context.ragContext) {
          return { success: false, error: 'RAG context retrieval is not available in this session' };
        }
        const query = String(args.query ?? '').trim();
        if (!query) return { success: false, error: 'Query is required for retrieve' };
        const maxChunks = Number(args.maxChunks) || 8;
        const tabIds = Array.isArray(args.tabIds) ? args.tabIds.map((id) => String(id)) : undefined;
        const minScore = Number(args.minScore);
        try {
          const result = await context.ragContext(query, { maxChunks, tabIds, minScore: isFinite(minScore) ? minScore : undefined });
          return {
            success: true,
            result: {
              query,
              context: result.context,
              sources: result.sources,
              totalChunks: result.totalChunks,
            },
          };
        } catch (error) {
          return { success: false, error: describeError(error) };
        }
      }

      case 'extract': {
        const targetTabId = args.tabId ? String(args.tabId) : currentTabId(context);
        const targetWc = getContents(context, targetTabId);
        if (targetWc) {
          const blocked = await challengeGuard(context, targetWc, targetTabId);
          if (blocked) return blocked;
        }
        const result = await extractPage(
          context,
          args.selector ? String(args.selector) : undefined,
          Number(args.maxChars) || 6000,
          args.tabId ? String(args.tabId) : undefined
        );
        // Keep the agent's RAG store in sync with the pages it actually reads.
        // Full-page extractions are indexed; selector-only reads are not.
        if (result.success && !args.selector && context.ingestTab) {
          try {
            await context.ingestTab(targetTabId);
          } catch {
            // Retrieval will retry ingestion on its next cold-cache query.
          }
        }
        return result;
      }

      case 'screenshot': {
        const selector = args.selector ? String(args.selector) : '';
        let rect: Electron.Rectangle | undefined;
        if (selector) {
          const bounds = (await runScript(
            wc,
            `
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { __error: 'Element not found' };
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
            `
          )) as { __error?: string; x: number; y: number; width: number; height: number };
          if (bounds && bounds.__error) return { success: false, error: bounds.__error };
          rect = { x: bounds.x, y: bounds.y, width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) };
        }
        const image = await capturePageWithFallback(wc, rect);
        const png = image.toPNG();
        const dir = path.join(app.getPath('userData'), 'agent-screenshots');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `shot-${Date.now()}.png`);
        fs.writeFileSync(file, png);
        return {
          success: true,
          result: {
            path: file,
            width: image.getSize().width,
            height: image.getSize().height,
            selector: selector || undefined,
            dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          },
        };
      }

      case 'select': {
        const selector = String(args.selector ?? '');
        if (!selector) return { success: false, error: 'Selector required' };
        if (args.value === undefined && args.label === undefined && args.index === undefined) {
          return { success: false, error: 'Provide a value, label or index to choose an option' };
        }
        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const output = await runScript(
          wc,
          `
          let el = null;
          try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return { __error: 'Invalid selector: ' + ${JSON.stringify(selector)} }; }
          if (!el || el.tagName !== 'SELECT') return { __error: 'Select element not found: ' + ${JSON.stringify(selector)} };
          const options = Array.from(el.options);
          let targetIndex = -1;
          const wantedValue = ${JSON.stringify(args.value)};
          const wantedLabel = ${JSON.stringify(args.label)};
          const wantedIndex = ${args.index === undefined ? 'undefined' : Number(args.index)};
          if (wantedValue !== undefined) {
            targetIndex = options.findIndex((o) => o.value === String(wantedValue));
          } else if (wantedLabel !== undefined) {
            const needle = String(wantedLabel).trim().toLowerCase();
            targetIndex = options.findIndex((o) => (o.text || '').trim().toLowerCase() === needle);
            if (targetIndex < 0) targetIndex = options.findIndex((o) => (o.text || '').trim().toLowerCase().includes(needle));
            if (targetIndex < 0) targetIndex = options.findIndex((o) => o.value.trim().toLowerCase() === needle || o.value.trim().toLowerCase().includes(needle));
          } else if (wantedIndex !== undefined) {
            targetIndex = Number(wantedIndex);
          }
          if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= options.length) {
            return { __error: 'No matching option found. Available options: ' + options.slice(0, 20).map((o) => o.text.trim()).join(' | ').slice(0, 500) };
          }
          el.focus();
          if (el.selectedIndex !== targetIndex) el.selectedIndex = targetIndex;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          const selected = options[targetIndex];
          return { selected: true, value: selected.value, label: selected.text, index: targetIndex };
          `
        );
        const data = output as { __error?: string; selected?: boolean; value?: string; label?: string; index?: number };
        if (data && data.__error) return { success: false, error: data.__error };
        await sleep(300);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'check': {
        const selector = String(args.selector ?? '');
        if (!selector) return { success: false, error: 'Selector required' };
        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const output = await runScript(
          wc,
          `
          let el = null;
          try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return { __error: 'Invalid selector: ' + ${JSON.stringify(selector)} }; }
          if (!el) {
            const label = Array.from(document.querySelectorAll('label')).find((node) => node.innerText.trim().toLowerCase() === ${JSON.stringify(selector)}.trim().toLowerCase());
            if (label && label.control) el = label.control;
          }
          if (!el) return { __error: 'Element not found: ' + ${JSON.stringify(selector)} };
          if (el.tagName !== 'INPUT' || !['checkbox', 'radio'].includes((el.type || '').toLowerCase())) {
            return { __error: 'Element is not a checkbox or radio' };
          }
          if (el.disabled) return { __error: 'Element is disabled' };
          el.scrollIntoView({ block: 'center' });
          if (!el.checked) el.click();
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { checked: el.checked, tag: el.tagName, type: el.type, name: el.name || undefined, value: el.value || undefined };
          `
        );
        const data = output as { __error?: string; checked?: boolean; tag?: string; type?: string };
        if (data && data.__error) return { success: false, error: data.__error };
        await sleep(300);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'uncheck': {
        const selector = String(args.selector ?? '');
        if (!selector) return { success: false, error: 'Selector required' };
        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const output = await runScript(
          wc,
          `
          let el = null;
          try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return { __error: 'Invalid selector: ' + ${JSON.stringify(selector)} }; }
          if (!el) return { __error: 'Element not found: ' + ${JSON.stringify(selector)} };
          if (el.tagName !== 'INPUT' || (el.type || '').toLowerCase() !== 'checkbox') return { __error: 'Element is not a checkbox' };
          if (el.disabled) return { __error: 'Element is disabled' };
          el.scrollIntoView({ block: 'center' });
          if (el.checked) el.click();
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { unchecked: true, checked: el.checked };
          `
        );
        const data = output as { __error?: string; unchecked?: boolean; checked?: boolean };
        if (data && data.__error) return { success: false, error: data.__error };
        await sleep(300);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'submit': {
        const selector = String(args.selector ?? '');
        if (!selector) return { success: false, error: 'Selector required' };
        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const guard = await loginGuard(wc, selector);
        const loginDetails = guard?.blocked
          ? {
              reason: guard.reason || 'This is a login or account form. Sign in directly in the browser window, then resume.',
              label: guard.label || 'Sign-in form',
              kind: guard.kind || 'login',
              selector: guard.selector || selector,
              rect: guard.rect,
            }
          : await loginPageGuard(wc, 'submit').then((blocked) =>
              blocked
                ? { reason: blocked.reason, label: blocked.label, kind: 'login', selector: blocked.selector, rect: blocked.rect }
                : null
            );
        if (loginDetails) {
          await highlightChallenge(wc, loginDetails.selector, loginDetails.label);
          return handoffToUser(context, wc, {
            kind: loginDetails.kind,
            label: loginDetails.label,
            reason: loginDetails.reason,
            selector: loginDetails.selector,
            rect: loginDetails.rect,
            tabId: currentTabId(context),
            url: pageUrl(wc),
          });
        }

        const output = await runScript(
          wc,
          `
          let el = null;
          try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return { __error: 'Invalid selector: ' + ${JSON.stringify(selector)} }; }
          if (!el) return { __error: 'Element not found: ' + ${JSON.stringify(selector)} };
          const form = el.tagName === 'FORM' ? el : el.closest('form');
          if (!form) return { __error: 'No form found for element' };
          if (typeof form.requestSubmit === 'function') {
            form.requestSubmit();
          } else if (typeof form.submit === 'function') {
            form.submit();
          } else {
            return { __error: 'Form cannot be submitted' };
          }
          return { submitted: true, formAction: form.action, formMethod: form.method };
          `
        );
        const data = output as { __error?: string; submitted?: boolean; formAction?: string; formMethod?: string };
        if (data && data.__error) return { success: false, error: data.__error };
        await sleep(800);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return { success: true, result: { ...data, url: wc.getURL() } };
      }

      case 'fileUpload': {
        const selector = String(args.selector ?? '');
        const files = Array.isArray(args.files) ? args.files.map((file) => String(file)).filter(Boolean) : [];
        if (!selector || files.length === 0) return { success: false, error: 'Selector and files required' };
        const resolvedFiles = files.map((file) => path.resolve(file));
        const missing = resolvedFiles.filter((file) => !fs.existsSync(file));
        if (missing.length > 0) {
          return { success: false, error: `File not found: ${missing.join(', ')}` };
        }
        const preChallenge = await challengeGuard(context, wc);
        if (preChallenge) return preChallenge;

        const probe = await runScript(
          wc,
          `
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el || el.tagName !== 'INPUT' || el.type !== 'file') return { __error: 'File input not found: ' + ${JSON.stringify(selector)} };
          return { ok: true, multiple: el.multiple };
          `
        );
        const probeData = probe as { __error?: string; ok?: boolean; multiple?: boolean };
        if (probeData && probeData.__error) return { success: false, error: probeData.__error };
        if (probeData?.multiple === false && resolvedFiles.length > 1) {
          return { success: false, error: 'This file input accepts only one file' };
        }

        // The page cannot assign input.files for security reasons. Chromium's
        // DevTools protocol is the supported way to set real local files.
        const debuggerClient = wc.debugger;
        const alreadyAttached = debuggerClient.isAttached();
        try {
          if (!alreadyAttached) debuggerClient.attach('1.3');
          const document = (await debuggerClient.sendCommand('DOM.getDocument', { depth: -1 })) as {
            root: { nodeId: number };
          };
          const match = (await debuggerClient.sendCommand('DOM.querySelector', {
            nodeId: document.root.nodeId,
            selector,
          })) as { nodeId?: number };
          if (!match?.nodeId) return { success: false, error: `File input not found: ${selector}` };
          await debuggerClient.sendCommand('DOM.setFileInputFiles', {
            nodeId: match.nodeId,
            files: resolvedFiles,
          });
        } catch (error) {
          return { success: false, error: `Could not set files: ${String(error)}` };
        } finally {
          if (!alreadyAttached && debuggerClient.isAttached()) {
            try {
              debuggerClient.detach();
            } catch {
              /* the tab may have navigated while the debugger was attached */
            }
          }
        }

        const verified = await runScript(
          wc,
          `
          const el = document.querySelector(${JSON.stringify(selector)});
          const names = el && el.files ? Array.from(el.files).map((file) => file.name) : [];
          return { count: names.length, names };
          `
        );
        const data = verified as { count?: number; names?: string[] };
        await sleep(500);
        const postChallenge = await challengeGuard(context, wc);
        if (postChallenge) return postChallenge;
        return {
          success: true,
          result: {
            uploaded: true,
            files: data?.names || resolvedFiles.map((file) => path.basename(file)),
            count: data?.count ?? resolvedFiles.length,
            url: wc.getURL(),
          },
        };
      }

      case 'wait': {
        const condition = String(args.condition ?? 'timeout');
        const timeout = Math.min(Number(args.timeout) || 10000, 60000);
        if (condition === 'element') {
          const selector = String(args.selector ?? '');
          if (!selector) return { success: false, error: 'Selector required for element wait' };
          const started = Date.now();
          while (Date.now() - started < timeout) {
            const found = await runScript(wc, `return Boolean(document.querySelector(${JSON.stringify(selector)}));`);
            if (found === true) return { success: true, result: { found: true, waitedMs: Date.now() - started } };
            await sleep(250);
          }
          return { success: false, error: `Element ${selector} not found within ${timeout}ms` };
        }
        if (condition === 'navigation') {
          await withTimeout(
            new Promise<void>((resolve) => {
              const done = () => resolve();
              wc.once('did-finish-load', done);
              setTimeout(done, timeout);
            }),
            timeout + 1000,
            'Navigation wait'
          );
          return { success: true, result: { url: wc.getURL() } };
        }
        const waitMs = condition === 'networkIdle' ? Math.min(timeout, 1500) : timeout;
        await sleep(waitMs);
        return { success: true, result: { waitedMs: waitMs } };
      }

      default:
        return { success: false, error: `Unknown tool: ${toolName}` };
    }
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

