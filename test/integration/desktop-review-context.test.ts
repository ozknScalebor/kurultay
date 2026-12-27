import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { until } from '../desktop-agent.js';
import { fakeHost, HOST_KINDS, type FakeHost } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';

/**
 * What was said on a merge request, with the lines of the change each comment stands on (as the
 * merge request's page shows them) and the comment's own link: a comment on an added line, on a
 * removed one, on a line the change does not show, a general one, a comment made on an earlier
 * commit (the change as it was then), a server without /diffs and a server that fails to give
 * the change – on each git server (GitLab, Azure DevOps Server).
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-context-home-' });
process.env.KURULTAY_HOME = home;

type Code = Array<{ old?: number; line?: number; kind: string; text: string }>;
type Detail = { mr: { sha: string }; error?: string; discussions: Array<{ id: string; path?: string; line?: number; oldLine?: number; outdated: boolean; code?: Code; url?: string; notes: Array<{ id: number; body: string }> }> };

const LINES = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
const file = (change: (l: string[]) => void) => {
  const l = [...LINES];
  change(l);
  return `${l.join('\n')}\n`;
};
const show = (c?: Code) => (c ?? []).map((l) => `${l.old ?? ''}|${l.line ?? ''}|${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`);

for (const kind of HOST_KINDS) describe(`desktop service: the lines a comment on a merge request stands on (${kind})`, () => {
  let gl: FakeHost;
  const svcs: DesktopService[] = [];
  const service = () => {
    const s = new DesktopService({ startupRetryMs: 1, updateExe: null, reviewListTtlMs: 0 });
    svcs.push(s);
    return s;
  };
  const get = (svc: DesktopService) => svc.call('reviews.get', { id: gl.id(1), refresh: true }) as Promise<Detail>;
  let first = '';

  before(async () => {
    gl = await fakeHost(kind, { files: { 'src/a.txt': `${LINES.join('\n')}\n`, 'src/b.txt': 'b\n' }, me: 'ozkan' });
    // line 12 changed, a line added after 14, line 20 removed
    first = gl.commit('feat/a', { 'src/a.txt': file((l) => { l[11] = 'line 12 changed'; l.splice(14, 0, 'a new line'); l.splice(20, 1); }) }, 'Change a');
    gl.open({ iid: 1, title: 'Change a', author: 'ali', branch: 'feat/a' });
    const pos = (p: { line?: number; oldLine?: number }) => ({ path: 'src/a.txt', head: first, ...p });
    gl.say(1, 'ayse', 'Why this change?', pos({ line: 12 }), [['ali', 'Because.']]);
    gl.say(1, 'ayse', 'This line was needed.', pos({ oldLine: 20 }));
    gl.say(1, 'ayse', 'A general remark.');
    gl.say(1, 'ayse', 'On a line the change does not show.', pos({ line: 1, oldLine: 1 }));
    gl.say(1, 'ayse', 'On a file the change does not have.', { path: 'src/b.txt', line: 1, oldLine: 1, head: first });
    gl.say(1, 'ayse', 'The added one.', pos({ line: 15 }));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://127.0.0.1:9/v1', endpointName: 'e', models: ['m'], [kind]: { url: gl.url, token: gl.token } }));
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await gl?.close();
  });

  it('shows the commented line last, the lines of the hunk above it (removed ones too), both line numbers, and the comment\'s link', async () => {
    const d = await get(service());
    assert.equal(d.error, undefined);
    const [added, removed, general, hidden, otherFile, newLine] = d.discussions;
    // an added line that replaced one: the context above, the removed line, then the commented one
    assert.deepEqual(show(added!.code), ['9|9| line 9', '10|10| line 10', '11|11| line 11', '12||-line 12', '|12|+line 12 changed']);
    // a removed line: named by its old number only
    assert.deepEqual([removed!.line, removed!.oldLine], [undefined, 20]);
    assert.deepEqual(show(removed!.code).at(-1), '20||-line 20');
    assert.ok(show(removed!.code).length > 1 && show(removed!.code).length <= 6, show(removed!.code).join(' / '));
    // a plain added line
    assert.deepEqual(show(newLine!.code).at(-1), '|15|+a new line');
    assert.deepEqual(show(newLine!.code).at(-2), '14|14| line 14');
    // nothing to show: a general comment, a line outside the hunks, a file outside the change
    assert.deepEqual([general!.code, hidden!.code, otherFile!.code], [undefined, undefined, undefined]);
    assert.deepEqual([general!.path, hidden!.path], [undefined, 'src/a.txt']);
    // each discussion links to its first comment on the server
    for (const x of d.discussions) assert.equal(x.url, kind === 'gitlab' ? `${gl.webUrl(1)}#note_${x.notes[0]!.id}` : `${gl.webUrl(1)}?discussionId=${x.id}`);
    assert.equal(new Set(d.discussions.map((x) => x.url)).size, d.discussions.length);
    assert.equal(added!.notes.length, 2, 'the reply stays with its discussion');
  });

  it('reads the change once for all comments of a merge request, and again only when asked anew', async () => {
    const svc = service();
    const asked = () => gl.changeReads(1);
    const before = asked();
    await get(svc);
    assert.equal(asked() - before, 1, 'one read for five comments on lines');
    await get(svc);
    assert.equal(asked() - before, 1, 'the same commit: not read again');
  });

  it('a comment made on an earlier commit shows the change as it was then; a new one shows the change of now', async () => {
    const second = gl.commit('feat/a', { 'src/a.txt': file((l) => { l[11] = 'line 12 changed again'; l.splice(14, 0, 'a new line'); l.splice(20, 1); l[26] = 'line 26 too'; }) }, 'Change a again');
    gl.sync(1);
    gl.say(1, 'ayse', 'And this one?', { path: 'src/a.txt', line: 12, head: second });
    const svc = service();
    const d = await get(svc);
    assert.equal(d.mr.sha, second);
    const old = d.discussions[0]!;
    const now = d.discussions.at(-1)!;
    assert.deepEqual([old.outdated, now.outdated], [true, false]);
    assert.equal(show(old.code).at(-1), '|12|+line 12 changed', 'the text the comment was made on, not the one of now');
    assert.equal(show(now.code).at(-1), '|12|+line 12 changed again');
    if (kind === 'gitlab') {
      assert.ok(gl.gl!.hits.some((h) => /\/merge_requests\/1\/versions$/.test(h)) && gl.gl!.hits.some((h) => /\/merge_requests\/1\/versions\/1$/.test(h)));
      // a commit the server has no version of: the comment is shown without lines
      gl.say(1, 'ayse', 'From a version that is gone.', { path: 'src/a.txt', line: 12, head: '0'.repeat(40) });
      const gone = (await get(svc)).discussions.at(-1)!;
      assert.deepEqual([gone.outdated, gone.code, gone.notes[0]!.body], [true, undefined, 'From a version that is gone.']);
    }
  });

  if (kind === 'gitlab') {
    it('a server without /diffs (an older GitLab) gives the same lines through /changes', async () => {
      gl.gl!.noDiffs = true;
      try {
        const d = await get(service());
        assert.equal(d.error, undefined);
        assert.equal(show(d.discussions.find((x) => x.notes[0]!.body === 'And this one?')!.code).at(-1), '|12|+line 12 changed again');
        assert.ok(gl.gl!.hits.some((h) => /\/merge_requests\/1\/changes$/.test(h)));
      } finally {
        gl.gl!.noDiffs = false;
      }
    });
  }

  it('a server that fails to give the change: the comments are shown without their lines, and the next look tries again', async () => {
    const svc = service();
    gl.fail({ change: 500 });
    try {
      const d = await get(svc);
      assert.equal(d.error, undefined, 'what was said is still read');
      assert.ok(d.discussions.length >= 7);
      assert.ok(d.discussions.every((x) => x.code === undefined));
      assert.ok(d.discussions.every((x) => x.url));
    } finally {
      gl.fail(undefined);
    }
    // (a server slow to answer: the screen shows what is known first)
    const code = async () => (await get(svc)).discussions.find((x) => x.notes[0]!.body === 'And this one?')!.code;
    assert.equal(show(await until(code, 20_000, 'the lines, the failed read was not kept')).at(-1), '|12|+line 12 changed again');
  });
});
