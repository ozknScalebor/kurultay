#!/usr/bin/env node
/**
 * Unpacks the agents of a packaged app as the app does at its first start, and prints the folder
 * (CI: to block their programs in the firewall and run the agent tests from there).
 * Usage: node scripts/unpack-agents.mjs <the app's core folder> <a Kurultay folder>
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [core, home] = process.argv.slice(2);
if (!core || !home) {
  console.error('usage: node scripts/unpack-agents.mjs <core folder> <Kurultay folder>');
  process.exit(2);
}
const { ensureAgents } = await import(pathToFileURL(join(core, 'dist', 'src', 'agents', 'pack.js')).href);
const r = await ensureAgents(core, home);
if (!r) {
  console.error(`${core} carries no agents' pack (vendor/agents.pack.json)`);
  process.exit(1);
}
console.error(`${r.unpacked ? 'unpacked' : 'already there'} in ${r.ms} ms`);
console.log(r.dir);
