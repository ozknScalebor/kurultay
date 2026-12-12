#!/usr/bin/env node
/**
 * Install the pinned ready-made agents (agents.lock.json) into vendor/agents/<id>.
 *   node scripts/fetch-agents.mjs [opencode qwen goose cline] [--platform=linux-x64|win32-x64] [--dir=vendor/agents]
 * npm packages are checked against the pinned integrity before install; downloads against the pinned sha256.
 * Needs the network (npm registry, GitHub releases) – run it on a connected machine or in CI, then ship the folder.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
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

for (const id of want) {
  const a = lock.agents[id];
  if (!a) throw new Error(`unknown agent ${id}`);
  const dir = join(outRoot, id);
  const stamp = join(dir, '.kurultay-agent.json');
  if (existsSync(stamp)) {
    const s = JSON.parse(readFileSync(stamp, 'utf8'));
    if (s.version === a.version && s.platform === platform && existsSync(join(dir, s.bin))) { console.log(`${id} ${a.version} (${platform}) already installed`); continue; }
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let bin;
  if (a.npm) {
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
    if (file.endsWith('.zip') && process.platform !== 'win32') run('unzip', ['-q', '-o', file, '-d', dir], { stdio: ['ignore', 'inherit', 'inherit'] });
    else run('tar', ['-xf', file, '-C', dir], { stdio: ['ignore', 'inherit', 'inherit'] });
    rmSync(file, { force: true });
    bin = d.bin;
  }
  const binPath = join(dir, bin);
  if (!existsSync(binPath)) throw new Error(`${id}: ${bin} is missing after install`);
  if (!platform.startsWith('win32') && !bin.endsWith('.js')) chmodSync(binPath, 0o755);
  writeFileSync(stamp, JSON.stringify({ id, version: a.version, platform, bin }, null, 2));
  console.log(`${id} ${a.version} (${platform}) installed: ${bin}`);
}
