import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import { opencodeOutputs, qwenPrograms, removeFiles } from '../../src/agents/records.js';

/** The long outputs OpenCode writes into files: which of them go with a conversation. Its database is written here as it writes it. */
const sqlite = await import('node:sqlite').catch(() => undefined);
const NOW = Date.now();
const LONG = Array.from({ length: 300 }, (_, i) => `line ${i} of the attached document`).join('\n');
const OTHER = Array.from({ length: 300 }, (_, i) => `row ${i} of something else`).join('\n');

let n = 0;
/** a file's name as OpenCode makes it: the time in the first nine digits */
const name = (at: number): string => `tool_${(at % 2 ** 36).toString(16).padStart(9, '0')}001${String(++n).padStart(14, 'x')}`;

interface Call { session: string; start: number; end?: number; names?: string; shown?: string }

function records(sessions: Array<[id: string, parent?: string]>, calls: Call[], files: Record<string, string>, sep = '/'): string {
  const data = mkdtempSync(join(tmpdir(), 'k-unit-records-'));
  mkdirSync(join(data, 'tool-output'));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(data, 'tool-output', f), text);
  const db = new sqlite!.DatabaseSync(join(data, 'opencode.db'));
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE session (id text PRIMARY KEY, parent_id text); CREATE TABLE part (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, data text NOT NULL)');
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

    it('one output written into two files, only the second of them named: both go', async () => {
      const [first, second, before, after] = [name(NOW - 50_000), name(NOW - 49_999), name(NOW - 60_000), name(NOW - 10_000)];
      const data = records([['ses_a'], ['ses_b']], [
        { session: 'ses_a', start: NOW - 50_040, end: NOW - 49_950, names: second },
        { session: 'ses_b', start: NOW - 60_010, end: NOW - 59_000 },
      ], { [first]: LONG.slice(0, 5000), [second]: LONG, [before]: OTHER, [after]: OTHER });
      assert.deepEqual(await goes(data, 'ses_a'), [first, second].sort());
      // the same for the other one; what no call of either was at stays
      assert.deepEqual(await goes(data, 'ses_b'), [before]);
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

    it('two conversations at work at the same moment: what is in the file says whose it is', async () => {
      const [first, second, theirs, empty] = [name(NOW - 50_000), name(NOW - 49_999), name(NOW - 49_998), name(NOW - 49_997)];
      const data = records([['ses_a'], ['ses_b'], ['ses_d']], [
        { session: 'ses_a', start: NOW - 50_040, end: NOW - 49_900, names: second, shown: LONG.slice(-3000) },
        { session: 'ses_b', start: NOW - 50_050, shown: OTHER.slice(0, 3000) },
        { session: 'ses_d', start: NOW - 50_050, end: NOW - 49_900, shown: 'row 1' },
      ], { [first]: LONG.slice(0, 5000), [second]: LONG, [theirs]: OTHER, [empty]: '' });
      assert.deepEqual(await goes(data, 'ses_a'), [first, second].sort());
      assert.deepEqual(await goes(data, 'ses_b'), [theirs], 'a command still at work: known by what it showed');
      assert.deepEqual(await goes(data, 'ses_d'), [], 'a few words are no sign');
    });

    it('a name without a time: the file\'s own time counts', async () => {
      const data = records([['ses_a']], [{ session: 'ses_a', start: NOW - 1000, end: NOW + 60_000 }], { tool_other: LONG });
      assert.deepEqual(await goes(data, 'ses_a'), ['tool_other']);
      const over = records([['ses_a']], [{ session: 'ses_a', start: NOW - 2000, end: NOW - 1000 }], { tool_other: LONG });
      assert.deepEqual(await goes(over, 'ses_a'), []);
    });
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
