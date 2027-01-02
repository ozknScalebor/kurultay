import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { opencodeFolders, opencodeForget, opencodeReady, opencodeTerminals } from '../../src/agents/opencode-store.js';

/** OpenCode's records are made ready once for each version before it works with them (it takes over those of OpenCode 1). */

/**
 * OpenCode as far as this goes: Node runs the file "serve.js" (or "session.js") of its working folder, so its own first
 * argument is the name of a program. What it did is in the file "log", the environment it had in "env.json"; "plan.json"
 * says what it answers when it is asked how far it is.
 */
const SERVE = `
const fs = require('node:fs'), { createServer } = require('node:http');
fs.appendFileSync('log', 'serve ' + process.argv.slice(2).join(' ') + '\\n');
fs.writeFileSync('env.json', JSON.stringify(process.env));
const plan = JSON.parse(fs.readFileSync('plan.json', 'utf8'));
if (plan.dies) { process.stderr.write(plan.dies); process.exit(4); }
const pass = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64');
const s = createServer((q, a) => {
  if (q.url !== '/api/experimental/migration/v1' || q.headers.authorization !== pass) { a.statusCode = 401; return a.end(); }
  const at = plan.says.length > 1 ? plan.says.shift() : plan.says[0];
  if (at === 'busy') return q.socket.destroy();
  a.end(JSON.stringify(at));
}).listen(0, '127.0.0.1', () => console.log(JSON.stringify({ url: 'http://127.0.0.1:' + s.address().port })));
process.stdin.resume().on('end', () => { fs.appendFileSync('log', 'ended\\n'); process.exit(0); });
`;
const SESSION = `
const fs = require('node:fs');
fs.appendFileSync('log', 'session ' + process.argv.slice(2).join(' ') + '\\n');
const plan = JSON.parse(fs.readFileSync('plan.json', 'utf8'));
if (plan.gone) { process.stderr.write('Error: Session not found: x'); process.exit(1); }
if (plan.fails) { process.stderr.write('the disk is full'); process.exit(1); }
`;

const DONE = { status: 'completed' };
const setup = (t: TestContext, plan: object, earlier = false) => {
  const home = mkdtempSync(join(tmpdir(), 'k-store-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  writeFileSync(join(home, 'serve.js'), SERVE);
  writeFileSync(join(home, 'session.js'), SESSION);
  const data = join(home, 'data', 'opencode');
  mkdirSync(join(data, 'log'), { recursive: true });
  writeFileSync(join(data, 'log', 'old.log'), 'a command of a conversation');
  if (earlier) writeFileSync(join(data, 'opencode.db'), '');
  const next = (p: object) => writeFileSync(join(home, 'plan.json'), JSON.stringify(p));
  next(plan);
  const said: string[] = [];
  const store = (version = '2.0.0') => ({ home, bin: process.execPath, version, say: (x: string) => said.push(x) });
  const log = () => (existsSync(join(home, 'log')) ? readFileSync(join(home, 'log'), 'utf8').trim().split('\n') : []);
  return { home, data, next, said, store, log, starts: () => log().filter((l) => l.startsWith('serve')).length };
};

const sqlite = await import('node:sqlite').catch(() => undefined);

describe('OpenCode\'s records', () => {
  it('made ready once for each version, by one process however many begin at once; it ends before the first one works with them', async (t) => {
    const { home, store, log, starts, next } = setup(t, { says: ['busy', { status: 'running' }, DONE] });
    assert.deepEqual(await Promise.all([1, 2, 3].map(() => opencodeReady(store()))), [{}, {}, {}]);
    assert.deepEqual(log(), ['serve --stdio --port 0', 'ended']);
    await opencodeReady(store());
    assert.equal(starts(), 1);
    next({ says: [DONE] });
    await opencodeReady(store('2.0.1'));
    assert.equal(starts(), 2, 'a new version');
    // alone on this computer: no proxy, no settings of a project, no way out, no server that stays
    const env = JSON.parse(readFileSync(join(home, 'env.json'), 'utf8')) as Record<string, string>;
    assert.deepEqual([env.HTTPS_PROXY, env.OPENCODE_DISABLE_PROJECT_CONFIG, env.OPENCODE_DISABLE_MODELS_FETCH, env.XDG_DATA_HOME], ['http://127.0.0.1:9', '1', '1', join(home, 'data')]);
    assert.equal((JSON.parse(env.OPENCODE_CONFIG_CONTENT) as { automations: boolean }).automations, false);
    assert.deepEqual(JSON.parse(readFileSync(join(opencodeFolders(home).XDG_CONFIG_HOME, 'opencode', 'service.json'), 'utf8')), { disabled: true });
  });

  it('the app and the command line at once: the second waits for the first; a lock whose program is gone does not hold', async (t) => {
    const { home, store, starts, said } = setup(t, { says: [DONE] });
    const lock = join(home, 'records-ready.lock');
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    writeFileSync(lock, String(other.pid));
    let over = false;
    const ready = opencodeReady(store()).then(() => { over = true; });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual([over, starts()], [false, 0]);
    other.kill();
    await ready;
    assert.deepEqual([starts(), existsSync(lock)], [1, false]);
    // this program itself, earlier: it does it once at a time
    writeFileSync(lock, String(process.pid));
    await opencodeReady(store('2.0.1'));
    assert.deepEqual([starts(), existsSync(lock), said], [2, false, []]);
  });

  it('a lock nobody works on any more: one without a number, one whose number is another program\'s by now; the person reads what is waited for', { timeout: 40_000 }, async (t) => {
    const [empty, reused, held] = [1, 2, 3].map(() => setup(t, { says: [DONE] }));
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
    t.after(() => other.kill());
    const lock = (s: { home: string }): string => join(s.home, 'records-ready.lock');
    writeFileSync(lock(empty!), '');
    for (const s of [reused!, held!]) writeFileSync(lock(s), String(other.pid));
    // … and one that is worked on: its program touches it
    const works = setInterval(() => utimesSync(lock(held!), new Date(), new Date()), 500);
    const took = await Promise.all([empty!, reused!].map(async (s) => {
      const t0 = Date.now();
      await opencodeReady({ ...s.store(), untouchedMs: 4000 });
      return Date.now() - t0;
    }).concat((async () => {
      const waits = opencodeReady({ ...held!.store(), untouchedMs: 4000 });
      await new Promise((r) => setTimeout(r, 8000));
      assert.deepEqual([held!.starts(), held!.said], [0, ['another Kurultay makes the records of OpenCode ready for this project – this one waits for it']]);
      clearInterval(works);
      other.kill();
      await waits;
      return 0;
    })()));
    assert.ok(took[0]! >= 1500 && took[1]! >= 3900, String(took));
  });

  it('it takes over earlier conversations: the person is told when that takes a while, and the old log, with the commands in it, goes', async (t) => {
    const { data, store, said } = setup(t, { says: [...Array.from({ length: 70 }, () => ({ status: 'running', progress: { label: 'x', numerator: 12, denominator: 40 } })), DONE] }, true);
    // (two sessions of the project that begin while it does: both wait, both say why)
    const second: string[] = [];
    await Promise.all([opencodeReady(store()), opencodeReady({ ...store(), say: (x) => second.push(x) })]);
    for (const words of [said, second]) assert.deepEqual([...new Set(words)], ['OpenCode 2.0.0 takes over the earlier conversations of this project (12 of 40)']);
    assert.equal(existsSync(join(data, 'log')), false);
    const fresh = setup(t, { says: [DONE] });
    await opencodeReady(fresh.store());
    assert.deepEqual([fresh.said, existsSync(join(fresh.data, 'log'))], [[], true], 'nothing to take over');
  });

  it('it could not take them over: said why, and tried again the next time; it does not start at all: an error with its words', async (t) => {
    const { store, next, starts } = setup(t, { says: [{ status: 'error', error: 'the disk is full' }] }, true);
    assert.deepEqual(await opencodeReady(store()), { left: 'the disk is full' });
    next({ dies: 'Illegal instruction\n' });
    await assert.rejects(opencodeReady(store()), /OpenCode could not make its records ready in .*: it ended \(4\): Illegal instruction/);
    next({ says: [DONE] });
    assert.deepEqual(await opencodeReady(store()), {});
    assert.equal(starts(), 3);
  });

  it('a conversation is deleted by OpenCode itself; one it does not know any more is no error, anything else is', async (t) => {
    const { home, data, store, next, log } = setup(t, { says: [DONE] });
    await opencodeForget(store(), 'ses_a');
    assert.deepEqual(log(), [], 'no records, nothing to delete');
    writeFileSync(join(data, 'opencode.db'), '');
    await opencodeForget(store(), 'ses_a');
    assert.deepEqual(log(), ['serve --stdio --port 0', 'ended', 'session delete --standalone ses_a']);
    next({ gone: true });
    await opencodeForget(store(), 'ses_b');
    next({ fails: true });
    await assert.rejects(opencodeForget(store(), 'ses_c'), /the disk is full/);
    appendFileSync(join(home, 'log'), '');
  });

  it('the programs that run its commands are found by what they say of themselves', (t) => {
    const { home } = setup(t, { says: [DONE] });
    assert.deepEqual(opencodeTerminals(home), []);
    const pty = join(opencodeFolders(home).XDG_STATE_HOME!, 'opencode', 'pty');
    for (const [id, said] of [['a', '{"instance_id":"x","pid":4711,"protocol":9}'], ['b', '{"pid":'], ['c', '{"pid":"1"}'], ['d', undefined]] as const) {
      mkdirSync(join(pty, id), { recursive: true });
      if (said) writeFileSync(join(pty, id, 'service.json'), said);
    }
    assert.deepEqual(opencodeTerminals(home), [4711]);
  });

  it('… and what OpenCode leaves: the files with the outputs of its commands, the conversation as OpenCode 1 had it', { skip: !sqlite }, async (t) => {
    const { data, store } = setup(t, { says: [DONE] }, true);
    rmSync(join(data, 'opencode.db'));
    const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'));
    db.exec(`CREATE TABLE session (id text PRIMARY KEY, parent_id text); CREATE TABLE part (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE, time_created integer NOT NULL, data text NOT NULL);
      INSERT INTO session VALUES ('ses_a', NULL), ('ses_b', NULL)`);
    const file = join(data, 'tool-output', 'tool_0123456789001abcdefghijklmn');
    mkdirSync(join(data, 'tool-output'));
    writeFileSync(file, 'the long output of a command');
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run('prt_1', 'ses_a', 1, JSON.stringify({ type: 'tool', tool: 'bash', state: { status: 'completed', input: {}, output: `Full output saved to: ${file}`, metadata: { outputPath: file }, time: { start: 1, end: 2 } } }));
    db.close();
    await opencodeForget(store(), 'ses_a');
    const left = new sqlite!.DatabaseSync(join(data, 'opencode.db'), { readOnly: true });
    assert.deepEqual([left.prepare('SELECT id FROM session').all().map((r) => r.id), left.prepare('SELECT id FROM part').all(), existsSync(file)], [['ses_b'], [], false]);
    left.close();
  });
});
