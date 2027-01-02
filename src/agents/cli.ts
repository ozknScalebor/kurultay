/**
 * The command line on the bundled agents: `kurultay run` (a task), `kurultay ask` (a question,
 * nothing changes) and the agent of `kurultay jira`. One agent process per command, on Kurultay's
 * gateway (model fallback, the models of the configuration), in the project folder; the agent's
 * steps are shown as it works, its questions are asked in the terminal.
 */
import { AnswerText, REPEATED } from './answer.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { App } from '../app.js';
import { projectStateDir } from '../config.js';
import type { AgentEvent, PermissionAnswer, PermissionAsk } from './driver.js';
import { agentGuidance } from './guidance.js';
import { AgentHost, agentFor, userMcpServers } from './host.js';
import { AGENTS, behindCommand, endedTalk, isAgentId, type AgentId, type PermissionPolicy } from './specs.js';
import { textCallError } from './text-call.js';

export interface CliRunOptions {
  /** the agent (else agents.session of the settings, else OpenCode) */
  agent?: string;
  /** read only: a question, nothing changes */
  ask?: boolean;
  /** what is asked before: the settings' agents.permissions unless --yes (nothing) */
  permissions?: PermissionPolicy;
  /** go on with the last conversation of this project (the agent resumes its session) */
  resume?: boolean;
  signal?: AbortSignal;
  /** where the agent's text goes (stdout) and its steps (stderr) */
  write?: (s: string) => void;
  note?: (s: string) => void;
  /** answers the agent's questions; default: the terminal (stdin) */
  answer?: (a: PermissionAsk) => Promise<PermissionAnswer>;
}

export interface CliRunResult { stop: string; answer: string; agent: string; sessionId: string }

/** the agent of a command: --agent, else the settings, else OpenCode */
export function cliAgent(app: App, name?: string): AgentId {
  if (name !== undefined) {
    if (!isAgentId(name)) throw new Error(`no such agent: ${name} (opencode, qwen)`);
    return name;
  }
  const a = (app.config as { agents?: Record<string, unknown> }).agents;
  return agentFor(typeof a?.session === 'string' ? a.session : undefined);
}

/** the terminal answers an agent's question (`io`: tests give their own streams) */
export async function terminalAsk(a: PermissionAsk, io: { input: NodeJS.ReadableStream & { isTTY?: boolean }; output: NodeJS.WritableStream } = { input: process.stdin, output: process.stderr }): Promise<PermissionAnswer> {
  if (!io.input.isTTY) return 'reject';
  const rl = createInterface({ input: io.input, output: io.output });
  try {
    // the agent's own questions: each asked with its options (a number, or an answer of your own)
    if (a.questions?.length) {
      const answers: string[] = [];
      for (const q of a.questions) {
        const list = q.options.map((o, i) => `  ${i + 1}. ${o.label}${o.description ? ` – ${o.description}` : ''}`).join('\n');
        const typed = (await rl.question(`\n? ${q.question}\n${list}${list ? '\n' : ''}  > `)).trim();
        const n = Number(typed);
        answers.push(Number.isInteger(n) && n >= 1 && n <= q.options.length ? q.options[n - 1].label : typed);
      }
      return { optionId: a.options.find((o) => o.kind.startsWith('allow'))?.id ?? 'proceed_once', answers };
    }
    const answer = (await rl.question(`\n? The agent wants to: ${a.step.title}${a.step.paths.length ? ` (${a.step.paths.join(', ')})` : ''}\n  [y] allow  [a] always  [n] reject > `)).trim().toLowerCase();
    return answer === 'a' ? 'always' : answer === 'y' || answer === 'yes' ? 'allow' : 'reject';
  } finally {
    rl.close();
  }
}

const lastFile = (root: string, agent: AgentId) => join(projectStateDir(root), 'agents', agent, 'cli-session.json');

/** one command's work by the agent: the message, the agent's steps, its last answer */
export async function cliRun(app: App, message: string, o: CliRunOptions = {}): Promise<CliRunResult> {
  const agent = cliAgent(app, o.agent);
  const write = o.write ?? ((s: string) => process.stdout.write(s));
  const note = o.note ?? ((s: string) => process.stderr.write(`${s}\n`));
  const settings = (app.config as { agentCore?: Record<string, Record<string, unknown>>; agents?: Record<string, unknown> });
  const permissions: PermissionPolicy = o.ask ? 'read-only' : o.permissions ?? ((v) => (v === 'ask-all' || v === 'auto' ? v : 'ask-commands'))(settings.agents?.permissions);
  const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'cli', settings: (a) => settings.agentCore?.[a] });
  const label = o.ask ? 'cli-ask' : 'cli';
  const steps = new Set<string>();
  let answer = '';
  let done: CliRunResult;
  /** the message that stood below a "/clear" */
  let next: string | undefined;
  try {
    const h = await host.run(agent, label, { cwd: app.root, purpose: 'session', label, permissions, askPermission: o.answer ?? ((a) => terminalAsk(a)), ...(o.signal ? { signal: o.signal } : {}), mcpServers: userMcpServers(app.config.mcp?.servers as never) });
    const title = `${h.rt.spec.title} ${h.rt.init?.agentInfo?.version ?? h.rt.spec.version}`;
    note(`${title} · ${app.root}`);
    // the conversation goes on (--continue): the agent's own session of this project, when it can resume it
    let sid: string | undefined;
    const file = lastFile(app.root, agent);
    if (o.resume && existsSync(file) && h.rt.canLoad) {
      const last = (JSON.parse(readFileSync(file, 'utf8')) as { sessionId?: string }).sessionId;
      if (last) sid = await h.rt.loadSession(last, app.root, h.mcp).then(() => last, () => undefined);
      if (!sid) note('the last conversation could not be resumed – a new one starts');
    }
    let told = '';
    if (!sid) {
      sid = (await h.rt.newSession(app.root, h.mcp)).sessionId;
      const g = agentGuidance(app.root, app.stateDir, { extraPaths: app.config.skills.paths, disabled: app.config.skills.disabled, includeUser: app.config.skills.includeUser !== false, commands: app.config.verify, ...(AGENTS[agent].unixShell?.(settings.agentCore?.[agent]) ? { unixShell: true } : {}) });
      h.rt.opts.readRoots = g.readRoots;
      told = g.text;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ sessionId: sid, at: new Date().toISOString() }));
    const mine = sid;
    // replayed history of a resumed session is not shown again
    let live = false;
    const said = new AnswerText();
    h.rt.on('event', (id: string, e: AgentEvent) => {
      if (id !== mine || !live) return;
      const shown = said.add(e);
      if (e.type === 'text') {
        answer += e.text;
        if (shown) write(shown);
      } else if (e.type === 'tool' && !steps.has(e.step.id)) {
        steps.add(e.step.id);
        answer = '';
        note(`\n  · ${e.step.title.slice(0, 200)}`);
      } else if (e.type === 'shortened') note('\n  · shortens the conversation: it became too long for the model\'s window');
      else if (e.type === 'plan') note(`\n  todo: ${e.entries.map((x) => `${x.status === 'completed' ? '✓' : x.status === 'in_progress' ? '▸' : '·'} ${x.content}`).join('  ')}`);
    });
    live = true;
    // stopped (Ctrl+C, a time limit): the agent is told, and ended when it does not end its turn
    // (a command that ends the conversation stands alone)
    const stop = await h.rt.prompt(sid, (await h.rt.ends(message) ? [message] : [told, message]).filter(Boolean).join('\n\n'), o.signal, undefined, message);
    write('\n');
    // (… --continue finds none after it; and what stood below it is done in a new one)
    if (endedTalk(h.rt.spec, message, answer)) {
      rmSync(file, { force: true });
      if (!o.signal?.aborted) next = behindCommand(message)?.rest;
    }
    // (the text of a tool call is no end of a work: the command says so, and ends with an error)
    const written = stop === 'end_turn' ? host.textCall(h) : undefined;
    // (nor is an answer the model had to give because it did the same again and again: an answer to a question may be good)
    const stalled = stop === 'end_turn' && host.repeated(h);
    if (stalled) note(`\n  · ${REPEATED}`);
    done = { stop: written ? textCallError(written) : (stop === 'end_turn' && said.nothing()) || (stalled && !o.ask ? REPEATED : stop), answer: answer.trim(), agent: title, sessionId: sid };
  } finally {
    await host.close().catch(() => undefined);
  }
  return next ? cliRun(app, next, { ...o, resume: false }) : done;
}
