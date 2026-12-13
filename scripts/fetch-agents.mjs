#!/usr/bin/env node
/**
 * Install the pinned ready-made agents (agents.lock.json) into vendor/agents/<id>.
 *   node scripts/fetch-agents.mjs [opencode qwen goose cline omp] [--platform=linux-x64|win32-x64] [--dir=vendor/agents]
 * npm packages are checked against the pinned integrity before install (an agent of many packages: every one of
 * them, by the package-lock.json of agents/<id>); downloads against the pinned sha256.
 * Needs the network (npm registry, GitHub releases) – run it on a connected machine or in CI, then ship the folder.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, cpSync } from 'node:fs';
import { basename, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'agents.lock.json'), 'utf8'));
const args = process.argv.slice(2);
const flag = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) ?? `=${d}`).split('=')[1];
const platform = flag('platform', `${process.platform}-${process.arch}`);
const outRoot = resolve(root, flag('dir', join('vendor', 'agents')));
const cross = platform !== `${process.platform}-${process.arch}`;
const ids = args.filter((a) => !a.startsWith('--'));
const want = ids.length ? ids : Object.keys(lock.agents);
const shell = process.platform === 'win32';

function run(cmd, a, opts = {}) {
  const r = spawnSync(cmd, a, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} failed (${r.status ?? r.error?.message})`);
  return (r.stdout ?? '').trim();
}

/**
 * An archive unpacked in its own folder. On Windows it is Windows' own tar (bsdtar, which reads
 * zip too) – not a tar of Git Bash, which takes "D:\\…" for a remote host – and the archive is named
 * relative to the folder it is unpacked in.
 */
function unpack(file, into) {
  const name = basename(file);
  if (file.endsWith('.zip') && process.platform !== 'win32') run('unzip', ['-q', '-o', name, '-d', '.'], { cwd: into, stdio: ['ignore', 'inherit', 'inherit'] });
  else run(process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', name], { cwd: into, stdio: ['ignore', 'inherit', 'inherit'] });
}

for (const id of want) {
  const a = lock.agents[id];
  if (!a) throw new Error(`unknown agent ${id}`);
  const dir = join(outRoot, id);
  const stamp = join(dir, '.kurultay-agent.json');
  if (existsSync(stamp)) {
    const s = JSON.parse(readFileSync(stamp, 'utf8'));
    if (s.version === a.version && s.platform === platform && existsSync(join(dir, s.bin)) && (a.extras ?? []).length === (s.extras ?? []).length) { console.log(`${id} ${a.version} (${platform}) already installed`); continue; }
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let bin;
  if (a.npmLock) {
    // an agent of many packages (and its runtime): a package-lock.json of the repository pins every one of them
    const n = a.npmLock.platforms[platform];
    if (!n) throw new Error(`${id}: no package for ${platform}`);
    for (const f of ['package.json', 'package-lock.json']) cpSync(join(root, a.npmLock.dir, f), join(dir, f));
    const [os, cpu] = platform.split('-');
    run('npm', ['ci', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev', `--os=${os}`, `--cpu=${cpu}`, ...(cross ? ['--force'] : [])], { stdio: ['ignore', 'inherit', 'inherit'] });
    bin = n.bin;
  } else if (a.npm) {
    const n = a.npm[platform];
    if (!n) throw new Error(`${id}: no package for ${platform}`);
    const integrity = run('npm', ['view', `${n.package}@${a.version}`, 'dist.integrity']);
    if (integrity !== n.integrity) throw new Error(`${id}: ${n.package}@${a.version} integrity changed on the registry (${integrity})`);
    const [os, cpu] = platform.split('-');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `kurultay-agent-${id}`, private: true }));
    run('npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev', `--os=${os}`, `--cpu=${cpu}`, ...(cross ? ['--force'] : []), `${n.package}@${a.version}`], { stdio: ['ignore', 'inherit', 'inherit'] });
    bin = n.bin;
  } else {
    const d = a.download[platform];
    if (!d) throw new Error(`${id}: no download for ${platform}`);
    const file = join(dir, d.url.split('/').pop());
    run('curl', ['-fsSL', '-o', file, d.url], { stdio: ['ignore', 'inherit', 'inherit'] });
    const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (sum !== d.sha256) throw new Error(`${id}: ${d.url} sha256 ${sum} does not match the pinned ${d.sha256}`);
    unpack(file, dir);
    rmSync(file, { force: true });
    bin = d.bin;
  }
  // helper programs the agent would otherwise download from the internet (OpenCode: ripgrep)
  const extras = [];
  for (const x of a.extras ?? []) {
    const d = x.download[platform];
    if (!d) throw new Error(`${id}: ${x.name} has no download for ${platform}`);
    const into = join(dir, 'extras');
    mkdirSync(into, { recursive: true });
    const file = join(into, d.url.split('/').pop());
    run('curl', ['-fsSL', '-o', file, d.url], { stdio: ['ignore', 'inherit', 'inherit'] });
    const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (sum !== d.sha256) throw new Error(`${id}: ${d.url} sha256 ${sum} does not match the pinned ${d.sha256}`);
    unpack(file, into);
    rmSync(file, { force: true });
    if (!existsSync(join(dir, d.bin))) throw new Error(`${id}: ${d.bin} is missing after install`);
    if (!platform.startsWith('win32')) chmodSync(join(dir, d.bin), 0o755);
    extras.push({ name: x.name, bin: d.bin });
  }
  const binPath = join(dir, bin);
  if (!existsSync(binPath)) throw new Error(`${id}: ${bin} is missing after install`);
  if (!platform.startsWith('win32') && !bin.endsWith('.js')) chmodSync(binPath, 0o755);
  // the license texts travel with the agent (THIRD-PARTY-AGENTS.md); helper programs' licenses too
  const lic = join(dir, 'LICENSES');
  for (const name of [id, ...(a.extras ?? []).map((x) => x.name), ...(a.npmLock?.licenses ?? [])]) {
    const src = join(root, 'licenses', 'agents', name);
    if (!existsSync(src)) throw new Error(`${id}: licenses/agents/${name} is missing`);
    cpSync(src, join(lic, name), { recursive: true });
  }
  cpSync(join(root, 'THIRD-PARTY-AGENTS.md'), join(lic, 'THIRD-PARTY-AGENTS.md'));
  writeFileSync(stamp, JSON.stringify({ id, version: a.version, platform, bin, extras }, null, 2));
  console.log(`${id} ${a.version} (${platform}) installed: ${bin}`);
}
