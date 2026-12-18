import * as path from 'path';
import * as fs from 'fs';
import { app } from 'electron';
import { ChatMessage, ToolCall } from './types';
import type { AgentPlanItem } from '../../shared/agent';
import { log } from '../safe-logger';

const AGENT_STATE_FILE = 'agent-state.json';

export interface AgentStep {
  type: 'plan' | 'execute' | 'observe';
  content: string;
  plan?: AgentPlanItem[];
  timestamp: number;
}

export interface AgentToolCall {
  toolCall: ToolCall;
  result: { success: boolean; result?: unknown; error?: string; denied?: boolean };
  timestamp: number;
}

export interface AgentSession {
  id: string;
  modelId: string;
  request: string;
  messages: ChatMessage[];
  steps: AgentStep[];
  toolCalls: AgentToolCall[];
  createdAt: number;
  updatedAt: number;
  status: 'running' | 'completed' | 'failed' | 'paused';
  currentStep: number;
  maxSteps: number;
  tabId: string;
  windowId: number;
}

interface StoredAgentState {
  sessions: AgentSession[];
  lastSessionId: string | null;
}

export class AgentStateManager {
  private state: StoredAgentState = { sessions: [], lastSessionId: null };
  private initialized = false;

  private getStatePath(): string {
    return path.join(app.getPath('userData'), AGENT_STATE_FILE);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    const statePath = this.getStatePath();
    if (fs.existsSync(statePath)) {
      try {
        const data = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
        this.state = { sessions: data.sessions || [], lastSessionId: data.lastSessionId || null };
        // Clean old sessions (keep last 50)
        if (this.state.sessions.length > 50) {
          this.state.sessions = this.state.sessions.slice(-50);
        }
      } catch (e) {
        log.warn('[AgentState] Failed to load state:', e);
      }
    }
    this.initialized = true;
  }

  private async save(): Promise<void> {
    const statePath = this.getStatePath();
    try {
      fs.writeFileSync(statePath, JSON.stringify(this.state, null, 2));
    } catch (e) {
      log.error('[AgentState] Failed to save state:', e);
    }
  }

  createSession(
    modelId: string,
    request: string,
    messages: ChatMessage[],
    maxSteps: number,
    tabId: string,
    windowId: number
  ): AgentSession {
    const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const session: AgentSession = {
      id,
      modelId,
      request,
      messages: [...messages],
      steps: [],
      toolCalls: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'running',
      currentStep: 0,
      maxSteps,
      tabId,
      windowId,
    };
    this.state.sessions.push(session);
    this.state.lastSessionId = id;
    this.save().catch(log.error);
    return session;
  }

  updateSession(
    id: string,
    updates: Partial<Pick<AgentSession, 'messages' | 'steps' | 'toolCalls' | 'currentStep' | 'status' | 'updatedAt'>>
  ): AgentSession | null {
    const session = this.state.sessions.find(s => s.id === id);
    if (!session) return null;
    Object.assign(session, updates, { updatedAt: Date.now() });
    this.save().catch(log.error);
    return session;
  }

  addStep(sessionId: string, step: AgentStep): void {
    const session = this.state.sessions.find(s => s.id === sessionId);
    if (session) {
      session.steps.push(step);
      session.currentStep = step.timestamp ? Math.max(session.currentStep, 1) : session.currentStep;
      session.updatedAt = Date.now();
      this.save().catch(log.error);
    }
  }

  addToolCall(sessionId: string, toolCall: AgentToolCall): void {
    const session = this.state.sessions.find(s => s.id === sessionId);
    if (session) {
      session.toolCalls.push(toolCall);
      session.updatedAt = Date.now();
      this.save().catch(log.error);
    }
  }

  getSession(id: string): AgentSession | undefined {
    return this.state.sessions.find(s => s.id === id);
  }

  getLastSession(): AgentSession | undefined {
    if (!this.state.lastSessionId) return undefined;
    return this.state.sessions.find(s => s.id === this.state.lastSessionId);
  }

  getSessionsForTab(tabId: string): AgentSession[] {
    return this.state.sessions.filter(s => s.tabId === tabId && s.windowId !== undefined);
  }

  completeSession(id: string, status: 'completed' | 'failed' = 'completed'): void {
    const session = this.state.sessions.find(s => s.id === id);
    if (session) {
      session.status = status;
      session.updatedAt = Date.now();
      this.save().catch(log.error);
    }
  }

  pauseSession(id: string): void {
    const session = this.state.sessions.find(s => s.id === id);
    if (session) {
      session.status = 'paused';
      session.updatedAt = Date.now();
      this.save().catch(log.error);
    }
  }

  resumeSession(id: string): AgentSession | null {
    const session = this.state.sessions.find(s => s.id === id);
    if (session) {
      session.status = 'running';
      session.updatedAt = Date.now();
      this.save().catch(log.error);
      return session;
    }
    return null;
  }

  deleteSession(id: string): void {
    this.state.sessions = this.state.sessions.filter(s => s.id !== id);
    if (this.state.lastSessionId === id) {
      this.state.lastSessionId = this.state.sessions[this.state.sessions.length - 1]?.id || null;
    }
    this.save().catch(log.error);
  }

  clearAll(): void {
    this.state.sessions = [];
    this.state.lastSessionId = null;
    this.save().catch(log.error);
  }
}

export const agentStateManager = new AgentStateManager();