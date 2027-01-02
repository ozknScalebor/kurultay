import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, AGENTS, agentLock } from '../../src/agents/specs.js';

/** Every bundled agent and helper program carries its license, and THIRD-PARTY-AGENTS.md names what is really bundled. */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const notices = readFileSync(join(ROOT, 'THIRD-PARTY-AGENTS.md'), 'utf8');

describe('third-party agent licenses', () => {
  for (const id of AGENT_IDS.filter((x) => !AGENTS[x].program)) {
    const a = agentLock()[id] as { title: string; version: string; license?: string; extras?: Array<{ name: string; version: string; license: string }>; npmLock?: { dir: string; licenses?: string[] } };
    it(`${a.title}: license text, and the notices file names version ${a.version} and the license`, () => {
      const text = readFileSync(join(ROOT, 'licenses', 'agents', id, 'LICENSE'), 'utf8');
      assert.match(text, a.license === 'MIT' ? /MIT License/ : /Apache License\s+Version 2\.0/);
      const row = notices.split('\n').find((l) => l.startsWith(`| ${a.title} |`));
      assert.ok(row, `${a.title} has a row in THIRD-PARTY-AGENTS.md`);
      assert.ok(row!.includes(`| ${a.version} |`), `the row names ${a.version}: ${row}`);
      assert.ok(row!.includes(a.license === 'MIT' ? '| MIT |' : 'Apache License 2.0'), row);
      // the runtime shipped with an agent of many packages (Oh My Pi: Bun) – its version as the package lock pins it
      for (const name of a.npmLock?.licenses ?? []) {
        assert.ok(existsSync(join(ROOT, 'licenses', 'agents', name)), `licenses/agents/${name}`);
        const lock = JSON.parse(readFileSync(join(ROOT, a.npmLock!.dir, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
        const version = Object.entries(lock.packages).find(([k]) => k.startsWith(`node_modules/@oven/${name}-`))?.[1].version;
        const r = notices.split('\n').find((l) => l.toLowerCase().startsWith(`| ${name} |`));
        assert.ok(version && r?.includes(`| ${version} |`), `${name} ${version} in THIRD-PARTY-AGENTS.md: ${r}`);
      }
      for (const x of a.extras ?? []) {
        assert.ok(existsSync(join(ROOT, 'licenses', 'agents', x.name)), `licenses/agents/${x.name}`);
        const r = notices.split('\n').find((l) => l.startsWith(`| ${x.name} |`));
        assert.ok(r?.includes(`| ${x.version} |`), `${x.name} ${x.version} in THIRD-PARTY-AGENTS.md`);
      }
    });
  }

  it('Claude Code is not handed on: nothing of it is in the package, and the notices file says whose it is', () => {
    assert.equal(existsSync(join(ROOT, 'licenses', 'agents', 'claude')), false);
    assert.doesNotMatch(readFileSync(join(ROOT, 'package.json'), 'utf8') + readFileSync(join(ROOT, 'package-lock.json'), 'utf8') + readFileSync(join(ROOT, 'agents.lock.json'), 'utf8'), /@anthropic-ai/);
    assert.match(notices, /Claude Code[^\n]*not part of (?:the|this) package/);
  });

  it('the library that reads PDFs: its license texts, the version of the package, and the file that ships is the published one', () => {
    const pkg = join(ROOT, 'node_modules', 'unpdf');
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
    const row = (name: string) => notices.split('\n').find((l) => l.startsWith(`| ${name} |`)) ?? '';
    assert.ok(row('unpdf').includes(`| ${lock.packages['node_modules/unpdf']?.version} |`), row('unpdf'));
    const version = /"pdfjs-dist": "~?([\d.]+)"/.exec(readFileSync(join(pkg, 'package.json'), 'utf8'))?.[1];
    assert.ok(version && row('PDF.js').includes(`| ${version} |`), `PDF.js ${version}: ${row('PDF.js')}`);
    const ours = join(ROOT, 'licenses', 'pdfjs');
    // (git on Windows may give text files other line ends)
    const text = (...at: string[]) => readFileSync(join(...at), 'utf8').replace(/\r/g, '');
    assert.equal(text(ours, 'LICENSE_UNPDF'), text(pkg, 'LICENSE'));
    const theirs = readdirSync(join(pkg, 'dist', 'licenses'));
    assert.ok(theirs.includes('LICENSE_PDFJS'), theirs.join());
    for (const f of theirs) assert.equal(text(ours, f), text(pkg, 'dist', 'licenses', f), f);
    assert.ok(readFileSync(join(ROOT, 'dist', 'src', 'attachments', 'pdfjs.mjs')).equals(readFileSync(join(pkg, 'dist', 'pdfjs.mjs'))), 'unchanged');
  });
});
