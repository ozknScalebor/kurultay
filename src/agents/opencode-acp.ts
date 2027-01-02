/**
 * What OpenCode 2 says over ACP in ways of its own, as the rest of Kurultay knows it: its steps, the ones of its
 * sub-agents, its questions to the person, and that it shortens its conversation.
 */
import { homedir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import type { AcpContent, AcpFormReply, AcpFormRequest, AcpUpdate } from './acp.js';
import type { AskQuestion } from './ask.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** told to it at the start: what its sub-agents do is passed on, and a question to the person comes as a form */
export const OPENCODE_CAPABILITIES = { elicitation: { form: {} }, _meta: { 'opencode/child-session-updates': true } };

/** a step of a sub-agent of the session `own`, with the sub-agent's own session */
export function childUpdate(method: string, params: unknown): { own: string; child: string; update: AcpUpdate } | undefined {
  const p = obj(params);
  const [own, child] = [str(p.rootSessionId), str(p.childSessionId)];
  if (method !== 'opencode/session/child_update' || !own || !child) return undefined;
  // (that it began or ended is a sign of life)
  return { own, child, update: p.type === 'update' ? (p.update as AcpUpdate) : { sessionUpdate: 'session_info_update' } };
}

/** what the title of a step says beside its tool: OpenCode names only the tool */
const ABOUT: Record<string, string[]> = { read: ['path', 'filePath'], edit: ['path', 'filePath'], write: ['path', 'filePath'], grep: ['pattern'], glob: ['pattern'], skill: ['id', 'name'], subagent: ['description'], webfetch: ['url'] };

/** "~/x" is in the person's home, for OpenCode's tools as for a shell */
export const atHome = (p: string): string => (/^~(?=[\\/]|$)/.test(p) ? join(homedir(), p.slice(1)) : p);

/** what OpenCode itself asks about, as Kurultay's part in it says it (agents/opencode/server.js): the first text of a question */
function askedAbout(content: unknown): { action?: string; resources: string[]; rest: AcpContent[] } {
  const all = (Array.isArray(content) ? content : content ? [content] : []) as AcpContent[];
  const text = str(obj(all[0]?.content).text);
  try {
    if (!text?.startsWith('[Kurultay] {')) return { resources: [], rest: all };
    const { action, resources } = JSON.parse(text.slice(11)) as { action: string; resources: string[] };
    return { action, resources: resources.map(String), rest: all.slice(1) };
  } catch {
    return { resources: [], rest: all };
  }
}

/**
 * A step as Kurultay shows it and judges it. OpenCode names the tool (`name`, only when the step begins) and says of a
 * command where it runs as if that were a file of it; a path it gives twice, as the model wrote it and in full – but
 * "~/x" as if that were in the project, which it opens in the home. A question (`asks`) about a folder outside has that
 * folder, too (OpenCode writes it with "/" on Windows as well) – only a question: what a step gives is the words of a
 * file or a program, which can look the same.
 */
export function opencodeStep(u: AcpUpdate, known?: { tool?: string }, asks = false): AcpUpdate {
  const { action, resources, rest } = asks ? askedAbout(u.content) : { resources: [], rest: [] };
  const said = action ? { ...u, content: rest.length ? rest : undefined } : u;
  const tool = str(u.name) ?? known?.tool;
  if (!tool) return said;
  const input = obj(u.rawInput);
  const about = ABOUT[tool]?.map((k) => str(input[k])).find(Boolean);
  // (a sub-agent's title has its name before it)
  const title = u.title && about && (u.title === tool || u.title.endsWith(`: ${tool}`)) ? u.title.slice(0, -tool.length) + about : u.title;
  const own = str(input.path) ?? str(input.filePath);
  const places = own && atHome(own) !== own ? [{ path: atHome(own) }] : u.locations ?? [];
  const outside = action === 'external_directory' ? resources.map((r) => ({ path: normalize(/[\\/]\*$/.test(r) ? dirname(r) : r) })) : [];
  return { ...said, name: tool, ...(title ? { title } : {}), locations: tool === 'shell' || !(u.locations || outside.length) ? undefined : [...places, ...outside] };
}

/** the questions of a form, and what answers them */
export function formQuestions(req: AcpFormRequest): { questions: AskQuestion[]; reply: (answers: string[] | undefined) => AcpFormReply } {
  const all = req.requestedSchema?.properties ?? {};
  // (beside a list of options stands a field for an answer of the person's own)
  const own = (key: string): string => `${key}_custom`;
  const fields = Object.entries(all).filter(([k]) => !Object.keys(all).some((x) => own(x) === k));
  const labels = (f: Json): Json[] => {
    const list = f.type === 'array' ? obj(f.items).anyOf : f.type === 'boolean' ? [{ const: true, title: 'Yes' }, { const: false, title: 'No' }] : f.oneOf;
    return Array.isArray(list) ? list.map(obj) : [];
  };
  const questions = fields.map(([, f], i): AskQuestion => ({
    question: str(f.description) ?? str(f.title) ?? req.message ?? 'Question',
    header: str(f.title) ?? `Question ${i + 1}`,
    options: labels(f).map((o) => ({ label: String(o.title ?? o.const), description: str(o.description) ?? '' })),
    ...(f.type === 'array' ? { multiSelect: true } : {}),
  }));
  return {
    questions,
    // (nobody to ask, or no answer: OpenCode ends the turn of an agent whose form is declined – without answers it goes on)
    reply: (answers) => ({
      action: 'accept',
      content: Object.fromEntries(fields.flatMap(([key, f], i): Array<[string, unknown]> => {
        const said = answers?.[i]?.trim();
        if (!said) return [];
        const value = (label: string): unknown => labels(f).find((o) => String(o.title ?? o.const) === label)?.const;
        const parts = f.type === 'array' && value(said) === undefined ? said.split(', ') : [said];
        const picked = parts.map(value);
        if (picked.every((v) => v !== undefined)) return [[key, f.type === 'array' ? picked : picked[0]]];
        if (own(key) in all) return [[own(key), said]];
        // (a question about a password or a token has no such field: OpenCode takes the person's own words all the same – as
        // a list where it asked for one, and ended the turn at a text)
        return [[key, f.type !== 'array' ? said : picked.some((v) => v !== undefined) ? parts.map((x, n) => picked[n] ?? x) : [said]]];
      })),
    }),
  };
}

/** it begins to shorten the conversation, or has done so before (a conversation that is resumed); Claude Code's comes from claude-steps.ts */
export const shortening = (u: AcpUpdate): 'started' | 'completed' | 'failed' | undefined =>
  obj(obj(u._meta)['opencode/compaction'] ?? obj(u._meta)['kurultay/compaction']).status as 'started' | undefined;
