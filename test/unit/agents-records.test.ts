import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import { opencodeBehind, opencodeDrop, opencodeOutputs, opencodeRewrite, opencodeTalk, qwenPrograms, removeFiles } from '../../src/agents/records.js';

/** The long outputs OpenCode writes into files: which of them go with a conversation. Its database is written here as it writes it. */
const sqlite = await import('node:sqlite').catch(() => undefined);
const NOW = Date.now();
const LONG = Array.from({ length: 300 }, (_, i) => `line ${i} of the attached document`).join('\n');
const OTHER = Array.from({ length: 300 }, (_, i) => `row ${i} of something else`).join('\n');

let n = 0;
/** a file's name as OpenCode makes it: the time in the first nine digits */
const name = (at: number): string => `tool_${(at % 2 ** 36).toString(16).padStart(9, '0')}001${String(++n).padStart(14, 'x')}`;

interface Call { session: string; start: number; end?: number; names?: string; shown?: string }

type Sessions = Array<[id: string, parent?: string]>;

/** as OpenCode 1 has them; `whole`: files in tool-output */
function records(sessions: Sessions, calls: Call[], files: Record<string, string>, sep = '/'): string {
  const data = mkdtempSync(join(tmpdir(), 'k-unit-records-'));
  mkdirSync(join(data, 'tool-output'));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(data, 'tool-output', f), text);
  const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'));
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE session (id text PRIMARY KEY, parent_id text); CREATE TABLE part (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE, time_created integer NOT NULL, data text NOT NULL)');
  for (const [id, parent] of sessions) db.prepare('INSERT INTO session VALUES (?, ?)').run(id, parent ?? null);
  const part = (session: string, at: number, d: unknown): unknown => db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(`prt_${++n}`, session, at, JSON.stringify(d));
  for (const [id] of sessions) part(id, NOW - 90_000, { type: 'text', text: 'words, no call' });
  for (const c of calls) {
    const path = c.names && ['', 'data', 'tool-output', c.names].join(sep);
    part(c.session, c.start, { type: 'tool', tool: 'bash', state: { status: c.end ? 'completed' : 'running', input: { command: 'cat x' }, ...(path ? { output: `...output truncated...\n\nFull output saved to: ${path}` } : {}), metadata: { output: c.shown ?? '', ...(path ? { outputPath: path } : {}) }, time: { start: c.start, ...(c.end ? { end: c.end } : {}) } } });
  }
  db.close();
  return data;
}

/**
 * … and as OpenCode 2 has them, in the same database: the output of a command is whole in shell/<project>/sh_….out, the
 * long one of another tool in tool-output. `rows`: its calls stand in rows of their own (session_part), or in the message
 * (session_message, as it took them over from OpenCode 1).
 */
function records2(data: string, sessions: Sessions, calls: Array<Call & { tool?: string; shellID?: string; rows?: false }>, files: Record<string, string> = {}): string {
  mkdirSync(join(data, 'shell', 'prj'), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(data, f.startsWith('sh_') ? join('shell', 'prj') : 'tool-output', f), text);
  const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'));
  const of = 'REFERENCES session_v2(id) ON DELETE CASCADE';
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS session_v2 (id text PRIMARY KEY, parent_id text);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL ${of}, type text NOT NULL, data text NOT NULL);
    CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL ${of}, ordinal integer NOT NULL, type text NOT NULL, data text NOT NULL);
    CREATE TABLE event_sequence (aggregate_id text PRIMARY KEY); CREATE TABLE event (id text PRIMARY KEY, aggregate_id text NOT NULL, data text NOT NULL); CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL)`);
  for (const [id, parent] of sessions) {
    db.prepare('INSERT INTO session_v2 VALUES (?, ?)').run(id, parent ?? null);
    db.prepare('INSERT INTO event_sequence VALUES (?)').run(id);
    db.prepare('INSERT INTO event VALUES (?, ?, ?)').run(`evt_${++n}`, id, `an event of ${id}`);
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(`draft.${id}.x`, 'x');
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?)').run(`msg_${++n}`, id, 'user', JSON.stringify({ text: `the words of ${id}` }));
  }
  for (const c of calls) {
    const shell = c.tool !== 'grep';
    const said = c.names ? `${c.shown ?? ''}\n[Output truncated. Full output: ${['', 'data', ...(shell ? ['shell', 'prj'] : ['tool-output']), c.names].join('/')}]` : c.shown ?? '';
    const call = { type: 'tool', id: `call_${++n}`, name: shell ? 'shell' : 'grep', state: { status: c.end ? 'completed' : 'running', input: { command: 'cat x' }, content: [{ type: 'text', text: said }], metadata: { ...(c.shellID ? { shellID: c.shellID } : {}) } }, time: { created: c.start - 10, ran: c.start, ...(c.end ? { completed: c.end } : {}) } };
    const message = `msg_${++n}`;
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?)').run(message, c.session, 'assistant', JSON.stringify({ agent: 'build', ...(c.rows === false ? { content: [{ type: 'text', text: 'I look.' }, call] } : {}) }));
    if (c.rows !== false) db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run(message, c.session, 0, 'tool', JSON.stringify(call));
  }
  db.close();
  return data;
}
const sh = (at: number): string => `${name(at).replace(/^tool/, 'sh')}.out`;
const empty = (): string => { const data = mkdtempSync(join(tmpdir(), 'k-unit-records-')); mkdirSync(join(data, 'tool-output')); return data; };

const goes = async (data: string, id: string): Promise<string[]> => (await opencodeOutputs(data, id)).map((f) => basename(f)).sort();

describe('the files of long outputs OpenCode keeps', () => {
  it('no folder of outputs, no database: nothing, and no error', async () => {
    const data = mkdtempSync(join(tmpdir(), 'k-unit-records-'));
    assert.deepEqual(await opencodeOutputs(data, 'ses_a'), []);
    mkdirSync(join(data, 'tool-output'));
    writeFileSync(join(data, 'tool-output', name(NOW)), LONG);
    assert.deepEqual(await opencodeOutputs(data, 'ses_a'), []);
    writeFileSync(join(data, 'opencode.db'), 'no database at all, but a file of that name');
    assert.deepEqual(await opencodeOutputs(data, 'ses_a'), []);
  });

  describe('told by its database', { skip: sqlite ? false : 'this Node has no SQLite' }, () => {
    for (const sep of ['/', '\\']) it(`those it names, its sub-agents' too, with ${sep} in the path; another conversation's stay`, async () => {
      const [a, sub, subsub, b] = [name(NOW - 50_000), name(NOW - 40_000), name(NOW - 30_000), name(NOW - 20_000)];
      const data = records([['ses_a'], ['ses_sub', 'ses_a'], ['ses_subsub', 'ses_sub'], ['ses_b']], [
        { session: 'ses_a', start: NOW - 50_010, end: NOW - 49_000, names: a },
        { session: 'ses_sub', start: NOW - 40_010, end: NOW - 39_000, names: sub },
        { session: 'ses_subsub', start: NOW - 30_010, end: NOW - 29_000, names: subsub },
        { session: 'ses_b', start: NOW - 20_010, end: NOW - 19_000, names: b },
      ], { [a]: LONG, [sub]: LONG, [subsub]: LONG, [b]: LONG }, sep);
      assert.deepEqual(await goes(data, 'ses_a'), [a, sub, subsub].sort());
      assert.deepEqual(await goes(data, 'ses_b'), [b]);
      assert.deepEqual(await goes(data, 'ses_none'), []);
      await removeFiles(await opencodeOutputs(data, 'ses_a'));
      assert.deepEqual([a, sub, subsub, b].map((f) => existsSync(join(data, 'tool-output', f))), [false, false, false, true]);
    });

    it('a file nobody names – the whole of an output that was shown whole, a second one of the same output – goes with any conversation; one another conversation names stays', async () => {
      const [first, second, before, theirs] = [name(NOW - 50_000), name(NOW - 49_999), name(NOW - 60_000), name(NOW - 10_000)];
      const data = records([['ses_a'], ['ses_b']], [
        { session: 'ses_a', start: NOW - 50_040, end: NOW - 49_950, names: second },
        { session: 'ses_b', start: NOW - 60_010, end: NOW - 9_000, names: theirs },
      ], { [first]: LONG.slice(0, 5000), [second]: LONG, [before]: OTHER, [theirs]: OTHER });
      assert.deepEqual(await goes(data, 'ses_a'), [first, second, before].sort());
    });

    it('the program was ended while a command ran: its file is named nowhere, and goes; the later ones of others stay', async () => {
      const [cut, theirs, running] = [name(NOW - 50_000), name(NOW - 20_000), name(NOW - 5_000)];
      const data = records([['ses_a'], ['ses_b'], ['ses_c']], [
        { session: 'ses_a', start: NOW - 50_040, shown: LONG.slice(-3000) },
        { session: 'ses_b', start: NOW - 20_040, end: NOW - 19_000, names: theirs },
        // (its command still goes on: named only when it ends)
        { session: 'ses_c', start: NOW - 5_040, shown: OTHER.slice(0, 3000) },
      ], { [cut]: LONG, [theirs]: OTHER, [running]: OTHER });
      assert.deepEqual(await goes(data, 'ses_a'), [cut]);
    });

    it('while a command of another conversation runs, what is in a file made since then says whose it is', async () => {
      const [early, mine, theirs, short, nothing] = [name(NOW - 50_100), name(NOW - 49_999), name(NOW - 49_998), name(NOW - 49_997), name(NOW - 49_996)];
      const data = records([['ses_a'], ['ses_b'], ['ses_d']], [
        { session: 'ses_a', start: NOW - 50_040, end: NOW - 49_900, shown: LONG.slice(-3000) },
        { session: 'ses_b', start: NOW - 50_050, shown: OTHER.slice(0, 3000) },
        { session: 'ses_d', start: NOW - 50_050, end: NOW - 49_900, shown: 'row 1' },
      ], { [early]: OTHER, [mine]: LONG, [theirs]: OTHER, [short]: ' row 1\n', [nothing]: '' });
      assert.deepEqual(await goes(data, 'ses_a'), [early, mine].sort(), 'made before it began: nobody\'s any more');
      assert.deepEqual(await goes(data, 'ses_d'), [early, short].sort(), 'a few words: only when they are all of it');
      // (one that seems to run for days was ended with the program)
      const old = records([['ses_a'], ['ses_b']], [{ session: 'ses_b', start: NOW - 2 * 86_400_000 }], { [theirs]: OTHER });
      assert.deepEqual(await goes(old, 'ses_a'), [theirs]);
    });

    it('a name without a time: the file\'s own time counts', async () => {
      const running = (start: number) => records([['ses_a'], ['ses_b']], [{ session: 'ses_b', start }], { tool_other: LONG });
      assert.deepEqual(await goes(running(NOW - 60_000), 'ses_a'), []);
      assert.deepEqual(await goes(running(NOW + 60_000), 'ses_a'), ['tool_other']);
    });

    it('OpenCode 2: the outputs of its commands and of other tools, its sub-agents\' too – however its calls are kept', async () => {
      const [a, sub, found, b, unnamed, moved] = [sh(NOW - 50_000), sh(NOW - 40_000), name(NOW - 30_000), sh(NOW - 20_000), sh(NOW - 10_000), sh(NOW - 9_000)];
      const data = records2(empty(), [['ses_a'], ['ses_sub', 'ses_a'], ['ses_b']], [
        { session: 'ses_a', start: NOW - 50_010, end: NOW - 49_000, names: a },
        { session: 'ses_sub', start: NOW - 40_010, end: NOW - 39_000, names: sub, rows: false },
        { session: 'ses_sub', start: NOW - 30_010, end: NOW - 29_000, names: found, tool: 'grep' },
        { session: 'ses_b', start: NOW - 20_010, end: NOW - 19_000, names: b },
        { session: 'ses_a', start: NOW - 10_010, end: NOW - 9_900, shown: 'hi' },
        // (one it moved into the background is named by its id alone)
        { session: 'ses_b', start: NOW - 9_010, end: NOW - 9_000, shellID: moved.replace('.out', '') },
      ], { [a]: LONG, [sub]: LONG, [found]: LONG, [b]: LONG, [unnamed]: 'hi\n', [moved]: OTHER });
      assert.deepEqual(await goes(data, 'ses_a'), [a, sub, found, unnamed].sort());
      assert.deepEqual(await opencodeTalk(data, 'ses_a'), ['ses_a', 'ses_sub']);
    });

    it('a conversation of OpenCode 1 that OpenCode 2 took over and deleted: what is left of it goes, too, and no byte of it stays; the others are as they were', async () => {
      const call = { session: 'ses_a', start: NOW - 50_010, end: NOW - 49_000 };
      const data = records2(records([['ses_a'], ['ses_sub', 'ses_a'], ['ses_b']], [{ ...call, shown: 'SECRET-ONE' }], {}), [['ses_a'], ['ses_sub', 'ses_a'], ['ses_b']], [{ ...call, shown: 'SECRET-TWO' }]);
      const bytes = () => ['', '-wal'].map((x) => (existsSync(join(data, `opencode.db${x}`)) ? readFileSync(join(data, `opencode.db${x}`), 'latin1') : '')).join('');
      assert.match(bytes(), /SECRET-ONE/);
      await opencodeDrop(data, await opencodeTalk(data, 'ses_a'));
      await opencodeRewrite(data);
      assert.doesNotMatch(bytes(), /SECRET-|ses_a|ses_sub/);
      const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'), { readOnly: true });
      const count = (t: string) => db.prepare(`SELECT count(*) n FROM ${t}`).get()!.n;
      assert.deepEqual(['session', 'session_v2', 'session_message', 'session_part', 'event', 'event_sequence', 'kv'].map(count), [1, 1, 1, 0, 1, 1, 1]);
      db.close();
      await opencodeDrop(data, []);
    });
  });
});

describe('a conversation OpenCode 1 went on with after OpenCode 2 took it over', { skip: sqlite ? false : 'this Node has no SQLite' }, () => {
  it('is known by its messages; before the takeover, or without one, none is', async () => {
    const data = empty();
    assert.equal(await opencodeBehind(data, 'ses_a'), false, 'no database');
    const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'));
    db.exec('CREATE TABLE session (id text PRIMARY KEY, parent_id text); CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL)');
    const message = (session: string, at: number): unknown => db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(`msg_${++n}`, session, at);
    message('ses_a', NOW - 5000);
    message('ses_b', NOW - 5000);
    assert.equal(await opencodeBehind(data, 'ses_a'), false, 'only OpenCode 1 was there');
    db.exec(`CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL, time_updated integer NOT NULL); INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"completed"}', ${NOW - 1000}), ('x', '1', 0)`);
    assert.equal(await opencodeBehind(data, 'ses_a'), false);
    message('ses_b', NOW);
    assert.deepEqual([await opencodeBehind(data, 'ses_a'), await opencodeBehind(data, 'ses_b')], [false, true]);
    db.close();
  });
});

describe('what a program of Qwen Code left about itself when it was ended by force', () => {
  it('goes with the conversation it had; those of others, and what is no such note, stay', async () => {
    const home = mkdtempSync(join(tmpdir(), 'k-unit-records-'));
    assert.deepEqual(qwenPrograms(home, 'talk-1'), []);
    mkdirSync(join(home, 'sessions', 'folder.json'), { recursive: true });
    const note = (f: string, id: string): void => writeFileSync(join(home, 'sessions', f), JSON.stringify({ schemaVersion: 1, pid: 1, sessionId: id, cwd: '/p' }, null, 2));
    note('1-a.json', 'talk-1');
    note('2-b.json', 'talk-1');
    note('3-c.json', 'talk-11');
    writeFileSync(join(home, 'sessions', 'talk.txt'), '"talk-1"');
    const its = qwenPrograms(home, 'talk-1');
    assert.deepEqual(its.map((f) => basename(f)).sort(), ['1-a.json', '2-b.json']);
    await removeFiles(its);
    assert.deepEqual(readdirSync(join(home, 'sessions')).sort(), ['3-c.json', 'folder.json', 'talk.txt']);
  });
});
