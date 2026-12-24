/**
 * Shared steps of the Jira scenarios (test/jira): a Jira issue taken from start to merge request the way a developer
 * does it in the app – Run's window, the conversation, the Git panel beside it, the Changes window, Create merge
 * request – through the same calls the window makes. The models, Jira and GitLab are stand-ins (test/jira-modes-kit);
 * the git repositories, work trees, commits and pushes are real.
 */
import assert from 'node:assert/strict';
import type { MockReply } from '../../src/mock/server.js';
import { bare, git, session, svc, until, view } from '../jira-modes-kit.js';

export const write = (path: string, content: string): MockReply => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
export const say = (content: string): MockReply => ({ content });
export const runCmd = (command: string): MockReply => ({ content: '', toolCall: { name: 'run_command', args: { command } } });
/** a node one-liner as a command (single quotes inside: the same on bash and cmd) */
export const nodeCmd = (js: string) => `node -e "${js}"`;
export const fromServer = (repo: string, target: string) => ({ kind: 'git', repo, target });

/** the conversation's turn n has ended (its result is there) */
export const turnsDone = (sid: string, n: number) =>
  until(async () => {
    const x = await session(sid);
    return !x.running && x.turns.length === n && x.turns[n - 1].result ? x : undefined;
  }, 60_000, `turn ${n}`).catch(async (e) => {
    const x = await session(sid);
    throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 60)} → ${t.result?.status}${t.result?.error ? ` (${t.result.error})` : ''}`).join(' | ')}`);
  });

/** a work's model does not answer: the person picks another one in the question on its screen (`read`: the screen's data) */
export async function goOnWith(run: string, read: () => Promise<unknown>, model: string): Promise<void> {
  const q = await until(async () => ((await read()) as { stuck?: { others: Array<{ key: string; name: string }> } }).stuck, 30_000, `the question about the model of ${run}`);
  await svc.call('models.answer', { run, model: q.others.find((o) => o.name === model)!.key });
}

/** the issue's conversation, once it is there */
export const conversationOf = (key: string) => until(async () => (await view(key)).session, 60_000, `the conversation of ${key}`);

/** what the server's branch has against its target: commit subjects (newest first), bodies and files */
export const onServer = (branch: string, target: string) => ({
  commits: git(bare, 'log', '--format=%s', `${target}..${branch}`).split('\n').filter(Boolean),
  bodies: git(bare, 'log', '--format=%B%x00', `${target}..${branch}`).split('\0').map((b) => b.trim()).filter(Boolean),
  files: git(bare, 'diff', '--name-only', `${target}...${branch}`).split('\n').filter(Boolean).sort(),
});

/** the Git panel beside the conversation (its Git tab): the work tree's status as the panel reads it */
export type PanelStatus = { branch?: string; files: Array<{ path: string; staged?: boolean; added?: number; removed?: number }> };
export const panel = (root: string) => svc.call('git.status', { project: root }) as Promise<PanelStatus>;

/** Create merge request's question: the branch, the changed files, the message, how much there is to hand on */
export type FinishInfo = { branch: string; on?: string; pushed: boolean; mr: boolean; inPlace: boolean; target?: string; direct: { can: boolean; why?: string }; changes: number; ahead: number; files: Array<{ path: string; status: string }>; message: string };
export const finishInfo = (key: string) => svc.call('jira.finishInfo', { key }) as Promise<FinishInfo>;

/** a Conventional Commits header */
export const CONVENTIONAL = /^(feat|fix|refactor|perf|docs|test|build|ci|style|chore): \S/;

/** nothing of Kurultay's own folder in a list of paths */
export function noKurultay(paths: string[], what: string): void {
  assert.ok(!paths.some((p) => p === '.kurultay' || p.startsWith('.kurultay/')), `${what}: ${paths.filter((p) => p.startsWith('.kurultay')).slice(0, 5).join(', ')}`);
}

/** the agent asks before it runs a command: the developer answers Allow in the conversation (as its button does) */
export async function allowWhenAsked(sid: string, what: RegExp): Promise<string> {
  const q = await until(async () => (await session(sid)).ask?.questions[0]?.question, 60_000, 'the agent\'s question');
  assert.match(q, /^The agent wants to run: /);
  assert.match(q, what);
  await svc.call('sessions.reply', { id: sid, answers: ['Allow'] });
  return q;
}
