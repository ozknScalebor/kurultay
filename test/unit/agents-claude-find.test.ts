import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLAUDE_LEAST, claudeAsked, claudeConfig, claudeHere, claudeNotThere, claudePlaces, claudeProgram, claudeTooOld, claudeVersion, claudeWhy, findClaude, gitBash, older, startOf, usableVersion, versionBeside } from '../../src/agents/claude-find.js';
import { AGENTS } from '../../src/agents/specs.js';

/** The Claude Code of this computer: where it is looked for, which one is taken, and what is said when none can be. */

const FAKE = fileURLToPath(new URL('../fake-claude.js', import.meta.url));
const tmp = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-find-')));
const put = (path: string, text = ''): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};
/** Claude Code's npm package, as npm puts it there */
const pack = (at: string, version: string, name = '@anthropic-ai/claude-code', program = join('bin', 'claude.exe')): string => {
  put(join(at, 'package.json'), JSON.stringify({ name, version }));
  return put(join(at, program));
};

describe('where Claude Code is looked for', () => {
  it('on the PATH first, then where its ways of installing put it: an app started from the desktop has a short PATH', () => {
    const at = claudePlaces({ env: { PATH: '/a:/b' }, home: '/home/me', platform: 'linux' }).map((p) => p.replaceAll('\\', '/'));
    assert.deepEqual(at.slice(0, 2), ['/a/claude', '/b/claude']);
    for (const p of ['/home/me/.local/bin/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/home/me/.npm-global/bin/claude']) assert.ok(at.includes(p), p);
    // (where "claude migrate-installer" and older ones of its own put it: an older one than what stands before it)
    assert.deepEqual(at.slice(-2), ['/home/me/.claude/local/node_modules/@anthropic-ai/claude-code/bin/claude.exe', '/home/me/.claude/local/claude']);
  });

  it('Windows: the program itself, for the claude.cmd npm writes cannot be started; the folders of its installer, of npm and of WinGet', () => {
    const at = claudePlaces({ env: { Path: 'C:\\tools;"C:\\Program Files\\npm"', LocalAppData: 'C:\\L', appdata: 'C:\\R' }, home: 'C:\\me', platform: 'win32' }).map((p) => p.replaceAll('/', '\\'));
    assert.deepEqual(at.slice(0, 5), ['C:\\tools\\claude.exe', 'C:\\tools\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', 'C:\\tools\\claude.cmd', 'C:\\Program Files\\npm\\claude.exe', 'C:\\Program Files\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe']);
    for (const p of ['C:\\me\\.local\\bin\\claude.exe', 'C:\\R\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', 'C:\\L\\Microsoft\\WinGet\\Links\\claude.exe']) assert.ok(at.includes(p), p);
  });

  it('Windows: a command file is never started – it is the program it starts, npm\'s and pnpm\'s, on the PATH or named', () => {
    const dir = tmp();
    const o = (PATH = '') => ({ env: { PATH }, home: join(dir, 'none'), platform: 'win32' as const });
    const npm = pack(join(dir, 'npm', 'node_modules', '@anthropic-ai', 'claude-code'), '2.1.400');
    put(join(dir, 'npm', 'claude.cmd'), '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
    for (const f of ['claude', 'claude.ps1']) put(join(dir, 'npm', f), '#!/bin/sh\n');
    const pnpm = put(join(dir, 'pnpm', 'global', '5', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    const cmd = put(join(dir, 'pnpm', 'claude.cmd'), '@SETLOCAL\r\n@"%~dp0\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n');
    for (const f of ['claude.cmd', 'claude', 'claude.ps1', '.', 'node_modules/@anthropic-ai/claude-code']) assert.equal(findClaude(join(dir, 'npm', f), o()), npm, f);
    assert.equal(findClaude(cmd, o()), pnpm);
    const other = put(join(dir, 'other', 'claude.cmd'), '@node "%~dp0\\cli.js" %*\r\n');
    assert.equal(findClaude(other, o()), undefined);
    assert.match(claudeNotThere(other), /^There is no claude\.exe behind .*claude\.cmd, the place/);
    assert.equal(findClaude(undefined, o(`${join(dir, 'other')};${join(dir, 'pnpm')}`)), pnpm, 'the next one is taken');
  });

  it('npm ran no install script (its version 12 runs none by itself, a company may forbid them): the program in the package of this system is taken – globally it lies in Claude Code\'s own, else beside it', () => {
    for (const platform of ['linux', 'win32', 'darwin'] as const) for (const global of [true, false]) {
      const dir = tmp();
      const o = { env: { PATH: '' }, home: join(dir, 'none'), platform };
      const scope = join(dir, 'node_modules', '@anthropic-ai');
      const stub = pack(join(scope, 'claude-code'), '2.1.400');
      writeFileSync(stub, 'echo "Error: claude native binary not installed." >&2\nexit 1\n');
      const name = `claude-code-${platform}-${process.arch}`;
      const exe = platform === 'win32' ? 'claude.exe' : 'claude';
      assert.equal(findClaude(stub, o), stub, 'nothing else is there');
      const real = pack(join(global ? join(scope, 'claude-code', 'node_modules', '@anthropic-ai') : scope, name), '2.1.400', `@anthropic-ai/${name}`, exe);
      assert.equal(findClaude(stub, o), real, `${platform} ${global}`);
      assert.equal(versionBeside(real), '2.1.400');
      // (once the script has run, it is the one that belongs there)
      writeFileSync(stub, 'the program');
      assert.equal(findClaude(stub, o), stub);
    }
  });

  it('… on a Linux without glibc the one for musl first, elsewhere the other one: npm may have brought both', (t) => {
    const dir = tmp();
    const scope = join(dir, 'node_modules', '@anthropic-ai');
    const stub = pack(join(scope, 'claude-code'), '2.1.400');
    writeFileSync(stub, 'echo "Error: claude native binary not installed." >&2\nexit 1\n');
    const [usual, musl] = ['', '-musl'].map((x) => pack(join(scope, `claude-code-linux-${process.arch}${x}`), '2.1.400', `@anthropic-ai/claude-code-linux-${process.arch}${x}`, 'claude'));
    const o = { env: { PATH: '' }, home: join(dir, 'none'), platform: 'linux' as const };
    for (const [is, want] of [[false, usual], [true, musl]] as const) assert.equal(findClaude(stub, { ...o, musl: () => is }), want);
    // (Node's own report would say which one it is, and asks the name server for each open connection first: one that does
    // not answer stopped the whole app for minutes)
    const report = t.mock.method(process.report!, 'getReport', () => ({ header: {} }) as never);
    assert.ok([usual, musl].includes(findClaude(stub, o)!));
    assert.equal(report.mock.callCount(), 0);
  });

  it('a folder that is named is the one it is in: unpacked by hand, its package, npm\'s own', () => {
    const dir = tmp();
    const o = { env: {}, home: join(dir, 'none'), platform: 'linux' as const };
    const one = put(join(dir, 'claude-code-linux-x64', 'claude'));
    assert.equal(findClaude(dirname(one), o), one);
    const pkg = pack(join(dir, 'claude-code'), '2.1.400');
    assert.equal(findClaude(join(dir, 'claude-code'), o), pkg);
    const bin = put(join(dir, 'prefix', 'bin', 'claude'));
    assert.equal(findClaude(join(dir, 'prefix'), o), bin);
    // (`npm pack` puts all of it into "package": the folder it was unpacked in)
    for (const [at, exe, platform] of [['tgz', 'claude', 'linux'], ['tgz-win', 'claude.exe', 'win32']] as const) {
      const packed = pack(join(dir, at, 'package'), '2.1.400', `@anthropic-ai/claude-code-${platform}-x64`, exe);
      assert.equal(findClaude(join(dir, at), { ...o, platform }), packed);
    }
    const stub = pack(join(dir, 'tgz-main', 'package'), '2.1.400');
    assert.equal(findClaude(join(dir, 'tgz-main'), o), stub);
    assert.equal(findClaude(join(dir, 'none'), o), undefined);
  });

  it('where Node\'s version managers and other package managers put it: an app started from the desktop has none of them on its PATH', () => {
    const places = {
      nvm: ['.nvm/versions/node/v9.1.0/bin/claude', '.nvm/versions/node/v22.10.0/bin/claude', '.nvm/versions/node/v22.9.0/bin/claude'],
      fnm: ['.local/share/fnm/node-versions/v20.1.0/installation/bin/claude'],
      'fnm on a Mac': ['Library/Application Support/fnm/node-versions/v20.1.0/installation/bin/claude'],
      volta: ['.volta/tools/image/packages/@anthropic-ai/claude-code/bin/claude'],
      pnpm: ['.local/share/pnpm/claude'], 'pnpm 11': ['.local/share/pnpm/bin/claude'], 'pnpm on a Mac': ['Library/pnpm/claude'],
      bun: ['.bun/bin/claude'], yarn: ['.yarn/bin/claude'], 'yarn 1': ['.config/yarn/global/node_modules/.bin/claude'],
      mise: ['.local/share/mise/installs/node/22.1.0/bin/claude'], asdf: ['.asdf/installs/nodejs/22.1.0/bin/claude'],
      npm: ['my packages/bin/claude'],
    };
    for (const [what, files] of Object.entries(places)) {
      const home = tmp();
      const made = files.map((f) => put(join(home, ...f.split('/'))));
      if (what === 'npm') put(join(home, '.npmrc'), 'registry=http://x/\nprefix = ${HOME}/my packages\n');
      const at = claudePlaces({ env: { PATH: '/usr/bin' }, home, platform: 'linux' }).filter((p) => p.startsWith(home) && existsSync(p));
      assert.equal(at.length, files.length, what);
      // (the newest version of Node there is)
      assert.equal(at[0], made.length > 1 ? made[1] : made[0], what);
    }
    const env = (home: string) => ({ PATH: '', NVM_DIR: join(home, 'n'), FNM_DIR: join(home, 'f'), VOLTA_HOME: join(home, 'v') });
    for (const f of ['n/versions/node/v22.1.0/bin/claude', 'f/node-versions/v22.1.0/installation/bin/claude', 'v/tools/image/packages/@anthropic-ai/claude-code/bin/claude']) {
      const home = tmp();
      const one = put(join(home, ...f.split('/')));
      assert.ok(claudePlaces({ env: env(home), home, platform: 'linux' }).includes(one), f);
    }
  });

  it('… on Windows, too: Volta\'s and yarn\'s claude.cmd name no program', () => {
    const pkg = ['node_modules', '@anthropic-ai', 'claude-code'];
    for (const [what, folder] of Object.entries({ volta: ['AppData', 'Local', 'Volta', 'tools', 'image', 'packages', '@anthropic-ai', 'claude-code'], yarn: ['AppData', 'Local', 'Yarn', 'Data', 'global'], fnm: ['AppData', 'Roaming', 'fnm', 'node-versions', 'v22.1.0', 'installation'] })) {
      const home = tmp();
      const o = { env: { PATH: '' }, home, platform: 'win32' as const };
      const exe = pack(join(home, ...folder, ...pkg), '2.1.400');
      assert.equal(findClaude(undefined, { ...o, home }), exe, what);
      if (what === 'fnm') continue;
      // … and the command file that is named
      const cmd = put(join(home, ...folder.slice(0, 3), 'bin', 'claude.cmd'), what === 'volta' ? '@echo off\r\nvolta run %~n0 %*\r\n' : '@"%~dp0\\..\\Data\\global\\node_modules\\.bin\\claude.cmd" %*\r\n');
      put(join(home, ...folder, 'node_modules', '.bin', 'claude.cmd'), '@"%~dp0\\..\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n');
      assert.equal(findClaude(cmd, o), exe, `${what}: ${cmd}`);
    }
    const home = tmp();
    const bun = put(join(home, '.bun', 'bin', 'claude.exe'));
    assert.equal(findClaude(undefined, { env: { PATH: '' }, home, platform: 'win32' }), bun);
    // (two that name each other)
    const [a, b] = ['a', 'b'].map((d, i) => put(join(home, d, 'claude.cmd'), `@"%~dp0\\..\\${i ? 'a' : 'b'}\\claude.cmd" %*\r\n`));
    for (const f of [a, b]) assert.equal(findClaude(f, { env: { PATH: '' }, home: join(home, 'none'), platform: 'win32' }), undefined);
  });

  it('never in the folder it is started in: a project could bring a "claude" of its own', () => {
    for (const PATH of ['.', '', 'bin:.:tools', '::']) assert.ok(claudePlaces({ env: { PATH }, home: '/h', platform: 'linux' }).every((p) => /^[\\/](h|opt|usr|home[\\/]linuxbrew)[\\/]/.test(p)), PATH);
    for (const Path of ['.', 'bin;.;C:tools', ';;']) assert.ok(claudePlaces({ env: { Path, LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R' }, home: 'C:\\h', platform: 'win32' }).every((p) => /^C:[\\/](h|L|R)[\\/]/.test(p)), Path);
  });

  it('the first there is – a folder of that name is none; one that is named is used or missed, never replaced', () => {
    const dir = tmp();
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    mkdirSync(join(dir, 'a', name), { recursive: true });
    const real = put(join(dir, 'b', name));
    const o = { env: { PATH: [join(dir, 'a'), join(dir, 'b')].join(delimiter) }, home: join(dir, 'none') };
    assert.equal(findClaude(undefined, o), real);
    const other = put(join(dir, 'c', 'mine.exe'));
    assert.equal(findClaude(`  ${other} `, o), other);
    assert.equal(findClaude(join(dir, 'nowhere'), o), undefined);
    assert.equal(findClaude(undefined, { ...o, env: { ...o.env, KURULTAY_CLAUDE_PATH: other } }), other);
  });
});

describe('the version of Claude Code', () => {
  it('as its place tells it: npm\'s package, also through a link; the package of one system, copied by hand; the folder of versions of its installer', () => {
    const dir = tmp();
    const npm = pack(join(dir, 'lib', 'node_modules', '@anthropic-ai', 'claude-code'), '2.1.400');
    assert.equal(versionBeside(npm), '2.1.400');
    if (process.platform !== 'win32') {
      symlinkSync(npm, join(dir, 'claude'));
      assert.equal(versionBeside(join(dir, 'claude')), '2.1.400');
    }
    assert.equal(versionBeside(pack(join(dir, 'package'), '2.1.401', '@anthropic-ai/claude-code-win32-x64', 'claude.exe')), '2.1.401');
    assert.equal(versionBeside(put(join(dir, 'versions', '2.1.402'))), '2.1.402');
    // another program beside some package, a folder that is no version
    assert.equal(versionBeside(pack(join(dir, 'other'), '9.9.9', 'something-else')), undefined);
    assert.equal(versionBeside(put(join(dir, 'x', 'claude'))), undefined);
    assert.equal(versionBeside(join(dir, 'nowhere')), undefined);
  });

  it('else by asking it: a program that answers with a version and is another one is none', async () => {
    assert.equal(await claudeVersion(FAKE), '2.1.358');
    assert.equal(await claudeVersion(process.execPath), undefined, 'Node has a version, too');
    const dir = tmp();
    assert.equal(await claudeVersion(put(join(dir, 'silent.js'), '')), undefined);
    // (asked again once the file is another one)
    const changing = put(join(dir, 'claude.js'), "console.log('2.1.9 (Claude Code)')");
    assert.equal(await claudeVersion(changing), '2.1.9');
    writeFileSync(changing, "console.log('2.1.1000 (Claude Code)'); // newer");
    assert.equal(await claudeVersion(changing), '2.1.1000');
    // (… and only then: it takes a second to answer, and is asked with every conversation)
    const counts = put(join(dir, 'counts.js'), `require('fs').appendFileSync(${JSON.stringify(join(dir, 'asked'))}, 'x'); console.log('2.1.9 (Claude Code)')`);
    for (let i = 0; i < 2; i++) assert.equal(await claudeVersion(counts), '2.1.9');
    assert.equal(readFileSync(join(dir, 'asked'), 'utf8'), 'x');
    // (one that did not answer the first time is asked again)
    const slow = put(join(dir, 'slow.js'), `const f = require('fs'); if (f.existsSync(${JSON.stringify(join(dir, 'there'))})) console.log('2.1.9 (Claude Code)');`);
    assert.equal(await claudeVersion(slow), undefined);
    writeFileSync(join(dir, 'there'), '');
    assert.equal(await claudeVersion(slow), '2.1.9');
  });

  it('is compared by its numbers', () => {
    assert.equal(older('2.1.99', '2.1.327'), true);
    assert.equal(older('2.1.327', '2.1.327'), false);
    assert.equal(older('2.2.0', '2.1.327'), false);
    assert.equal(older('1.9.999', '2.0.0'), true);
    assert.equal(older('3.0.0', '2.9.9'), false);
  });

  it('a script that is named is run by the Node Kurultay runs on', () => {
    assert.deepEqual(startOf('/x/cli.js', ['-p']), { command: process.execPath, args: ['/x/cli.js', '-p'] });
    assert.deepEqual(startOf('/x/claude', ['-p']), { command: '/x/claude', args: ['-p'] });
  });
});

describe('is there a Claude Code Kurultay can work with?', () => {
  const kept = { home: process.env.KURULTAY_HOME, path: process.env.KURULTAY_CLAUDE_PATH };
  let dir: string;
  const settings = (claudePath?: unknown): void => void put(join(dir, 'settings.json'), JSON.stringify(claudePath === undefined ? {} : { agents: { claudePath } }));
  beforeEach(() => {
    dir = tmp();
    process.env.KURULTAY_HOME = dir;
    process.env.KURULTAY_CLAUDE_PATH = join(dir, 'nowhere');
  });
  afterEach(() => {
    for (const [k, v] of [['KURULTAY_HOME', kept.home], ['KURULTAY_CLAUDE_PATH', kept.path]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('none: what to do is said, and the agent cannot be started', async () => {
    await claudeAsked(true);
    assert.equal(claudeProgram(), undefined);
    assert.match(claudeWhy(), /^Claude Code is not installed on this computer\..*npm install -g @anthropic-ai\/claude-code/);
    assert.throws(() => AGENTS.claude.prepare({ installDir: '', home: join(dir, 'h'), cwd: dir, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'auto' }), /is not installed on this computer/);
  });

  it('the place the settings name counts at once, also when it is changed again; an empty one is none', () => {
    settings();
    assert.equal(claudeProgram(), undefined);
    settings(FAKE);
    assert.equal(claudeProgram(), FAKE);
    settings(`"${FAKE}"`);
    assert.equal(claudeProgram(), FAKE, 'copied from Windows with its quotation marks');
    settings(join(dir, 'gone.exe'));
    assert.equal(claudeProgram(), undefined);
    assert.match(claudeWhy(), /^There is no Claude Code at .*gone\.exe, the place the settings name/);
    settings('  ');
    assert.match(claudeWhy(), /is not installed on this computer/);
  });

  it('the person\'s other files name it, too: config.json over settings.json, the one of --config over both, with ${VARIABLES} and ~ – a project\'s does not, it would name the program that is started', (t) => {
    const config = (file: string, claudePath: string): string => put(file, JSON.stringify({ agents: { claudePath } }));
    settings(join(dir, 'gone.exe'));
    config(join(dir, 'config.json'), '${KURULTAY_TEST_PLACE}/claude.js');
    t.after(() => delete process.env.KURULTAY_TEST_PLACE);
    process.env.KURULTAY_TEST_PLACE = join(dir, 'x');
    const mine = put(join(dir, 'x', 'claude.js'));
    assert.equal(claudeProgram()?.replaceAll('\\', '/'), mine.replaceAll('\\', '/'));
    const other = put(join(dir, 'y', 'claude.js'));
    claudeConfig(config(join(dir, 'other.json'), other));
    assert.equal(claudeProgram(), other);
    config(join(dir, 'other.json'), '~/kurultay-test-nowhere/claude');
    assert.ok(claudeWhy().includes(`There is no Claude Code at ${homedir()}`), claudeWhy());
    claudeConfig(join(dir, 'none.json'));
    assert.equal(claudeProgram()?.replaceAll('\\', '/'), mine.replaceAll('\\', '/'));
    rmSync(join(dir, 'config.json'));
    const cwd = process.cwd();
    t.after(() => process.chdir(cwd));
    config(join(dir, 'project', 'kurultay.config.json'), other);
    process.chdir(join(dir, 'project'));
    assert.match(claudeWhy(), /There is no Claude Code at .*gone\.exe/);
  });

  it('one that is too old is not started, and is told from none', async () => {
    const old = pack(join(dir, 'npm', 'claude-code'), '2.0.14');
    settings(old);
    assert.equal(claudeProgram(), undefined);
    assert.equal(claudeWhy(), claudeTooOld('2.0.14', old));
    // (also not to ask it)
    if (process.platform !== 'win32') {
      writeFileSync(old, `#!/bin/sh\necho x > '${join(dir, 'started')}'\n`, { mode: 0o755 });
      await claudeAsked(true);
      assert.ok(!existsSync(join(dir, 'started')));
    }
    assert.match(claudeWhy(), new RegExp(`is version 2\\.0\\.14 .* needs ${CLAUDE_LEAST.replaceAll('.', '\\.')} or newer\\. Update it`));
    settings(pack(join(dir, 'npm2', 'claude-code'), CLAUDE_LEAST));
    assert.equal(claudeHere(), CLAUDE_LEAST);
    assert.equal(AGENTS.claude.version, CLAUDE_LEAST);
  });

  it('one without its program is none, and what to do is said', () => {
    const stub = pack(join(dir, 'npm', 'claude-code'), '2.1.400');
    writeFileSync(stub, 'echo "Error: claude native binary not installed." >&2\n');
    settings(stub);
    assert.equal(claudeProgram(), undefined);
    assert.match(claudeWhy(), /^Claude Code is only half installed \(.*npm install -g @anthropic-ai\/claude-code --include=optional --allow-scripts=/);
  });

  it('the program itself is asked once: one that does not start, or is too old though its place does not tell it, is none from then on, and the reason is its own; put right, it is there', async () => {
    const asked = (): number => (existsSync(join(dir, 'asked')) ? readFileSync(join(dir, 'asked'), 'utf8').length : 0);
    const program = (then: string): string => put(join(dir, 'claude.js'), `require('fs').appendFileSync(${JSON.stringify(join(dir, 'asked'))}, 'x');\n${then}`);
    const at = program("console.error('npm warn x\\nlibssl.so.3: cannot open\\nclaude: GLIBC_2.38 not found'); process.exit(3)");
    settings(at);
    assert.equal(claudeProgram(), at, 'its place tells nothing');
    await Promise.all([claudeAsked(), claudeAsked(), usableVersion(at).catch(() => undefined)]);
    assert.equal(claudeProgram(), undefined);
    assert.equal(claudeWhy(), `The Claude Code at ${at} does not start: it ended with 3 and said: npm warn x libssl.so.3: cannot open claude: GLIBC_2.38 not found. Put that right, install it anew, or choose another agent.`);
    await assert.rejects(usableVersion(at), (e: Error) => e.message === claudeWhy());
    assert.throws(() => AGENTS.claude.prepare({ installDir: '', home: join(dir, 'h'), cwd: dir, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'auto' }), /does not start: it ended with 3/);
    // (several at once: one start; the next works do not ask again – until a minute has gone by, or the person checks it)
    const n = asked();
    assert.ok(n <= 2, `${n}`);
    await claudeAsked();
    assert.equal(asked(), n);
    await claudeAsked(true);
    assert.equal(asked(), n + 1);
    for (const [then, why] of [
      ["console.log('2.0.14 (Claude Code)')", claudeTooOld('2.0.14', at)], ["console.log('Node 22.1.0')", claudeTooOld(undefined, at)], ["process.kill(process.pid, 'SIGKILL')", process.platform === 'win32' ? undefined : `The Claude Code at ${at} does not start: it ended with SIGKILL. Put that right, install it anew, or choose another agent.`],
    ] as const) {
      program(then);
      settings(at);
      await claudeAsked();
      assert.equal(claudeProgram(), undefined, then);
      if (why) assert.equal(claudeWhy(), why);
      await assert.rejects(usableVersion(at), (e: Error) => e.message === claudeWhy());
    }
    program("console.log('2.1.400 (Claude Code)')");
    settings(at);
    await claudeAsked();
    assert.deepEqual([claudeProgram(), claudeHere(), await usableVersion(at)], [at, '2.1.400', '2.1.400']);
    const is = asked();
    await claudeAsked();
    assert.equal(asked(), is, 'one that starts is not asked again');
  });

  it('one that is too old is asked anew when it is checked, and after a minute: at its place may stand what only starts another file, the same after an update', async (t) => {
    const tool = put(join(dir, 'tool.js'), "console.log('2.1.101 (Claude Code)')");
    const at = put(join(dir, 'claude.js'), `require(${JSON.stringify(tool)})`);
    settings(at);
    await claudeAsked();
    assert.equal(claudeWhy(), claudeTooOld('2.1.101', at));
    writeFileSync(tool, "console.log('2.1.400 (Claude Code)')");
    await claudeAsked();
    assert.equal(claudeProgram(), undefined, 'not with every work');
    await claudeAsked(true);
    assert.deepEqual([claudeProgram(), claudeHere()], [at, '2.1.400']);
    // (… and by itself)
    writeFileSync(tool, "console.log('2.1.102 (Claude Code)')");
    writeFileSync(at, `/* moved */ require(${JSON.stringify(tool)})`);
    settings(at);
    await claudeAsked();
    assert.equal(claudeWhy(), claudeTooOld('2.1.102', at));
    writeFileSync(tool, "console.log('2.1.400 (Claude Code)')");
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 61_000);
    await claudeAsked();
    assert.equal(claudeProgram(), at);
    // the same for one that worked: updated, broken by it, or an older one put in its place, it is what it says when it is checked
    for (const [then, version, why] of [["console.log('2.1.401 (Claude Code)')", '2.1.401', undefined], ['process.exit(1)', '', /does not start: it ended with 1/], ["console.log('2.1.402 (Claude Code)')", '2.1.402', undefined], ["console.log('2.1.101 (Claude Code)')", '', /is version 2\.1\.101 /]] as const) {
      const was = claudeHere();
      writeFileSync(tool, then);
      await claudeAsked();
      if (was) assert.equal(claudeHere(), was, 'not with every work');
      await claudeAsked(true);
      assert.equal(claudeProgram(), why ? undefined : at, then);
      if (why) assert.match(claudeWhy(), why); else assert.equal(claudeHere(), version);
    }
  });

  it('… also one the system does not run: a file without the right to be executed, one of another system', { skip: process.platform === 'win32' && 'Windows knows no such right, and says the other one in its own way' }, async () => {
    const at = pack(join(dir, 'npm', 'claude-code'), '2.1.400');
    writeFileSync(at, '#!/bin/sh\necho "2.1.400 (Claude Code)"\n');
    settings(at);
    assert.equal(claudeProgram(), at);
    await claudeAsked();
    assert.match(claudeWhy(), /^The Claude Code at .* does not start: it may not be executed \(EACCES\): chmod \+x allows it/);
    chmodSync(at, 0o755);
    await claudeAsked(true);
    assert.equal(claudeProgram(), at);
    writeFileSync(at, 'MZ no program of this system');
    settings(at);
    await claudeAsked();
    // (a system may hand it to its shell, which cannot read it either)
    assert.match(claudeWhy(), /does not start: (?:the system cannot run it \(ENOEXEC\): it may be one for another system|it ended with \d+)/);
  });

  it('settings that cannot be read are no fault of it', () => {
    put(join(dir, 'settings.json'), '{ broken');
    process.env.KURULTAY_CLAUDE_PATH = FAKE;
    assert.equal(claudeProgram(), FAKE);
    rmSync(join(dir, 'settings.json'));
    assert.equal(claudeProgram(), FAKE);
  });
});

describe('Windows: the bash of Git, for the commands of Claude Code', () => {
  const at = (...p: string[]) => p.join('/');
  it('beside the git of the PATH, in the folders its installer knows, or where a variable says; none: PowerShell', () => {
    const dir = tmp().replaceAll('\\', '/');
    const env = (Path = '') => ({ Path, ProgramFiles: at(dir, 'pf'), LOCALAPPDATA: at(dir, 'l') });
    const of = (e: NodeJS.ProcessEnv) => gitBash({ env: e, home: dir, platform: 'win32' })?.replaceAll('\\', '/');
    assert.equal(of(env()), undefined);
    const user = put(at(dir, 'l', 'Programs', 'Git', 'bin', 'bash.exe'));
    assert.equal(of(env()), user);
    const all = put(at(dir, 'pf', 'Git', 'bin', 'bash.exe'));
    assert.equal(of(env()), all);
    for (const d of ['cmd', 'mingw64/bin']) {
      put(at(dir, d, 'git.exe'));
      // (a folder of the PATH that is no full path of Windows does not count: here they begin with "/")
      const mine = put(at(dir, 'bin', 'bash.exe'));
      assert.equal(of(env(`"${at(dir, d)}"`)), mine, d);
      rmSync(mine);
    }
    const named = put(at(dir, 'named', 'bash.exe'));
    assert.equal(of({ ...env(), CLAUDE_CODE_GIT_BASH_PATH: named }), named);
    // (the bash of Windows itself is another system's)
    put(at(dir, 'sys', 'bash.exe'));
    put(at(dir, 'bin', 'bash.exe'));
    assert.equal(of({ Path: at(dir, 'sys'), LOCALAPPDATA: at(dir, 'x'), ProgramFiles: at(dir, 'y') }), undefined);
    for (const platform of ['linux', 'darwin'] as const) assert.equal(gitBash({ env: env(), home: dir, platform }), undefined);
  });
});
