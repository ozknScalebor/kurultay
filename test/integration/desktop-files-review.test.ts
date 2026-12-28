import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { attachmentsDir, getAttachment, pathIn } from '../../src/attachments/store.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply, MockRequest } from '../../src/mock/server.js';
import { bytesOf, file } from '../attachment-files.js';
import { desktopAgentKit, git, reviewerTurn, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';

/**
 * Files with a note on a review (Git and Local) and in the chat of Fix with AI, against each git server: the reviewer
 * sees and reads them with nobody asked, a note given while it runs too; nothing of them goes to the server; and they
 * are gone with the note, the merge request, the work and the project – from the agent's own records as well.
 */
type File = { id: string; mark: string; name: string };
type Note = { id: string; text: string };
type Review = { status: string; findings: Array<{ text?: string; comment?: string; path: string }>; summary?: string; error?: string; unseen?: string };
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const LONG = `${'Bir satır kural metni.\n'.repeat(900)}LIMIT = 4821\n`;
const MATH = 'export const add = (a, b) => a + b;\n';

for (const kind of ['gitlab', 'azure'] as HostKind[]) {
  describe(`files with a review (${kind})`, () => {
    let kit: DesktopAgentKit;
    let host: FakeHost;
    let svc: DesktopService;
    let script: (step: number, r: MockRequest) => MockReply | undefined = () => undefined;
    const seen: MockRequest[] = [];
    const call = <T>(method: string, p: Record<string, unknown> = {}) => svc.call(method, p) as Promise<T>;
    const add = async (name: string, data?: string): Promise<File> => call('files.add', data === undefined ? { name, path: file(name) } : { name, data: Buffer.from(data) });
    const there = (f: File): boolean => existsSync(join(attachmentsDir(), f.id));
    const place = (f: File): string => pathIn(getAttachment(f.id)!);
    const read = (f: File): MockReply => ({ toolCall: { name: 'read_file', args: { path: place(f) } } });
    const finding = (path: string, line: number, comment: string): MockReply => ({ toolCall: { name: 'review_comment', args: { path, line, severity: 'major', comment } } });
    const finish = (summary: string): MockReply => ({ toolCall: { name: 'finish', args: { summary } } });
    const lastTool = (r: MockRequest): string => String([...r.messages].reverse().find((m) => m.role === 'tool')?.content ?? '').trim().split('\n').at(-1)!;
    /** every conversation the agents keep, whatever folder it was in */
    const records = (): string[] => {
      const d = join(kit.home, 'agent-homes');
      const own = existsSync(d) ? readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => /test-agent[\\/]sessions[\\/].+\.json$/.test(f)).map((f) => join(d, f)) : [];
      const p = join(kit.home, 'projects');
      return [...own, ...(existsSync(p) ? readdirSync(p, { recursive: true, encoding: 'utf8' }).filter((f) => /test-agent[\\/]sessions[\\/].+\.json$/.test(f)).map((f) => join(p, f)) : [])];
    };
    const withFile = (needle: string): string[] => records().filter((f) => readFileSync(f, 'utf8').includes(needle));
    const ended = (get: () => Promise<{ review?: Review | null }>) => until(async () => {
      const r = (await get()).review;
      return r && r.status !== 'running' ? r : undefined;
    }, 60_000, 'the end of the review');
    const mr = (iid: number) => call<{ review?: Review }>('reviews.get', { id: host.id(iid), refresh: true });

    before(async () => {
      kit = await desktopAgentKit(`k-int-files-${kind}`, [{ id: 'm1', ctx: 65_536, images: true }]);
      host = await fakeHost(kind, { files: { 'src/math.js': MATH, 'README.md': '# app\n' }, me: 'ozkan' });
      kit.script = ({ req, user, step }) => {
        const r = reviewerTurn(req, /You review a (change in a project|merge request)/, (n, q) => { seen.push(q); return script(n, q); });
        if (r) return r;
        if (user.includes('# Review comments on the merge request')) return say('Comment 1: do – as it says');
        return step === 0 && /belgeye göre/.test(user) ? write('src/math.js', `${MATH}export const LIMIT = 4821;\n`) : say('OK');
      };
      svc = kit.service({ reviewListTtlMs: 0 });
      await call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
      for (const iid of [1, 2]) {
        host.commit(`feat/${iid}`, { 'src/math.js': `${MATH}export var twice = (a) => a * ${iid + 1};\n` }, 'Add twice');
        host.open({ iid, title: `Add twice ${iid}`, description: 'Doubles.', author: 'ali', branch: `feat/${iid}` });
      }
      host.say(2, 'ayse', 'var → const', { path: 'src/math.js', line: 2 });
    });
    after(async () => {
      await kit?.close();
      await host?.close();
    });

    it('Git: the notes\' picture is seen and their document read, one given while it runs too; the note, the findings and the server have no mark; a note deleted takes its file, the merge request closed the rest', async () => {
      const [p, d, later] = [await add('picture.png'), await add('kurallar.txt', LONG), await add('ek.txt', 'EK KURAL')];
      const id = host.id(1);
      const notes = await call<Note[]>('reviews.addNote', { id, text: `Ekrana ve kurallara göre bak ${p.mark} ${d.mark}` });
      assert.equal(notes.length, 1);
      let open = (): void => undefined;
      const held = new Promise<void>((r) => (open = r));
      let limit = '';
      let told = '';
      script = (step, r) => {
        const last = String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
        if (/^\[Kurultay\] The person added a note/.test(last)) { told = last; return finish('Ek kuralla da baktım.'); }
        if (step === 0) return read(d);
        if (step === 1) { limit = lastTool(r); return finding('src/math.js', 2, 'twice is never reassigned: const.'); }
        return { ...finish('Baktım.'), after: held } as MockReply;
      };
      await call('reviews.start', { id });
      await until(() => limit, 60_000, 'the document read');
      // (the app may die now: the next start deletes what the reviewer keeps of the files)
      assert.equal((JSON.parse(readFileSync(join(kit.home, 'forget.json'), 'utf8')) as unknown[]).length, 1);
      await call('reviews.addNote', { id, text: `bunu da ${later.mark}` });
      const inside = (...at: string[]): string[] => (existsSync(join(kit.home, ...at)) ? readdirSync(join(kit.home, ...at)) : []);
      const [tree] = inside('reviews', 'trees');
      assert.ok(tree && inside('agent-homes').some((n) => n.startsWith(`${tree}-`)), JSON.stringify([tree, inside('agent-homes')]));
      open();
      const r = await ended(() => mr(1));
      assert.equal(limit, 'LIMIT = 4821');
      assert.equal(r.findings.length, 1, JSON.stringify(r));
      const first = seen.find((q) => JSON.stringify(q.messages).includes('Ekrana ve kurallara'))!;
      assert.deepEqual(first.images, [PICTURE]);
      assert.ok(told.includes('EK KURAL'), told);
      assert.ok(!JSON.stringify(seen.map((q) => q.messages)).includes('[[file:'));
      assert.ok(!JSON.stringify(r).includes('[[file:'), JSON.stringify(r));
      await until(() => !withFile('LIMIT = 4821').length && !withFile(PICTURE.slice(30, 200)).length, 20_000, 'the reviewer\'s records gone');
      await until(() => !inside('reviews', 'trees').includes(tree!), 20_000, 'its work tree gone');
      await until(() => !inside('agent-homes').some((n) => n.startsWith(`${tree}-`)), 20_000, 'and the reviewer\'s own folder for it');
      await call('reviews.publish', { id });
      assert.ok(host.posts().length > 0 && !JSON.stringify(host.posts()).includes('[[file:') && !JSON.stringify(host.posts()).includes('attached'), JSON.stringify(host.posts()));
      // the notes keep their files for the next review of it
      assert.ok([p, d, later].every(there));
      const all = await call<Note[]>('reviews.notes', { id });
      const mine = all.find((n) => n.text.includes(later.mark))!;
      await call('reviews.removeNote', { id, note: mine.id });
      assert.ok(!there(later) && there(p) && there(d));
      // not in the list any more, and open all the same: the token sees fewer projects, another server is set, a page moved
      host.unlisted.add(1);
      await call('reviews.list', { refresh: true });
      await pause(300);
      assert.ok(there(p) && there(d));
      // (nor when the server cannot say)
      host.shut(1);
      host.fail({ get: { iid: 1, status: 404 } });
      await call('reviews.list', { refresh: true });
      await pause(300);
      assert.ok(there(p) && there(d), 'they cannot be brought back: only when the server says it is over');
      host.fail(undefined);
      // the server has more open ones than are read: this one is over all the same
      if (host.gl) host.gl.endless = true;
      await call('reviews.list', { refresh: true });
      await until(() => !there(p) && !there(d), 20_000, 'the files of a closed merge request gone');
      if (host.gl) host.gl.endless = false;
      assert.deepEqual((await call<Note[]>('reviews.notes', { id })).map((n) => n.text), ['Ekrana ve kurallara göre bak (attached: picture.png) (attached: kurallar.txt)']);
    });

    it('Fix with AI: a file in its chat is read by the agent; the work pushed and closed, the file and the agent\'s folder are gone', async () => {
      const d = await add('kurallar.txt', LONG);
      const id = host.id(2);
      const r = await call<{ session: string }>('reviews.fix', { id });
      const s = await kit.ended(svc, r.session);
      await call('sessions.send', { id: r.session, text: `belgeye göre yaz ${d.mark}` });
      await until(async () => (await kit.session(svc, r.session)).turns.length === 2, 60_000, 'the second turn');
      const s2 = await kit.ended(svc, r.session);
      assert.equal(s2.turns[1].result?.status, 'done', JSON.stringify(s2.turns[1].result));
      assert.match(JSON.stringify(s2.turns[1].log), /1 file changed in the work tree/);
      const who = { project: s.project, session: r.session };
      const files = (await call<{ files: Array<{ path: string }> }>('git.status', who)).files.map((f) => f.path);
      assert.deepEqual(files, ['src/math.js'], 'nothing of the file in the work tree');
      assert.ok(withFile('LIMIT').length);
      // (a machine of the CI has no name for git)
      for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) git(s.project, 'config', k, v);
      await call('git.stage', { ...who, paths: files });
      assert.equal((await call<{ ok: boolean }>('git.commit', { ...who, message: 'feat: the limit' })).ok, true);
      const q = await call<{ answers?: { rows: Array<{ id: string }> }; closed?: boolean }>('git.push', who);
      const done = q.answers ? await call<{ closed?: boolean; error?: string }>('git.push', { ...who, answers: q.answers.rows.map((x) => ({ id: x.id, done: true })) }) : q;
      assert.equal(done.closed, true, JSON.stringify(done));
      assert.ok(!there(d));
      assert.ok(!existsSync(s.project));
      await until(() => !withFile('Bir satır kural').length, 20_000, 'the agent\'s record gone');
      assert.ok(!JSON.stringify([...host.replies(2)]).includes('[[file:'));
      assert.ok(!host.git(['log', '--all', '--format=%B'], host.bare).includes('[[file:'));
    });

    it('Local: a note\'s document is read, a picture seen; the project leaves Kurultay: gone, its own files stay', async () => {
      const [p, d] = [await add('picture.png'), await add('kurallar.txt', LONG)];
      const project = kit.project({ 'src/math.js': MATH });
      writeFileSync(join(project, 'src/math.js'), `${MATH}export var three = 3;\n`);
      await call('projects.add', { path: project });
      await call('reviews.addNote', { root: project, text: `${p.mark} ${d.mark}` });
      seen.length = 0;
      let limit = '';
      script = (step, r) => {
        if (step === 0) return read(d);
        if (step === 1) { limit = lastTool(r); return finding('src/math.js', 2, 'const.'); }
        return finish('Baktım.');
      };
      await call('local.start', { root: project });
      const r = await ended(() => call('local.get', { root: project }));
      assert.equal(limit, 'LIMIT = 4821', JSON.stringify(r));
      assert.deepEqual(seen[0].images, [PICTURE]);
      assert.equal(git(project, 'status', '--porcelain').trim(), 'M src/math.js');
      await until(() => !withFile('Bir satır kural').length, 20_000, 'the reviewer\'s record gone');
      assert.ok(there(p) && there(d));
      await call('projects.remove', { path: project });
      assert.ok(!there(p) && !there(d));
      assert.ok(readFileSync(join(project, 'src/math.js'), 'utf8').includes('three'));
    });

    it('a note\'s picture that the model does not get: said on the review\'s screen, not to the merge request; its server takes pictures again: seen, and nothing said', async () => {
      const [a, b] = [await add('picture.png'), await add('picture.png')];
      const project = kit.project({ 'src/math.js': MATH });
      writeFileSync(join(project, 'src/math.js'), `${MATH}export var three = 3;\n`);
      await call('projects.add', { path: project });
      await call('reviews.addNote', { root: project, text: `buna göre ${a.mark}` });
      host.commit('feat/3', { 'src/math.js': `${MATH}export var twice = (a) => a * 4;\n` }, 'Add twice');
      host.open({ iid: 3, title: 'Add twice 3', description: 'Doubles.', author: 'ali', branch: 'feat/3' });
      const id = host.id(3);
      await call('reviews.list', { refresh: true });
      await call('reviews.addNote', { id, text: `buna göre ${b.mark}` });
      script = () => finish('Baktım.');
      const runs = [['local.start', { root: project }, () => call<{ review?: Review }>('local.get', { root: project })], ['reviews.start', { id }, () => mr(3)]] as const;
      kit.models[0]!.images = 'mmproj';
      try {
        for (const [start, p, get] of runs) {
          seen.length = 0;
          await call(start, p);
          const r = await ended(get);
          assert.equal(r.unseen, 'm1 does not see pictures (its server refused one: “image input is not supported - hint: if this is unexpected, you may need to provide the mmproj”): it is told that they are there, not what is on them', start);
          assert.deepEqual([r.status === 'failed', seen[0].images], [false, []], JSON.stringify(r));
        }
        await call('reviews.publish', { id });
        assert.ok(!/mmproj/.test(JSON.stringify([...host.replies(3)])));
      } finally {
        kit.models[0]!.images = true;
      }
      for (const [start, p, get] of runs) {
        seen.length = 0;
        await call(start, p);
        const r = await ended(get);
        assert.deepEqual([r.unseen, seen[0].images], [undefined, [PICTURE]], start);
      }
      await call('projects.remove', { path: project });
    });

    it('its server is started anew while the review runs: a note that comes then gives it the pictures of the others, too', async () => {
      const project = kit.project({ 'src/math.js': MATH });
      writeFileSync(join(project, 'src/math.js'), `${MATH}export var three = 3;\n`);
      await call('projects.add', { path: project });
      await call('reviews.addNote', { root: project, text: `buna göre ${(await add('picture.png')).mark}` });
      let given!: () => void;
      const note = new Promise<void>((r) => { given = r; });
      script = () => (seen.length === 1 ? { ...finish('Baktım.'), after: note } : finish('Yine baktım.'));
      const get = (): Promise<{ review?: Review }> => call('local.get', { root: project });
      seen.length = 0;
      kit.models[0]!.images = 'mmproj';
      try {
        await call('local.start', { root: project });
        await until(() => seen.length, 30_000, 'the first request');
        kit.models[0]!.images = true;
        await call('reviews.addNote', { root: project, text: 'bir daha bak' });
        given();
        const r = await ended(get);
        assert.deepEqual([seen[0].images, seen.at(-1)!.images, r.unseen], [[], [PICTURE], undefined], JSON.stringify(r).slice(0, 1000));
      } finally {
        kit.models[0]!.images = true;
      }
      await call('projects.remove', { path: project });
    });

    it('only the pictures of the notes are said on the review\'s screen: not one the agent opened, nor one the model got before it', async () => {
      const project = kit.project({ 'src/math.js': MATH });
      copyFileSync(file('photo.jpg'), join(project, 'photo.jpg'));
      writeFileSync(join(project, 'src/math.js'), `${MATH}export var three = 3;\n`);
      await call('projects.add', { path: project });
      script = (n) => (n === 0 ? { toolCall: { name: 'read_file', args: { path: 'photo.jpg' } } } : finish('Baktım.'));
      const run = async (): Promise<[string | undefined, number[]]> => {
        seen.length = 0;
        await call('local.start', { root: project });
        const r = await ended(() => call<{ review?: Review }>('local.get', { root: project }));
        return [r.unseen, seen.map((x) => x.images.length)];
      };
      try {
        kit.models[0]!.images = 'mmproj';
        assert.deepEqual(await run(), [undefined, [0, 0]], 'no note at all');
        kit.models[0]!.images = 1;
        await call('reviews.addNote', { root: project, text: `buna göre ${(await add('picture.png')).mark}` });
        assert.deepEqual(await run(), [undefined, [1, 1]]);
        assert.deepEqual(seen[0].images, [PICTURE]);
        assert.notDeepEqual(seen[1].images, [PICTURE], 'the note\'s one was left out then');
      } finally {
        kit.models[0]!.images = true;
        await call('projects.remove', { path: project });
      }
    });

    it('eleven files with a review\'s note are refused; the project\'s folder is never written to', async () => {
      const l = await Promise.all(Array.from({ length: 11 }, (_x, i) => add(`${i}.txt`, `${i}`)));
      await assert.rejects(call('reviews.addNote', { id: host.id(2), text: l.map((f) => f.mark).join(' ') }), /11 files are attached, and a message takes 10 at most – remove 1$/);
      mkdirSync(join(kit.home, 'x'), { recursive: true });
      assert.ok(l.every(there));
    });
  });
}
