/**
 * Files the person attaches, with the real agent program: a picture reaches the model as it was attached, from the
 * message and from the agent's own look at the file; a long document is read where it is needed with nobody asked –
 * also after the agent was started again, also in a run nobody watches – while every other folder is still asked
 * about; and a conversation that is over leaves nothing in the agent's own records.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentEvent } from '../../src/agents/driver.js';
import { AgentHost, forgetConversation } from '../../src/agents/host.js';
import { jiraAgentRun, seeingModel } from '../../src/agents/jira-run.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import { getAttachment, pathIn } from '../../src/attachments/store.js';
import { hasPicture } from '../../src/attachments/tell.js';
import { DesktopService } from '../../src/desktop/service.js';
import { Inbox } from '../../src/integrations/inbox.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { isRunning } from '../../src/util/process-tree.js';
import { bytesOf, file } from '../attachment-files.js';
import { caps, config, routerFor } from '../helpers.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const PICTURE = bytesOf('picture.png').toString('base64');
const PHOTO = bytesOf('photo.jpg').toString('base64');
type View = { running: boolean; ask?: { questions: Array<{ question: string; options?: Array<{ label: string }> }> }; agent?: { id: string; sessionId?: string }; turns: Array<{ answer?: string; context?: { used: number; window: number }; result?: { status: string; error?: string } }> };
type File = { id: string; mark: string };

export function agentFiles(id: AgentId): void {
  const spec = AGENTS[id];
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, id, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title}: files the person attaches`, { skip, timeout: 600_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-files-${id}-`)));
    const work = join(base, 'project');
    const home = join(base, 'kurultay-home');
    const outside = join(base, 'outside', 'secret.txt');
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    let mock: MockServerHandle;
    let svc: DesktopService;
    /** the requests of the agent's own turns, with the pictures in them */
    const seen: MockRequest[] = [];
    const service = (): DesktopService => new DesktopService({ heartbeatMs: 50, quietMs: 30 });
    const text = (m: { content: unknown } | undefined): string => String(m?.content ?? '');
    /** "READ <path> [line]" in the person's message: the model reads that file with the agent's own tool, then says what came back */
    const model = (r: MockRequest): MockReply => {
      const tool = r.tools?.map((t) => (t as { function: { name: string } }).function.name).find((n) => /^read(_file)?$/.test(n));
      if (!tool) return { content: 'A title' };
      seen.push(r);
      const at = r.messages.map((m) => m.role).lastIndexOf('user');
      // (not at the start of a line: a notice of the agent's own – its tool server was late – stands right before the person's words)
      const print = /PRINT (\S+)/.exec(text(r.messages[at]))?.[1];
      if (print && r.messages.at(-1)!.role === 'user') {
        const shell = r.tools!.map((t) => (t as { function: { name: string } }).function.name).find((n) => /^(shell|run_shell_command)$/.test(n))!;
        return { content: '', toolCall: { name: shell, args: { command: `node "${join(base, 'print.mjs')}" "${print}"`, description: 'prints the document', is_background: false } } };
      }
      const back = r.messages.slice(at + 1).filter((m) => m.role === 'tool');
      const user = r.messages.slice(0, at + 1).filter((m) => m.role === 'user').map((m) => text(m)).reverse().find((m) => /READ /.test(m)) ?? '';
      const [, path, line] = /READ (\S+)(?: (\d+))?/.exec(user) ?? [];
      // (a picture a tool gives comes as a message of its own after the tool's)
      const done = back.length || r.messages.at(-1)!.role !== 'user' || !/READ /.test(text(r.messages[at]));
      if (path && !done) return { content: '', toolCall: { name: tool, args: { path, file_path: path, ...(line ? { offset: Number(line), limit: 5 } : {}) } } };
      return { content: `It says: ${/LIMIT = \d+/.exec(text(back.at(-1)))?.[0] ?? (/secret words/.test(text(back.at(-1))) ? 'secret words' : 'nothing')}` };
    };
    const add = async (name: string, data?: string): Promise<File> => (await svc.call('files.add', data === undefined ? { name, path: file(name) } : { name, data: Buffer.from(data) })) as File;
    const place = (f: File): string => pathIn(getAttachment(f.id)!);
    const view = async (sid: string): Promise<View> => (await svc.call('sessions.get', { id: sid })) as View;
    /** the end of the turn, or the question the agent has */
    const turn = async (sid: string): Promise<View> => {
      const end = Date.now() + 120_000;
      for (;;) {
        const v = await view(sid);
        if (!v.running || v.ask) return v;
        if (Date.now() > end) throw new Error('the turn did not end');
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    /** … with a yes to each of its questions */
    const allowed = async (sid: string): Promise<View> => {
      for (;;) {
        const v = await turn(sid);
        if (!v.ask) return v;
        const yes = v.ask.questions[0].options!.find((o) => /allow|once|yes/i.test(o.label))!.label;
        await svc.call('sessions.reply', { id: sid, answers: [yes] });
        await until(async () => { const w = await view(sid); return !w.running || !w.ask; });
      }
    };
    /** the files in Kurultay's folder that have this in them (the agents' records, databases too; the attachments aside, and
     *  what a program holds a lock on, which nobody else reads on Windows: a database's -shm, with page numbers, and an empty file) */
    const having = (needle: string): string[] => readdirSync(home, { recursive: true, encoding: 'utf8' })
      .filter((f) => !f.startsWith('attachments') && !/-shm$|[\\/]service\.lock$/.test(f) && statSync(join(home, f)).isFile() && readFileSync(join(home, f)).includes(needle));
    /** the files with outputs that were too long for the model */
    const outputs = (): string[] => readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((f) => /[\\/]tool-output[\\/]tool_[^\\/]+$|[\\/]shell[\\/]\w+[\\/]sh_\w+\.out$|\.output$/.test(f));
    const until = async (f: () => Promise<boolean>): Promise<void> => { for (const end = Date.now() + 30_000; !(await f()) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50)); };
    const lines = Array.from({ length: 3000 }, (_, i) => `Bir satır şartname metni, sıra ${i + 1}.`);
    const LONG = `${lines.join('\n')}\nLIMIT = 4821\n`;
    let sid = '';
    let doc: File;

    before(async () => {
      for (const d of [work, home, join(base, 'user-home'), join(base, 'outside')]) mkdirSync(d, { recursive: true });
      writeFileSync(outside, 'secret words\n');
      writeFileSync(join(base, 'print.mjs'), "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(process.argv[2], 'utf8'));\n");
      writeFileSync(join(work, 'README.md'), '# files\n');
      execFileSync('git', ['init', '-q'], { cwd: work });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: work });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: work });
      process.env.KURULTAY_HOME = home;
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      mock = await startMockServer([{ id: 'seer', quality: 'good', tools: true, ctx: 200_000, images: true, handler: model }]);
      writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'REAL-MOCK-KEY', models: [{ id: 'seer', contextWindow: 200_000 }] }], skills: { includeUser: false }, agents: { session: id } }));
      svc = service();
    });
    after(async () => {
      await svc?.dispose().catch(() => undefined);
      await mock?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });

    it('a picture and a long document in one message: the picture is there byte for byte, the end of the document is read with nobody asked; the gauge does not count the picture as words', async () => {
      const p = await add('picture.png');
      doc = await add('şartname.txt', LONG);
      sid = ((await svc.call('sessions.start', { project: work, text: `READ ${place(doc)} 2999\n\n${p.mark} ${doc.mark}` })) as { id: string }).id;
      const v = await turn(sid);
      assert.equal(v.ask, undefined, JSON.stringify(v.ask));
      assert.equal(v.turns[0].answer, 'It says: LIMIT = 4821', JSON.stringify(v.turns[0].result));
      assert.deepEqual(seen[0].images, [`data:image/png;base64,${PICTURE}`]);
      assert.ok(seen.at(-1)!.images.includes(`data:image/png;base64,${PICTURE}`), 'it is still there after the agent\'s step');
      assert.ok(!seen.some((r) => r.messages.some((m) => text(m).includes(PICTURE.slice(200, 300)))), 'never as text');
      if (v.turns[0].context) assert.ok(v.turns[0].context.used < 60_000, `${v.turns[0].context.used} tokens`);
      assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: work, encoding: 'utf8' }), '');
    });

    it('it opens a picture with its own tool: the model sees that one too', async () => {
      const q = await add('photo.jpg');
      seen.length = 0;
      await svc.call('sessions.send', { id: sid, text: `READ ${place(q)}\n\n${q.mark}` });
      const v = await turn(sid);
      assert.equal(v.ask, undefined, JSON.stringify(v.ask));
      assert.match(v.turns[1].result?.status ?? '', /^(answered|done)$/, v.turns[1].result?.error);
      const has = (r: MockRequest): number => r.images.filter((i) => i.length > 1000).length;
      assert.ok(seen[0].images.includes(`data:image/jpeg;base64,${PHOTO}`), 'with the message');
      assert.ok(has(seen.at(-1)!) > has(seen[0]), `and from the file: ${has(seen[0])}, then ${has(seen.at(-1)!)}`);
    });

    it('a folder nobody gave it: still asked, and refused it is not read', async () => {
      await svc.call('sessions.send', { id: sid, text: `READ ${outside}` });
      const v = await turn(sid);
      assert.ok(v.ask, 'asked');
      await svc.call('sessions.reply', { id: sid, answers: ['Reject'] }).catch(() => undefined);
      await svc.call('sessions.stop', { id: sid }).catch(() => undefined);
      const w = await turn(sid);
      assert.ok(!JSON.stringify(w.turns.at(-1)).includes('It says: secret words'));
    });

    it('the app closed and opened again: the pictures of the messages before are there, once each, and the document of the first one is read without asking', async () => {
      await svc.dispose();
      svc = service();
      seen.length = 0;
      const n = (await view(sid)).turns.length;
      await svc.call('sessions.send', { id: sid, text: `READ ${place(doc)} 2999 again` });
      const v = await turn(sid);
      assert.equal(v.ask, undefined, JSON.stringify(v.ask));
      assert.equal(v.turns[n].answer, 'It says: LIMIT = 4821', JSON.stringify(v.turns[n].result));
      assert.equal(seen[0].images.filter((i) => i.includes(PICTURE)).length, 1);
      // (the photo was opened with the agent's own tool too, and that one it keeps)
      assert.ok(seen[0].images.filter((i) => i.includes(PHOTO)).length >= 1);
    });

    it('a command prints the whole document: the agent keeps what is too long for its model in a file of its own', async () => {
      await svc.call('sessions.send', { id: sid, text: `PRINT ${place(doc)}` });
      const v = await allowed(sid);
      assert.match(v.turns.at(-1)!.result?.status ?? '', /^(answered|done)$/, v.turns.at(-1)!.result?.error);
      assert.ok(outputs().length > 0, `its file is there: ${JSON.stringify(v.turns.at(-1)).slice(0, 2000)}`);
    });

    it('the session deleted: its picture and the document are in none of the agent\'s records any more; another conversation is left as it is', async () => {
      const kept = outputs();
      const long = await add('other.txt', 'A line of the other talk.\n'.repeat(3000));
      const other = ((await svc.call('sessions.start', { project: work, text: `a talk of its own MARKER-OTHER PRINT ${place(long)}` })) as { id: string }).id;
      await allowed(other);
      const theirs = outputs().filter((f) => !kept.includes(f));
      assert.equal(theirs.length, 1);
      assert.equal(having(PICTURE.slice(200, 300)).length > 0, !spec.losesPictures, 'the agent keeps the picture');
      assert.ok(having('image/jpeg').length && having('LIMIT = 4821').length, 'and what it read');
      // (OpenCode writes down only the files of outputs it cut: one of a command it ended, or of a short output, nothing names)
      if (id === 'opencode') copyFileSync(join(home, kept[0]), join(home, kept[0]).replace(/\w{14}\.out$/, `${'x'.repeat(14)}.out`));
      const talk = (await view(sid)).agent!.sessionId!;
      await svc.call('sessions.remove', { id: sid });
      const end = Date.now() + 60_000;
      while (existsSync(join(home, 'forget.json')) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      await svc.dispose();
      const programs = readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((f) => /[\\/]pty[\\/][^\\/]+[\\/]service\.json$/.test(f));
      assert.deepEqual(programs.filter((f) => isRunning((JSON.parse(readFileSync(join(home, f), 'utf8')) as { pid: number }).pid)), [], 'what ran its commands is gone, too');
      // (its record of tokens used: numbers, no words)
      const again = having(talk).filter((f) => !/console\.json|\.log$|usage_record\.jsonl$/.test(f));
      // its bytes too: a database keeps those of the rows it deleted until something is written over them
      for (const needle of [PICTURE.slice(200, 300), PHOTO.slice(200, 300), 'LIMIT = 4821', 'Bir satır şartname metni']) assert.deepEqual(having(needle), [], needle);
      assert.deepEqual(outputs(), theirs);
      if (id === 'opencode') {
        const { DatabaseSync } = await import('node:sqlite');
        const db = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith('opencode.db'))!;
        const d = new DatabaseSync(join(home, db), { readOnly: true });
        const rows = (sql: string, ...a: string[]): number => (d.prepare(sql).get(...a) as { n: number }).n;
        assert.equal(rows('select count(*) n from session_v2 where id = ?', talk), 0);
        assert.ok(rows('select count(*) n from session_v2') > 0);
        const tables = d.prepare("select m.name from sqlite_master m, pragma_table_info(m.name) c where m.type = 'table' and c.name = 'session_id'").all().map((r) => String(r.name));
        assert.ok(tables.length > 1, `${tables}`);
        for (const t of tables) assert.equal(rows(`select count(*) n from ${t} where session_id = ?`, talk), 0, t);
        d.close();
      } else {
        assert.deepEqual(again, []);
        assert.deepEqual(having('image/jpeg'), []);
      }
      assert.ok(having('MARKER-OTHER').length, 'the other one is there');
      svc = service();
    });

    it('a run nobody watches (Jira): the note\'s picture is seen and its document read; another folder is refused; its conversation is let go when it ends', async () => {
      const [p, d] = [await add('picture.png'), await add('kural.txt', LONG)];
      const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('seer', 'mock', { contextWindow: 200_000, images: true })]);
      const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
      try {
        const over: string[] = [];
        const run = async (task: string) => {
          const evs: AgentEvent[] = [];
          const r = await jiraAgentRun({ host, agent: id, root: work, task, label: 'jira:F-1', model: { key: 'seer@mock', model: 'seer' }, guidance: { text: '', readRoots: [], skills: [] }, signal: AbortSignal.timeout(90_000), onEvent: (e) => evs.push(e), onOver: (s) => over.push(s) });
          return { r, refused: evs.filter((e) => e.type === 'refused').length };
        };
        seen.length = 0;
        const a = await run(`READ ${place(d)} 2999\n\n${p.mark} ${d.mark}`);
        assert.deepEqual([a.r.status, a.r.answer, a.refused], ['completed', 'It says: LIMIT = 4821', 0]);
        assert.deepEqual(seen[0].images, [`data:image/png;base64,${PICTURE}`]);
        for (const end = Date.now() + 20_000; !over.length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
        assert.equal(over.length, 1);
        await forgetConversation(id, work, over[0]);
        const b = await run(`READ ${outside}`);
        assert.ok(b.refused >= 1 && !(b.r.answer ?? '').includes('secret words'), JSON.stringify(b));
        assert.equal(over.length, 1, 'a conversation with no file is not deleted');
      } finally {
        await host.close();
      }
    });

    it('a picture attached to the issue while a model that sees none works on it: handed over at once, and one that sees goes on in the same conversation; an old Word and Excel file are read', async () => {
      const inbox = new Inbox();
      const [doc97, sheet97, p] = [await add('old.doc'), await add('old.xls'), await add('picture.png')];
      const asked: Array<{ model: string; r: MockRequest }> = [];
      const two = await startMockServer(['blind', 'eyes'].map((m) => ({ id: m, quality: 'good' as const, tools: true, ctx: 200_000, images: m === 'eyes', handler: (r: MockRequest): MockReply => {
        if (r.tools?.length) {
          if (!asked.length) inbox.post(`Files attached to the issue in Jira that you do not have yet:\n${p.mark}`);
          asked.push({ model: m, r });
        }
        return model(r);
      } })));
      const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: two.url, apiKey: 'K' }] }), [caps('blind', 'mock', { contextWindow: 200_000, images: false }), caps('eyes', 'mock', { contextWindow: 200_000, images: true })]);
      const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
      const on = { key: 'blind@mock', model: 'blind', images: false };
      try {
        const r = await jiraAgentRun({ host, agent: id, root: work, task: `READ ${join(work, 'README.md')}\n\n${doc97.mark} ${sheet97.mark}`, label: 'jira:F-2', model: on, guidance: { text: '', readRoots: [], skills: [] }, signal: AbortSignal.timeout(90_000), inbox, modelFor: (t) => (hasPicture(t) ? seeingModel(router, on, undefined) : undefined) });
        assert.equal(r.status, 'completed', JSON.stringify(r));
      } finally {
        await host.close();
        await two.close();
      }
      const first = asked[0].r.messages.map((m) => text(m)).join('\n');
      for (const x of ['1.250,00 TL', 'kind="Excel workbook, 4 sheets"', '| 5 | Toplam |']) assert.ok(first.includes(x), x);
      const then = asked.filter((a) => a.model === 'eyes');
      assert.ok(asked[0].model === 'blind' && then.length, asked.map((a) => a.model).join());
      assert.deepEqual(then[0].r.images, [`data:image/png;base64,${PICTURE}`]);
      assert.ok(then[0].r.messages.map((m) => text(m)).join('\n').includes('1.250,00 TL'), 'the same conversation');
    });

    it('the smallest window an agent works in (16K), and no other model: two documents of a few pages and a long one – nothing is refused as too long or summed up, the one it needs is read', async () => {
      const small = await startMockServer([{ id: 'narrow', quality: 'good', tools: true, ctx: 16_384, handler: model }]);
      const was = readFileSync(join(home, 'config.json'), 'utf8');
      await svc.dispose();
      writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: small.url, models: [{ id: 'narrow', contextWindow: 16_384 }] }], skills: { includeUser: false }, agents: { session: id } }));
      svc = service();
      try {
        const page = 'Kısa bir belge satırı, on kelimelik bir cümle gibi.\n'.repeat(220);
        const files = [await add('kisa-1.txt', page), await add('kisa-2.txt', page), await add('uzun.txt', LONG)];
        seen.length = 0;
        const talk = ((await svc.call('sessions.start', { project: work, text: `READ ${place(files[2])} 2999\n\n${files.map((f) => f.mark).join(' ')}` })) as { id: string }).id;
        const v = await turn(talk);
        assert.equal(v.turns[0].answer, 'It says: LIMIT = 4821', JSON.stringify(v.turns[0].result));
        assert.equal(seen.length, 2, 'the question, and the answer after the file was read');
        const said = seen[0].messages.map((m) => text(m)).join('\n');
        for (const f of files) assert.ok(said.includes(pathIn(getAttachment(f.id)!)), 'each is named with its place');
        assert.ok(said.includes('Kısa bir belge satırı') && said.includes('It is too long to stand here'));
      } finally {
        await svc.dispose();
        writeFileSync(join(home, 'config.json'), was);
        svc = service();
        await small.close();
      }
    });
  });
}
