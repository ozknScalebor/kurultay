import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { startMockServer, type MockReply, type MockRequest } from '../../src/mock/server.js';
import { bytesOf } from '../attachment-files.js';
import { TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';
import { jiraFiles } from '../jira-attachments.js';
import { closers, fakeServers, git, remote, until, type FakeIssue } from './jira-fixtures.js';

/**
 * `kurultay jira` with files attached to the issue: the agent gets them as in the desktop app. Nobody goes on with that
 * conversation, so they and the agent's record of it are gone when the command ends.
 */
const BIN = fileURLToPath(new URL('../../../bin/kurultay.js', import.meta.url));
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;

const issue: FakeIssue = { key: 'CL-1', summary: 'Write the limit', description: 'As in the files.' };
const files = jiraFiles();

describe('kurultay jira: the files of an issue', () => {
  it('the model that sees gets the picture and the texts, one attached while it works too; nothing of them is left when it ends, and the next run has them again', async () => {
    const pic = files.attach({ fields: issue }, 'ekran.png', bytesOf('picture.png'), { type: 'image/png' });
    files.attach({ fields: issue }, 'eski.doc', bytesOf('old.doc'), { type: 'application/msword' });
    files.attach({ fields: issue }, 'arsiv.zip', Buffer.from('PK'), { type: 'application/zip' });
    let late = '';
    const seen: Array<{ model: string; user: string; images: string[] }> = [];
    const model = (id: string) => ({ id, quality: 'good' as const, tools: true, ctx: 65_536, latencyMs: 5, images: id === 'cli-eyes', handler: (r: MockRequest): MockReply | undefined => {
      if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
      const at = r.messages.map((m) => m.role).lastIndexOf('user');
      const user = String(r.messages[at]?.content ?? '');
      seen.push({ model: id, user, images: r.images });
      if (r.messages.length > at + 1) return { content: 'Written.' };
      late ||= files.attach({ fields: issue }, 'ek.txt', 'EK = 7', { type: 'text/plain' });
      // (until the look at the issue has fetched it)
      return { content: '', after: until(() => files.asked(late) > 0, 20_000).then(() => new Promise((go) => setTimeout(go, 300))), toolCall: { name: 'write_file', args: { path: /EK = 7/.test(user) ? 'ek.txt' : 'limit.txt', content: `${seen.length}\n` } } };
    } });
    const mock = await startMockServer([model('cli-blind'), model('cli-eyes')]);
    closers.push(() => void mock.close());
    const bare = remote();
    const fake = await fakeServers([issue], undefined, files);
    const home = tmpProject({});
    const cfg = join(home, 'config.json');
    writeFileSync(cfg, JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url }], skills: { includeUser: false }, jira: { url: fake.url, token: 't', pollSeconds: 0.2 }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl', workDir: join(home, 'work') } }));
    const run = (...args: string[]): Promise<string> => new Promise((done) => {
      execFile(process.execPath, [BIN, ...args, '--config', cfg], { cwd: home, env: { ...process.env, NO_COLOR: '1', HOME: home, USERPROFILE: home, KURULTAY_HOME: home, KURULTAY_TEST_AGENT: TEST_AGENT }, timeout: 110_000 }, (_e, stdout, stderr) => done(stdout + stderr));
    });
    const cli = (): Promise<string> => run('jira', '--issue', 'CL-1');
    // (which model sees is what its test found out)
    await run('probe');
    const out = await cli();
    assert.match(out, /merge_requests\/7/, out);
    const first = seen[0];
    assert.equal(first.model, 'cli-eyes', 'Auto: one that sees');
    assert.deepEqual(first.images, [PICTURE]);
    assert.ok(first.user.includes('1.250,00 TL') && first.user.includes('Not read: arsiv.zip (a packed file: what is in it is not read)'), first.user.slice(-2500));
    assert.ok(seen.some((s) => s.user.includes('EK = 7')), out);
    assert.match(out, /arsiv\.zip \(attached to the issue\) is not read: a packed file/);
    assert.ok(!out.includes('[[file:'), out);
    // nothing is left: not the files, not the agent's conversation, not a mark in the state
    const left = (needle: string | Buffer): string[] => readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(join(home, f)).isFile() && readFileSync(join(home, f)).includes(needle));
    const at = join(home, 'attachments');
    assert.deepEqual(existsSync(at) ? readdirSync(at) : [], []);
    for (const x of ['1.250,00 TL', 'EK = 7', PICTURE.slice(200, 300), '[[file:']) assert.deepEqual(left(x), [], String(x));
    const branch = git(bare, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.includes('CL-1'))!;
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${branch}`).trim().split('\n').sort(), ['ek.txt', 'limit.txt']);
    // more is asked for: they are fetched again, and not told as new
    issue.comments = [...(issue.comments ?? []), { id: '900', body: '@kurultay do more', created: '' }];
    seen.length = 0;
    const again = await cli();
    assert.ok(seen.length, again);
    assert.deepEqual(seen[0].images, [PICTURE]);
    assert.ok(seen[0].user.includes('1.250,00 TL') && seen[0].user.includes('EK = 7') && !/since then|did not have/.test(seen[0].user), seen[0].user.slice(-2500));
    assert.equal(files.asked(pic), 2);
    assert.deepEqual(existsSync(at) ? readdirSync(at) : [], []);
    // the desktop app has the same home: the files one of its conversations names are not the command's to delete
    mkdirSync(at, { recursive: true });
    const [mine, theirs] = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'];
    for (const id of [mine, theirs]) {
      mkdirSync(join(at, id));
      writeFileSync(join(at, id, 'file.png'), bytesOf('picture.png'));
      writeFileSync(join(at, id, 'meta.json'), JSON.stringify({ id, name: 'ekran.png', size: 1, kind: 'image', what: 'picture', file: 'file.png', at: '' }));
    }
    mkdirSync(join(home, 'sessions'), { recursive: true });
    writeFileSync(join(home, 'sessions', 's1.json'), JSON.stringify({ id: 's1', turns: [{ text: `See [[file:${theirs} ekran.png]]` }] }));
    const state = JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')) as { issues: Record<string, { files?: Record<string, string> }> };
    const doc = Object.keys(state.issues['CL-1'].files!).find((x) => x !== pic)!;
    Object.assign(state.issues['CL-1'].files!, { [pic]: theirs, [doc]: mine });
    writeFileSync(join(home, 'jira-state.json'), JSON.stringify(state));
    issue.comments = [...issue.comments, { id: '901', body: '@kurultay and more', created: '' }];
    seen.length = 0;
    const third = await cli();
    assert.ok(seen.length, third);
    assert.deepEqual(readdirSync(at), [theirs], third);
  });
});
