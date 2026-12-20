import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChangeIntent, ChangeSession, ReviewDecision, SessionEvent, SessionEventType } from './types.js';

export const RATEL_DIR = '.ratel';

function newId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

/** JSON-file session store at <project>/.ratel/sessions. */
export class SessionStore {
  readonly dir: string;

  constructor(readonly projectRoot: string) {
    this.dir = path.join(projectRoot, RATEL_DIR, 'sessions');
  }

  /** Creates the sessions folder (and its .gitignore) if needed. */
  async ensureDir(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    // Keep Ratel data out of the user's repository without touching their .gitignore.
    const ignore = path.join(this.projectRoot, RATEL_DIR, '.gitignore');
    await fs.writeFile(ignore, '*\n', { flag: 'wx' }).catch(() => undefined);
  }

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid session id: ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  async create(init: { base: string | null; intent?: ChangeIntent }): Promise<ChangeSession> {
    await this.ensureDir();
    const now = new Date().toISOString();
    const session: ChangeSession = {
      id: newId(),
      projectRoot: this.projectRoot,
      startedAt: now,
      base: init.base,
      ...(init.intent ? { intent: init.intent } : {}),
      events: [{ at: now, type: 'session.started', data: { base: init.base } }],
    };
    if (init.intent) session.events.push({ at: now, type: 'intent.set', data: { ...init.intent } });
    await this.save(session);
    return session;
  }

  async save(session: ChangeSession): Promise<void> {
    await this.ensureDir();
    const target = this.file(session.id);
    const tmp = `${target}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(session, null, 2));
    await fs.rename(tmp, target);
  }

  async get(id: string): Promise<ChangeSession | undefined> {
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as ChangeSession;
    } catch {
      return undefined;
    }
  }

  async list(): Promise<ChangeSession[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const sessions = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => this.get(n.slice(0, -5))));
    return sessions.filter((s): s is ChangeSession => !!s).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
}

export function pushEvent(session: ChangeSession, type: SessionEventType, data?: Record<string, unknown>): SessionEvent {
  const event: SessionEvent = { at: new Date().toISOString(), type, ...(data ? { data } : {}) };
  session.events.push(event);
  return event;
}

/**
 * Review decisions (approve / reject) at <project>/.ratel/decisions.json.
 * A decision applies to one exact change set, identified by the report fingerprint:
 * any later edit produces a new fingerprint and needs a new decision.
 */
export class DecisionStore {
  readonly file: string;
  private static readonly LIMIT = 500;

  constructor(private readonly sessions: SessionStore) {
    this.file = path.join(sessions.projectRoot, RATEL_DIR, 'decisions.json');
  }

  async list(): Promise<ReviewDecision[]> {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown;
      return Array.isArray(data) ? (data as ReviewDecision[]) : [];
    } catch {
      return [];
    }
  }

  async add(input: Omit<ReviewDecision, 'id' | 'at'>): Promise<ReviewDecision> {
    await this.sessions.ensureDir();
    const decision: ReviewDecision = { id: newId(), at: new Date().toISOString(), ...input };
    const all = [decision, ...(await this.list())].slice(0, DecisionStore.LIMIT);
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(all, null, 2));
    await fs.rename(tmp, this.file);
    return decision;
  }
}
