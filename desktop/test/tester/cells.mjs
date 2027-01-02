#!/usr/bin/env node
// The matrix in the real window: node cells.mjs --area=jira --agent=opencode --host=gitlab [--only=words] --out=dir
// Every cell is a piece of work of its own; what it saw is a line of <out>/cells.jsonl, a failure has its picture.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openKit, record } from './kit.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, ...v]) => [k, v.length ? v.join('=') : true]));
const { agent, area } = args;
const out = String(args.out ?? join(process.cwd(), 'cells-out'));
mkdirSync(out, { recursive: true });
const { setup = {}, cells } = await import(`./cells-${area}.mjs`);
const opts = typeof setup === 'function' ? setup(args) : setup;
const only = args.only ? String(args.only).toLowerCase().split(',') : undefined;
const [at, of] = String(args.part ?? '1/1').split('/').map(Number);
const list = cells(args).filter((c) => !only || only.some((o) => c.name.toLowerCase().includes(o))).filter((_, i) => i % of === at - 1);
let bad = 0;
/** one developer's computer for all the cells – or a new one for a cell that says so (own: true or its own options) */
let shared;
const open = (o = {}) => openKit({ agent, host: args.host, out, ...opts, ...o });
for (const [i, c] of list.entries()) {
  const t0 = Date.now();
  const checks = [];
  let kit;
  let error;
  /** something to see: true is seen, anything else says what was there instead */
  const check = async (name, fn) => {
    let r;
    try { r = await fn(); } catch (e) { r = `error: ${e.message.split('\n')[0]}`; }
    const ok = r === true;
    checks.push({ name, ok, ...(ok ? {} : { saw: typeof r === 'string' ? r : JSON.stringify(r) }) });
    if (!ok) await kit?.shot(`${i}-${checks.length}-${c.name.replace(/[^\w]+/g, '-').slice(0, 60)}`);
    return ok;
  };
  try {
    kit = c.own ? await open(typeof c.own === 'function' ? await c.own() : typeof c.own === 'object' ? c.own : {}) : (shared ??= await open());
    kit.errors.length = 0;
    await c.run(kit, check);
    await check('no error of the window', () => !kit.errors.length || kit.errors.join(' | ').slice(0, 600));
  } catch (e) {
    error = `${e.message}`.replace(/\x1b\[\d+m/g, '').slice(0, 700);
    await kit?.shot(`${i}-error-${c.name.replace(/[^\w]+/g, '-').slice(0, 60)}`);
    error += `\nwindow: ${await kit?.says?.()}`;
  }
  if (c.own) await kit?.close().catch(() => undefined);
  const ok = !error && checks.every((x) => x.ok);
  if (!ok) bad++;
  // (of a failure: what the agent's last steps gave – the window does not say it always)
  const told = ok ? undefined : (kit?.asked ?? []).filter((a) => a.t >= t0 && a.last).slice(-8).map((a) => a.last.replace(/\s+/g, ' ').slice(0, 260));
  record(join(out, 'cells.jsonl'), { agent, host: args.host, area, cell: c.name, features: c.features ?? [], ok, ms: Date.now() - t0, checks, ...(error ? { error } : {}), ...(told ? { told } : {}) });
  console.log(`${ok ? '✔' : '✖'} ${agent} ${args.host ?? ''} ${c.name} (${((Date.now() - t0) / 1000).toFixed(1)} s, ${checks.length} checks)`);
  for (const x of checks) if (!x.ok) console.log(`    ✖ ${x.name}: ${x.saw}`);
  if (error) console.log(`    ! ${error.slice(0, 1600)}`);
}
await shared?.close().catch(() => undefined);
console.log(`${list.length - bad} of ${list.length} cells as expected`);
process.exit(bad ? 1 : 0);
