#!/usr/bin/env node
/**
 * Puts what the app needs next to it: core/ – a copy of the built Kurultay package (dist/src,
 * package.json and what the bundled agents need besides their programs: agents.lock.json, the
 * schemas of their settings, their licences; run "npm run build" in the repository first) – and the fonts of the window
 * (Inter, JetBrains Mono; offline, no font service).
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(here, '..');
if (!existsSync(join(repo, 'dist', 'src', 'desktop', 'service.js'))) {
  console.error('dist/src not found – run "npm run build" in the repository first.');
  process.exit(1);
}
const core = join(here, 'core');
rmSync(core, { recursive: true, force: true });
mkdirSync(core, { recursive: true });
cpSync(join(repo, 'dist', 'src'), join(core, 'dist', 'src'), { recursive: true, filter: (p) => !p.endsWith('.map') && !p.includes(`${join('dist', 'src', 'mock')}`) });
copyFileSync(join(repo, 'package.json'), join(core, 'package.json'));
// the bundled agents: their pins, the schemas of their settings, their licences
copyFileSync(join(repo, 'agents.lock.json'), join(core, 'agents.lock.json'));
copyFileSync(join(repo, 'THIRD-PARTY-AGENTS.md'), join(core, 'THIRD-PARTY-AGENTS.md'));
cpSync(join(repo, 'agents', 'schemas'), join(core, 'agents', 'schemas'), { recursive: true });
cpSync(join(repo, 'licenses'), join(core, 'licenses'), { recursive: true });
// --agents (the packages): the agents' programs themselves, as scripts/fetch-agents.mjs installed
// them for this platform into vendor/agents – they go where the core looks for them
if (process.argv.includes('--agents')) {
  const vendor = join(repo, 'vendor', 'agents');
  const lock = JSON.parse(readFileSync(join(repo, 'agents.lock.json'), 'utf8'));
  const missing = Object.keys(lock.agents).filter((id) => !existsSync(join(vendor, id, '.kurultay-agent.json')));
  if (missing.length) {
    console.error(`the bundled agents are not installed: ${missing.join(', ')} – run "node scripts/fetch-agents.mjs" in the repository first`);
    process.exit(1);
  }
  cpSync(vendor, join(core, 'vendor', 'agents'), { recursive: true, verbatimSymlinks: true });
  console.log(`agents: ${Object.keys(lock.agents).join(', ')}`);
}

const fonts = join(here, 'renderer', 'fonts');
mkdirSync(fonts, { recursive: true });
const font = (pkg, file, as) => copyFileSync(join(here, 'node_modules', '@fontsource-variable', pkg, 'files', file), join(fonts, as));
font('inter', 'inter-latin-wght-normal.woff2', 'inter-latin.woff2');
font('inter', 'inter-latin-ext-wght-normal.woff2', 'inter-latin-ext.woff2');
font('jetbrains-mono', 'jetbrains-mono-latin-wght-normal.woff2', 'jetbrains-mono-latin.woff2');
font('jetbrains-mono', 'jetbrains-mono-latin-ext-wght-normal.woff2', 'jetbrains-mono-latin-ext.woff2');
console.log('core and fonts ready');
