import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { after, before, describe, it as test } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { removalsDone } from '../../src/util/remove.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';

/**
 * Where a review reads the project: the first copy comes from the person's own folder when they have it open here, the
 * next reviews go on with that copy, each in a folder of its own that is there only while the review runs – and what is
 * being reviewed stands in a group of its own – on each git server (GitLab, Azure DevOps Server).
 */

const home = tmpProject({}, { prefix: 'k-review-folder-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
mkdirSync(home, { recursive: true });

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const has = (cwd: string, sha: string): boolean => {
  try {
    git(cwd, 'cat-file', '-e', sha);
    return true;
  } catch {
    return false;
  }
};

type Item = { iid: number; group: string; running: boolean };
type Detail = { group: string; running: boolean; review?: ReviewState };

/** the first and the last scenario of each part – part 2: a folder or a copy that is damaged, or does not go together with the server */
const PARTS = { 1: [1, 4], 2: [5, Infinity] };
/** the suite on one git server: each server's parts in a test file of their own (a file has two minutes) */
export const reviewFolderSuite = (kind: HostKind, part: keyof typeof PARTS = 1) => describe(`desktop service: the folder a review reads (${kind}, part ${part})`, () => {
  let n = 0;
  const it: typeof test = ((...args: Parameters<typeof test>) => (++n >= PARTS[part][0]! && n <= PARTS[part][1]! ? test(...args) : undefined)) as typeof test;
  let gl: FakeHost;
  let mock: MockServerHandle;
  let script: (step: number, said: string) => MockReply | undefined;
  const svcs: DesktopService[] = [];
  /** what the reviews said they do, by merge request */
  const phases = new Map<number, string[]>();
  const service = async (...projects: string[]) => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewLateMs: 500 });
    svcs.push(s);
    await s.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(gl.token) } });
    for (const p of ((await s.call('projects.list')) as Array<{ path: string }>)) await s.call('projects.remove', { path: p.path });
    for (const path of projects) await s.call('projects.add', { path });
    const { reviews } = s as unknown as { reviews: { save(st: ReviewState): void } };
    const save = reviews.save.bind(reviews);
    reviews.save = (st) => {
      const all = phases.get(st.iid) ?? phases.set(st.iid, []).get(st.iid)!;
      if (st.phase && all.at(-1) !== st.phase) all.push(st.phase);
      save(st);
    };
    return s;
  };
  const until = async <T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string): Promise<T> => {
    for (const end = Date.now() + 60_000; ;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const get = (svc: DesktopService, iid: number) => svc.call('reviews.get', { id: gl.id(iid), refresh: true }) as Promise<Detail>;
  const groups = async (svc: DesktopService) => Object.fromEntries(((await svc.call('reviews.list', { refresh: true })) as { items: Item[] }).items.map((m) => [m.iid, m.group]));
  const start = (svc: DesktopService, iid: number) => svc.call('reviews.start', { id: gl.id(iid) });
  const ended = (svc: DesktopService, iid: number) => until(async () => { const d = await get(svc, iid); return !d.running && d; }, `the end of the review of !${iid}`);
  const trees = () => (existsSync(join(home, 'reviews', 'trees')) ? readdirSync(join(home, 'reviews', 'trees')) : []);
  const clone = () => join(home, 'reviews', 'repos', gl.dir);
  const finish = (summary: string): MockReply => ({ content: '', toolCall: { name: 'finish', args: { summary } } });
  /** the reviewer waits until it is let go */
  const held = () => {
    let release = () => {};
    const wait = new Promise<void>((r) => (release = r));
    script = () => ({ ...finish('Tamam.'), after: wait }) as MockReply;
    return () => release();
  };
  /** the person's folder: a clone with a commit that is on no server */
  let mine = '';
  const theirs = (name: string): string => {
    const dir = join(tmpProject({}, { prefix: 'k-review-folder-' }), name);
    // (the fake server's address is answered by this process: it cannot be waited for here)
    git(home, 'clone', '-q', gl.bare, dir);
    git(dir, 'remote', 'set-url', 'origin', gl.repoUrl);
    git(dir, 'checkout', '-q', '-b', 'mine');
    writeFileSync(join(dir, 'mine.txt'), 'not pushed\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'mine');
    writeFileSync(join(dir, 'mine.txt'), 'being changed\n');
    mine = git(dir, 'rev-parse', 'HEAD');
    return dir;
  };
  const looks = (dir: string) => [git(dir, 'for-each-ref'), git(dir, 'status', '--porcelain', '--branch'), git(dir, 'worktree', 'list'), readFileSync(join(dir, '.git', 'config'), 'utf8')].join('\n');
  /** a file of the folder's history is no longer there (a disk fault, an antivirus) – or there, with nothing in it (the computer went down) */
  const gone = (dir: string, what: string, empty = false) => {
    // (a repository just cloned from a folder has its files as they are there, else in a pack)
    const pack = join(dir, '.git', 'objects', 'pack');
    const packs = readdirSync(pack).filter((f) => f.endsWith('.pack')).map((f) => readFileSync(join(pack, f)));
    for (const f of readdirSync(pack)) rmSync(join(pack, f), { force: true });
    for (const p of packs) execFileSync('git', ['unpack-objects', '-q'], { cwd: dir, input: p });
    const blob = git(dir, 'rev-parse', what);
    const file = join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
    // (taken away first: the copy and the folder it was made from may have it as one file)
    unlinkSync(file);
    if (empty) writeFileSync(file, '');
  };
  /** a file as git has it (in the folder its lines may end another way) */
  const text = (dir: string, what: string) => git(dir, 'show', what);
  const nothingYet = async () => {
    await removalsDone();
    // (its reviews, too: one that fails leaves the one before it in the list)
    for (const d of ['repos', 'trees', 'state']) rmSync(join(home, 'reviews', d), { recursive: true, force: true, maxRetries: 5 });
    phases.clear();
  };

  before(async () => {
    gl = await fakeHost(kind, { files: { 'README.md': '# app\n', 'src/a.py': 'A = 1\n', 'big.txt': Array.from({ length: 4000 }, (_, i) => `line ${i} ${(i * 7919) % 104729}`).join('\n') }, me: 'ozkan' });
    for (const iid of [1, 2, 3]) {
      gl.commit(`feat/${iid}`, { 'src/a.py': `A = ${iid + 1}\n` }, `Change ${iid}`);
      gl.open({ iid, title: `Change ${iid}`, author: 'ali', branch: `feat/${iid}` });
    }
    mock = await startMockServer([{ id: 'reviewer', quality: 'good' as const, tools: true, ctx: 65_536, handler: (r: MockRequest) => {
      const said = String(r.messages[r.messages.map((m) => m.role).lastIndexOf('user')]?.content ?? '');
      return reviewerTurn(r, /You review a merge request/, (step) => script(step, said), () => undefined);
    } }]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await gl?.close();
    await nothingYet();
    rmSync(join(home, 'reviews'), { recursive: true, force: true, maxRetries: 5 });
  });

  it('the project is open here: it is copied from there once; two reviews at once read a folder each and stand under Reviewing; both folders go with their reviews, and the copy stays for the next one', async () => {
    const dir = theirs('app');
    const before = looks(dir);
    const svc = await service(dir);
    assert.deepEqual(await groups(svc), { 1: 'unreviewed', 2: 'unreviewed', 3: 'unreviewed' });
    const release = held();
    // one waits for its turn: that is not a review that runs
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    await svc.call('reviews.queue', { id: gl.id(3), label: '!3' });
    await Promise.all([start(svc, 1), start(svc, 2)]);
    assert.deepEqual(await groups(svc), { 1: 'reviewing', 2: 'reviewing', 3: 'unreviewed' });
    await until(() => [1, 2].every((iid) => phases.get(iid)?.includes('reviewing')), 'both to read');
    assert.equal((await get(svc, 1)).group, 'reviewing');
    assert.deepEqual(trees().sort(), [1, 2].map((iid) => `${gl.dir}-${iid}`));
    for (const iid of [1, 2]) assert.equal(readFileSync(join(home, 'reviews', 'trees', `${gl.dir}-${iid}`, 'src', 'a.py'), 'utf8').trim(), `A = ${iid + 1}`);
    // the first one that had its turn made the copy, the other one took it
    const copying = 'copying the project from your folder – only the first time';
    assert.equal([1, 2].filter((iid) => phases.get(iid)!.includes(copying)).length, 1, JSON.stringify([...phases]));
    assert.ok(![...phases.values()].flat().some((p) => p.startsWith('downloading')));
    assert.ok(has(clone(), mine), 'copied from the folder: what is on no server is in it');
    assert.equal(git(clone(), 'branch', '-a', '--contains', mine), '', '… and no branch leads to it');
    assert.equal(git(clone(), 'remote', 'get-url', 'origin'), git(dir, 'remote', 'get-url', 'origin'));
    release();
    for (const iid of [1, 2]) assert.deepEqual([(await ended(svc, iid)).review!.status, (await ended(svc, iid)).review!.error], ['draft', undefined]);
    assert.deepEqual(await groups(svc), { 1: 'draft', 2: 'draft', 3: 'unreviewed' });
    await until(() => !trees().length, 'their folders to go');
    assert.ok(existsSync(join(clone(), '.git')));
    assert.equal(looks(dir), before, 'the person\'s folder is as it was');

    // the next one: nothing is copied, only what is new is fetched – also with the person's folder gone
    phases.clear();
    await svc.call('projects.remove', { path: dir });
    gl.commit('feat/1', { 'src/a.py': 'A = 20\n' }, 'Another');
    gl.sync(1);
    script = () => finish('Tamam.');
    await start(svc, 1);
    assert.equal((await ended(svc, 1)).review!.status, 'draft');
    assert.ok(!phases.get(1)!.some((p) => /copying|downloading/.test(p)), JSON.stringify(phases.get(1)));
    await until(() => !trees().length, 'its folder to go');
  });

  it('a review that is stopped: its folder goes, too – what the app left when it was closed goes with the next look at the list', async () => {
    const svc = await service();
    const release = held();
    await start(svc, 2);
    await until(() => trees().length === 1 && phases.get(2)?.at(-1) === 'reviewing', 'the review to read');
    // of an earlier version, or of an app that was ended: of a merge request that is still open
    const left = join(home, 'reviews', 'trees', `${gl.dir}-3`);
    mkdirSync(left, { recursive: true });
    writeFileSync(join(left, 'a.txt'), 'a');
    await groups(svc);
    await until(() => !existsSync(left), 'what was left to go');
    assert.deepEqual(trees(), [`${gl.dir}-2`], 'the one that is read stays');
    await svc.call('reviews.stop', { id: gl.id(2) });
    assert.equal((await ended(svc, 2)).running, false);
    release();
    await until(() => !trees().length, 'the folder of the stopped one to go');
    // (started again at once: it waits until the old folder is away, and has one of its own)
    script = () => finish('Tamam.');
    await start(svc, 2);
    const d = await ended(svc, 2);
    assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
    assert.notEqual((await groups(svc))[2], 'reviewing');
    await until(() => !trees().length, 'its folder to go');
  });

  it('another project is open here, or none: it comes from the server, as ever', async () => {
    await nothingYet();
    const other = tmpProject({ 'b.txt': 'b\n' }, { git: true });
    git(other, 'remote', 'add', 'origin', 'https://git.example/team/other.git');
    const svc = await service(other);
    script = () => finish('Tamam.');
    await start(svc, 1);
    const d = await ended(svc, 1);
    assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
    assert.ok(phases.get(1)!.includes('downloading the project – only the first time'), JSON.stringify(phases.get(1)));
    assert.ok(!phases.get(1)!.some((p) => p.startsWith('copying')));
    assert.ok(!has(clone(), mine));
  });

  it('the old folder of a merge request is still being taken away when its next review starts: that waits for it', async () => {
    let letGo = () => {};
    const away = new Promise<void>((r) => (letGo = r));
    let taking = 0;
    const svc = await service();
    const { deps } = (svc as unknown as { reviews: { deps: { removeTree?: (dir: string) => Promise<void> } } }).reviews;
    deps.removeTree = async (dir) => {
      if (!taking++) await away;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    };
    script = () => finish('Tamam.');
    await start(svc, 1);
    await ended(svc, 1);
    await until(() => taking === 1, 'the removal to begin');
    phases.delete(1);
    await start(svc, 1);
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!phases.get(1)?.includes('reviewing'), JSON.stringify(phases.get(1)));
    letGo();
    const d = await ended(svc, 1);
    assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
    await until(() => !trees().length, 'its folder to go');
  });

  it('the person\'s folder does not have a file it should have: the copy cannot take in what is new, and is completed from the server', async () => {
    await nothingYet();
    const dir = theirs('app-damaged');
    // the server changed a line of a long file: it sends only that line, for whom has the rest
    gl.commit('feat/2', { 'big.txt': `${text(dir, 'HEAD:big.txt')}\nlast` }, 'A line more');
    gl.sync(2);
    gone(dir, 'HEAD:big.txt');
    const svc = await service(dir);
    script = () => finish('Tamam.');
    await start(svc, 2);
    const d = await ended(svc, 2);
    assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
    assert.deepEqual(phases.get(2)!.filter((p) => /copying|downloading/.test(p)).map((p) => p.split(' ')[0]), ['copying', 'downloading'], `${basename(dir)}: ${JSON.stringify(phases.get(2))}`);
    assert.ok(has(clone(), git(gl.bare, 'rev-parse', 'main:big.txt')));
  });

  it('a tag of the person\'s does not go together with a new one of the server\'s, and git refuses the fetch: it goes, from the copy', async () => {
    await nothingYet();
    const dir = theirs('app-tag');
    git(dir, 'tag', 'one/mine');
    git(gl.bare, 'tag', 'one', 'main');
    try {
      const svc = await service(dir);
      script = () => finish('Tamam.');
      await start(svc, 1);
      const d = await ended(svc, 1);
      assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
      assert.deepEqual(phases.get(1)!.filter((p) => /copying|downloading/.test(p)).map((p) => p.split(' ')[0]), ['copying'], JSON.stringify(phases.get(1)));
      assert.deepEqual([git(clone(), 'tag'), git(dir, 'tag')], ['one', 'one/mine']);
    } finally {
      git(gl.bare, 'tag', '-d', 'one');
    }
  });

  it('the person\'s folder lacks a file nobody had asked for: the first review that needs it gets it from the server – beside what is there, when somebody works on the copy', async () => {
    await nothingYet();
    const dir = theirs('app-gap');
    gone(dir, 'origin/feat/2:src/a.py');
    const svc = await service(dir);
    script = () => finish('Tamam.');
    await start(svc, 1);
    assert.deepEqual((await ended(svc, 1)).review!.status, 'draft');
    writeFileSync(join(clone(), 'here'), '');
    await start(svc, 2);
    const d = await ended(svc, 2);
    assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined]);
    assert.ok(phases.get(2)!.some((p) => /its copy here is not complete/.test(p)), JSON.stringify(phases.get(2)));
    assert.ok(!existsSync(join(clone(), 'here')), 'nobody is on it: it is made anew');
    assert.ok(has(clone(), git(dir, 'rev-parse', 'origin/feat/2:src/a.py')));
    await until(() => !trees().length, 'its folder to go');

    // a file of the copy itself is damaged, and it cannot take in what is new – and somebody works on it (Fix with AI, on a
    // project that is not open here)
    writeFileSync(join(clone(), 'here'), '');
    const fix = join(tmpProject({}, { prefix: 'k-review-folder-' }), 'fix');
    git(clone(), 'worktree', 'add', '--quiet', '--detach', fix, 'origin/main');
    writeFileSync(join(fix, 'fix.txt'), 'on no server\n');
    git(fix, 'add', '-A');
    git(fix, 'commit', '-qm', 'fix');
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    gone(clone(), 'refs/remotes/origin/feat/3:big.txt', true);
    gl.commit('feat/3', { 'big.txt': `${text(dir, 'HEAD:big.txt')}\none more` }, 'A line more');
    gl.sync(3);
    await start(svc, 3);
    const e = await ended(svc, 3);
    assert.deepEqual([e.review!.status, e.review!.error], ['draft', undefined]);
    assert.ok(phases.get(3)!.some((p) => /its copy here is not complete/.test(p)), JSON.stringify(phases.get(3)));
    assert.ok(existsSync(join(clone(), 'here')), 'nothing was taken away');
    assert.equal(git(fix, 'log', '-1', '--format=%s'), 'fix');
    assert.equal(git(fix, 'status', '--porcelain'), '');
    assert.deepEqual(readdirSync(join(home, 'reviews', 'repos')), [gl.dir], 'what was brought beside it is gone');
  });

  it('what is damaged is on no server any more – a tag of the person\'s own in their folder, a merged branch in the copy: one download mends it, and the next review needs none', async () => {
    await nothingYet();
    const dir = theirs('app-own');
    git(dir, 'tag', '-a', '-m', 'mine', 'my-tag', 'main');
    gone(dir, 'my-tag', true);
    const svc = await service(dir);
    script = () => finish('Tamam.');
    const review = async (iid: number, n: number) => {
      gl.commit(`feat/${iid}`, { 'src/a.py': `A = ${n}\n` }, `Now ${n}`);
      gl.sync(iid);
      phases.delete(iid);
      await start(svc, iid);
      const d = await ended(svc, iid);
      assert.deepEqual([d.review!.status, d.review!.error], ['draft', undefined], `${n}`);
      await until(() => !trees().length, 'its folder to go');
      return phases.get(iid)!.filter((p) => /copying|downloading/.test(p)).map((p) => p.split(' ')[0]);
    };
    assert.deepEqual(await review(1, 41), ['copying', 'downloading']);
    assert.deepEqual(await review(1, 42), []);
    // (merged as one commit, and its branch deleted)
    const last = git(gl.bare, 'rev-parse', 'feat/1');
    gone(clone(), last, true);
    git(gl.bare, 'update-ref', '-d', 'refs/heads/feat/1');
    try {
      assert.deepEqual(await review(2, 43), ['downloading']);
      assert.deepEqual(await review(2, 44), []);
    } finally {
      git(gl.bare, 'update-ref', 'refs/heads/feat/1', last);
    }
  });
});
