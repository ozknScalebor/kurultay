/**
 * The desktop service with a bundled agent stand-in: KURULTAY_TEST_AGENT points at the scripted ACP
 * agent (test/scripted-acp-agent.ts), which talks to Kurultay's gateway like a real agent does; the
 * gateway's model is a mock whose `script` decides what the "model" says at each step – text, or one
 * of the test agent's tools (write_file, run_command, todo, ask_user).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPUTER_NOTE, ENCODING_NOTE, GUIDANCE_HEAD, HELPER_NOTE, LANGUAGE_NOTE, platformNote, skillsNote } from '../src/agents/guidance.js';
import { kurultayHome, stateDirFor } from '../src/config.js';
import { DesktopService, type SessionData } from '../src/desktop/service.js';
import type { WorkLogSnapshot } from '../src/desktop/worklog.js';
import { startMockServer, type MockModel, type MockReply, type MockRequest, type MockServerHandle } from '../src/mock/server.js';
import { TEST_NUMBER, TEST_PICTURE } from '../src/probe/test-picture.js';
import { tmpProject } from './helpers.js';

export const TEST_AGENT = fileURLToPath(new URL('./scripted-acp-agent.js', import.meta.url));

export type Session = SessionData & { running: boolean; turns: Array<SessionData['turns'][number] & { log: WorkLogSnapshot }> };
/** what the model says: step = tool results so far in this turn, last = the last tool result, user = the turn's message */
export type Script = (o: { step: number; last: string; user: string; req: MockRequest; turnMessages: number }) => MockReply | undefined;

export const write = (path: string, content: string): MockReply => ({ toolCall: { name: 'write_file', args: { path, content } } });
export const runCmd = (command: string): MockReply => ({ toolCall: { name: 'run_command', args: { command } } });
export const todo = (items: Array<{ content: string; status: string }>): MockReply => ({ toolCall: { name: 'todo', args: { items } } });
export const askUser = (question: string): MockReply => ({ toolCall: { name: 'ask_user', args: { question } } });
export const say = (content: string): MockReply => ({ content });
export const nodeCmd = (js: string) => `node -e "${js.replace(/"/g, '\\"')}"`;

/** what a new agent session of a project hears first in these tests (the kit says the agents run on Linux), before the person's message */
export const told = (root: string) => `${GUIDANCE_HEAD}\n\n${platformNote('linux')}\n\n${LANGUAGE_NOTE}\n\n${ENCODING_NOTE}\n\n${HELPER_NOTE}\n\n${COMPUTER_NOTE}\n\n${skillsNote(join(stateDirFor(root), 'skills'), join(kurultayHome(), 'skills'))}\n\n`;

export async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const git = (root: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export interface DesktopAgentKit {
  mock: MockServerHandle;
  /** the models of its server, to change while it runs (`images`: started anew with what the model needs to see) */
  models: MockModel[];
  home: string;
  /** what the model does; replace per test */
  script: Script;
  /** every user message the model saw at the start of a turn (the history the agent sent) */
  turns: MockRequest[];
  service(opts?: ConstructorParameters<typeof DesktopService>[0]): DesktopService;
  project(files: Record<string, string>, opts?: { git?: boolean }): string;
  session(svc: DesktopService, id: string): Promise<Session>;
  ended(svc: DesktopService, id: string, ms?: number): Promise<Session>;
  close(): Promise<void>;
}

/** call once per test file, before anything reads KURULTAY_HOME */
export async function desktopAgentKit(prefix: string, given: Array<string | { id: string; ctx: number; /** it sees pictures, or how its server refuses them (mock/server.ts) */ images?: MockModel['images'] }> = ['m1']): Promise<DesktopAgentKit> {
  const models = given.map((m) => (typeof m === 'string' ? m : m.id));
  const sees = (id: string): MockModel['images'] => given.flatMap((m) => (typeof m !== 'string' && m.id === id ? [m.images] : []))[0] ?? false;
  const ctxOf = (id: string): number => given.map((m) => (typeof m === 'string' ? { id: m, ctx: 65_536 } : m)).find((m) => m.id === id)!.ctx;
  const home = tmpProject({}, { prefix: `${prefix}-home-` });
  process.env.KURULTAY_HOME = home;
  process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
  const kit: DesktopAgentKit = {
    home,
    script: () => undefined,
    models: [],
    turns: [],
    mock: undefined as unknown as MockServerHandle,
    service: (opts) => {
      const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, agentPlatform: 'linux', ...opts });
      svcs.push(s);
      return s;
    },
    project: (files, opts = { git: true }) => {
      const root = tmpProject(files, { prefix: `${prefix}-` });
      if (opts.git !== false) {
        git(root, 'init', '-q');
        git(root, 'add', '-A');
        git(root, 'commit', '-qm', 'init', '--allow-empty');
      }
      return root;
    },
    session: async (svc, id) => (await svc.call('sessions.get', { id })) as Session,
    ended: async (svc, id, ms = 60_000) => until(async () => {
      const s = (await svc.call('sessions.get', { id })) as Session;
      return !s.running ? s : undefined;
    }, ms, 'the end of the turn'),
    close: async () => {
      await Promise.all(svcs.map((s) => s.dispose().catch(() => undefined)));
      await kit.mock?.close();
    },
  };
  const svcs: DesktopService[] = [];
  kit.models = models.map((id) => ({
    id, quality: 'good' as const, tools: true, ctx: ctxOf(id), images: sees(id),
    handler: (req: MockRequest) => {
      // the model test's picture: read by a model that sees, whatever the script says
      if (req.images.at(-1) === TEST_PICTURE) return say(TEST_NUMBER);
      const msgs = req.messages;
      const lastUserAt = msgs.map((m) => m.role).lastIndexOf('user');
      const turn = msgs.slice(lastUserAt + 1);
      const step = turn.filter((m) => m.role === 'tool').length;
      if (step === 0) kit.turns.push(req);
      const last = String([...turn].reverse().find((m) => m.role === 'tool')?.content ?? '');
      const user = String(msgs[lastUserAt]?.content ?? '');
      return kit.script({ step, last, user, req, turnMessages: turn.length }) ?? say('Done.');
    },
  }));
  kit.mock = await startMockServer(kit.models);
  mkdirSync(home, { recursive: true });
  // a window given is known to Kurultay too (as the quick test of the models finds it)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'e', baseUrl: kit.mock.url, apiKey: 'REAL', models: given.map((m) => (typeof m === 'string' ? m : { id: m.id, contextWindow: m.ctx })) }], skills: { includeUser: false } }, null, 2));
  return kit;
}

/**
 * What the test agent says when a review asks it to look again (the places that use a change, its own findings): every
 * place is fine, every finding is right – a test that needs another answer gives it before this is asked.
 */
export function secondLook(brief: string): MockReply | undefined {
  const ids = (after: RegExp) => (after.exec(brief)?.[1] ?? '').match(/[UF]\d+/g) ?? [];
  const json = (v: unknown): MockReply => ({ content: `\`\`\`json\n${JSON.stringify(v)}\n\`\`\`` });
  if (brief.startsWith('You check the findings of a code review')) return json({ findings: ids(/Answer for every finding \(([^)]*)\)/).map((id) => ({ id, verdict: 'right' })) });
  if (brief.startsWith('You check the places in a project')) return json({ places: ids(/Answer for every place \(([^)]*)\)/).map((id) => ({ id, answer: 'fine' })) });
  return undefined;
}

/**
 * A review by the test agent: the scripts of the review tests speak the reviewer's words –
 * review_comment {…} for a finding, finish {summary} for the closing word – and this turns them
 * into what the test agent does: the review_comment tool of Kurultay's MCP server (the agent names
 * it kurultay_review_comment), and a last message. Returns undefined for a request that is not a
 * review's (`marker` is a phrase of the review's instructions).
 */
export function reviewerTurn(r: MockRequest, marker: RegExp, script: (step: number, r: MockRequest) => MockReply | undefined, onBrief?: (brief: string) => void): MockReply | undefined {
  if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
  const at = r.messages.map((m) => m.role).lastIndexOf('user');
  const brief = String(r.messages[at]?.content ?? '');
  const looked = secondLook(brief);
  if (looked) return looked;
  // a later message of the same review (Kurultay asks again): the script sees it in the request
  if (!marker.test(brief) && !r.messages.some((m) => m.role === 'user' && marker.test(String(m.content ?? '')))) return undefined;
  const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
  if (step === 0 && marker.test(brief)) onBrief?.(brief);
  const reply = script(step, r);
  const tc = reply && 'toolCall' in reply ? reply.toolCall : undefined;
  if (!reply || !tc) return reply ?? { content: '' };
  // what else the reply says (when to answer: after, delayMs) stays
  const { toolCall: _drop, ...rest } = reply as MockReply & { toolCall?: unknown };
  if (tc.name === 'finish') return { ...rest, content: String(tc.args.summary ?? '') } as MockReply;
  if (tc.name === 'review_comment') return { ...rest, content: '', toolCall: { ...tc, name: 'kurultay_review_comment' } } as MockReply;
  return reply;
}
