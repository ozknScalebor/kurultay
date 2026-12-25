import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { JiraWorker } from '../../src/integrations/jira-worker.js';
import { eachRefusedOnce } from '../git-refused.js';
import { tmpProject } from '../helpers.js';
import { configFile, fakeServers, git, ok, remote } from './jira-fixtures.js';
import { jiraMrSuite } from './jira-mr-suite.js';

jiraMrSuite('gitlab', ['pipeline']);

describe('Jira: the agent\'s own commits', () => {
  it('are kept on the branch; a header that is not Conventional Commits is renamed, one that is stays; nothing left: no commit of Kurultay', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'CC-1', summary: 'add() subtracts', description: '@kurultay fix add' }]);
    const home = tmpProject({});
    const cfgFile = configFile(home, fake.url, bare);
    const worker = new JiraWorker({ handedOver: () => true, 
      config: cfgFile,
      home,
      run: async (root) => {
        const commit = (msg: string) => git(root, '-c', 'user.name=agent', '-c', 'user.email=agent@x', 'commit', '-qam', msg);
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
        commit('CC-1: add returned a-b');
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; } /* fixed */\n');
        commit('fix: note the fix');
        return ok(['calc.c']);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    const log = git(bare, 'log', '--format=%s|%an', 'main..kurultay/CC-1').trim().split('\n');
    assert.deepEqual(log, ['fix: note the fix|agent', 'feat: add returned a-b|agent'], 'two commits of the agent, no third one; the first renamed (the type of the work: feat, as Kurultay names this issue)');
    assert.match(git(bare, 'log', '-1', '--format=%B', 'kurultay/CC-1~1'), /^feat: add returned a-b\n\nRefs: CC-1\s*$/);
    assert.match(git(bare, 'show', 'kurultay/CC-1:calc.c'), /fixed/);
  });
});

describe('Jira: a Turkish (Windows-1254) file the agent writes back as UTF-8', () => {
  it('is committed in its own encoding, with its letters', async () => {
    const { encodeText } = await import('../../src/util/encoding.js');
    const cp = (t: string) => encodeText(t, 'windows-1254');
    const base = tmpProject({}, { prefix: 'k-jira-cp-' });
    const bare = join(base, 'app.git');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = join(base, 'seed');
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    const text = '// Ödenecek tutar: ışık\r\nint oran = 1000;\r\n';
    writeFileSync(join(seed, 'Fatura.java'), cp(text));
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', 'commit', '-qm', 'init');
    git(seed, 'push', '-q', bare, 'main');
    const fake = await fakeServers([{ key: 'TR-1', summary: 'Oran yanlış', description: '@kurultay oranı düzelt' }]);
    const home = tmpProject({});
    const worker = new JiraWorker({ handedOver: () => true, 
      config: configFile(home, fake.url, bare),
      home,
      run: async (root) => {
        const t = readFileSync(join(root, 'Fatura.java'), 'utf8');
        writeFileSync(join(root, 'Fatura.java'), t.replace('1000', '100'), 'utf8');
        return ok(['Fatura.java']);
      },
    });
    // (each git command refused the repository's config once: what the file was before is asked again)
    const { r } = await eachRefusedOnce(() => worker.pass());
    assert.equal(r.done[0].status, 'merge-request');
    const branch = git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kurultay/').trim();
    const committed = execFileSync('git', ['cat-file', 'blob', `${branch}:Fatura.java`], { cwd: bare });
    // its letters in Windows-1254 (the line ends are git's to choose: core.autocrlf on a Windows machine stores LF)
    const { decodeText } = await import('../../src/util/encoding.js');
    const d = decodeText(committed);
    assert.equal(d.encoding, 'windows-1254');
    assert.equal(d.text.replace(/\r/g, ''), text.replace('1000', '100').replace(/\r/g, ''));
  });
});
