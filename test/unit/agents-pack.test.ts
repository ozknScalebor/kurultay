import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { agentsInstallRoot, missingAgentText } from '../../src/agents/driver.js';
import { agentsUnpacking, ensureAgents, packAgents, packHas, packInfo, unpackAgents, unpackedDir, UNPACKED_MARK, type PackInfo } from '../../src/agents/pack.js';
import { LlmGateway } from '../../src/agents/gateway.js';
import { agentAvailable, AgentHost } from '../../src/agents/host.js';
import { AGENTS } from '../../src/agents/specs.js';
import { EventBus } from '../../src/util/events.js';
import { config, routerFor } from '../helpers.js';
import { tmpProject } from '../helpers.js';

/**
 * The bundled agents as one pack in the desktop package, unpacked once into the Kurultay folder:
 * every byte, mode and link comes back; a start of the same agents only looks; a program an
 * antivirus took away, or a pack of an update, is unpacked again; a broken pack leaves nothing.
 */

const posix = process.platform !== 'win32';
const big = randomBytes(3 * 1024 * 1024 + 17);

/** a vendor/agents folder with two agents (and one the lock does not name) */
function vendor(dir: string, variant = '') {
  const v = join(dir, 'vendor-src');
  mkdirSync(join(v, 'alpha', 'node_modules', 'pkg', 'bin'), { recursive: true });
  mkdirSync(join(v, 'beta', 'lib', 'empty'), { recursive: true });
  mkdirSync(join(v, 'stale'), { recursive: true });
  writeFileSync(join(v, 'alpha', '.kurultay-agent.json'), '{"id":"alpha"}');
  writeFileSync(join(v, 'alpha', 'node_modules', 'pkg', 'bin', 'alpha.exe'), big);
  writeFileSync(join(v, 'alpha', 'node_modules', 'pkg', 'bin', 'run'), `#!/bin/sh\necho alpha${variant}\n`);
  if (posix) chmodSync(join(v, 'alpha', 'node_modules', 'pkg', 'bin', 'run'), 0o755);
  writeFileSync(join(v, 'beta', 'lib', 'main.js'), `console.log("beta${variant}")\n`);
  writeFileSync(join(v, 'beta', 'lib', 'zero.txt'), '');
  writeFileSync(join(v, 'beta', 'lib', 'Ödeme ışık.md'), 'şğü\n');
  writeFileSync(join(v, 'beta', 'native.node'), Buffer.from([0, 1, 2, 3]));
  if (posix) symlinkSync('lib/main.js', join(v, 'beta', 'main'));
  writeFileSync(join(v, 'stale', 'x'), 'not in the lock');
  return v;
}

async function packageWith(dir: string, variant = '', name = 'pkg') {
  const src = vendor(join(dir, `${name}-src`), variant);
  const pkg = join(dir, name);
  const info = await packAgents(src, ['alpha', 'beta'], join(pkg, 'vendor', 'agents.pack'), 4);
  return { src, pkg, info };
}

describe('the agents pack', () => {
  it('while its agents are unpacked it says so (the list of the agents does not wait for it), and which agents the pack has', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg } = await packageWith(dir, '', 'pkg-busy');
    const home = join(dir, 'home-busy');
    assert.equal(agentsUnpacking(pkg, home), false);
    assert.deepEqual(['alpha', 'beta', 'stale', 'gamma', ''].map((a) => packHas(pkg, a)), [true, true, false, false, false]);
    const p = ensureAgents(pkg, home)!;
    assert.equal(agentsUnpacking(pkg, home), true);
    assert.equal(agentsUnpacking(pkg, join(dir, 'other-home')), false, 'another Kurultay folder is not being unpacked');
    await p;
    assert.equal(agentsUnpacking(pkg, home), false);
    // a start that only looks: no unpacking to wait for after it
    await ensureAgents(pkg, home);
    assert.equal(agentsUnpacking(pkg, home), false);
    // a package with no pack (a build from the sources)
    assert.equal(packHas(join(dir, 'no-pack'), 'alpha'), false);
    assert.equal(agentsUnpacking(join(dir, 'no-pack'), home), false);
  });

  it('an agent can take work while its pack is unpacked (the first start), and once it is in place; one the pack does not have cannot', async () => {
    const was = { agents: process.env.KURULTAY_AGENTS_DIR, test: process.env.KURULTAY_TEST_AGENT };
    delete process.env.KURULTAY_AGENTS_DIR;
    delete process.env.KURULTAY_TEST_AGENT;
    try {
      const dir = tmpProject({}, { prefix: 'k-pack-' });
      const src = join(dir, 'src');
      const bin = join(src, 'opencode', AGENTS.opencode.bin());
      mkdirSync(join(bin, '..'), { recursive: true });
      writeFileSync(bin, '#!/bin/sh\n');
      chmodSync(bin, 0o755);
      writeFileSync(join(src, 'opencode', 'native.node'), Buffer.from([1]));
      writeFileSync(join(src, 'opencode', 'blob.bin'), randomBytes(2 * 1024 * 1024));
      const pkg = join(dir, 'pkg');
      await packAgents(src, ['opencode'], join(pkg, 'vendor', 'agents.pack'), 1);
      const home = join(dir, 'home');
      assert.deepEqual([agentAvailable('opencode', pkg, home), agentAvailable('qwen', pkg, home)], [false, false], 'not unpacked, not being unpacked');
      const p = ensureAgents(pkg, home)!;
      assert.deepEqual([agentAvailable('opencode', pkg, home), agentAvailable('qwen', pkg, home)], [true, false], 'being unpacked');
      await p;
      // in place now, in this Kurultay home's folder of the pack
      assert.equal(agentsUnpacking(pkg, home), false);
      assert.deepEqual([agentAvailable('opencode', pkg, home), agentAvailable('qwen', pkg, home)], [true, false]);
      assert.equal(agentAvailable('opencode', pkg, join(dir, 'other-home')), false, 'not in another Kurultay home');
      // the test stand-in: every agent
      process.env.KURULTAY_TEST_AGENT = 'x.js';
      assert.equal(agentAvailable('qwen', pkg, home), true);
    } finally {
      for (const [k, v] of [['KURULTAY_AGENTS_DIR', was.agents], ['KURULTAY_TEST_AGENT', was.test]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('a run waits for its agent to have Kurultay\'s tools before its first message: not at all with none, or before the gateway runs', async () => {
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), []);
    const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
    try {
      assert.equal(await host.toolsReady({ key: 'nope' } as never, 10), true, 'no gateway yet');
      const g = await host.gw();
      const tool = { name: 'review_comment', description: '', inputSchema: {}, call: () => ({ ok: true, text: '' }) };
      const none = g.issueKey({ purpose: 'session' });
      assert.equal(await host.toolsReady({ key: none } as never, 10_000), true);
      const key = g.issueKey({ purpose: 'review', tools: [tool] });
      const t0 = Date.now();
      assert.equal(await host.toolsReady({ key } as never, 120), false, 'not read in time');
      assert.ok(Date.now() - t0 >= 110);
      // read: a moment for them to reach the agent, then on
      const w = host.toolsReady({ key } as never, 10_000);
      await fetch(g.toolsUrl, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.json());
      const t1 = Date.now();
      assert.equal(await w, true);
      assert.ok(Date.now() - t1 >= 200, 'the moment for them to arrive');
      // read before: at once
      const t2 = Date.now();
      assert.equal(await host.toolsReady({ key } as never, 10_000), true);
      assert.ok(Date.now() - t2 < 100);
    } finally {
      await host.close();
    }
  });

  it('two runs that start at the same moment both get the gateway listening (its port, the fence\'s too) – the same one; a start that failed is tried again; closed while it starts, it does not listen after', async () => {
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), []);
    const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
    try {
      // what each run is handed when its call returns (the agent is started with these addresses at once)
      const seen = (g: LlmGateway) => ({ g, base: g.baseUrl, tools: g.toolsUrl, fence: host.fence.port });
      const [a, b, c] = await Promise.all([host.gw().then(seen), host.gw().then(seen), host.gw().then(seen)]);
      for (const x of [a, b, c]) {
        assert.doesNotMatch(x.base, /:0\//, 'the gateway listens before a run is given its address');
        assert.doesNotMatch(x.tools, /:0\//);
        assert.ok(x.fence > 0, 'the fence listens too');
        assert.equal(x.g, a.g, 'one gateway');
      }
      // the address answers
      assert.equal((await fetch(a.base.replace(/\/v1$/, '/v1/models'))).status < 500, true);
    } finally {
      await host.close();
    }

    // the gateway could not start (once): that run fails, the next one starts it
    const again = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
    const start = LlmGateway.prototype.start;
    let fails = 1;
    LlmGateway.prototype.start = function (this: LlmGateway) {
      if (fails-- > 0) return Promise.reject(new Error('listen EACCES'));
      return start.call(this);
    };
    try {
      await assert.rejects(Promise.all([again.gw(), again.gw()]), /listen EACCES/);
      const g = await again.gw();
      assert.doesNotMatch(g.baseUrl, /:0\//);
    } finally {
      LlmGateway.prototype.start = start;
      await again.close();
    }

    // closed while the gateway starts: it is closed once it listens – nothing is left listening
    const closing = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
    const pending = closing.gw();
    await closing.close();
    const g = await pending;
    await assert.rejects(fetch(g.baseUrl.replace(/\/v1$/, '/v1/models')), 'not listening after close');
  });

  it('packs the agents of the lock and unpacks every file, mode, empty folder and link as they were', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg, info } = await packageWith(dir);
    assert.equal(info.format, 1);
    assert.match(info.hash, /^[0-9a-f]{16}$/);
    assert.equal(info.sha256.slice(0, 16), info.hash);
    assert.equal(info.size, statSync(join(pkg, 'vendor', 'agents.pack')).size);
    assert.equal(info.files, 7);
    assert.ok(info.size < big.length + 4096, 'compressed (the random part cannot shrink, the rest does)');
    assert.deepEqual(JSON.parse(readFileSync(join(pkg, 'vendor', 'agents.pack.json'), 'utf8')), info);
    // looked at on every start: the programs and the native modules, with their sizes
    const checked = info.check.map((c) => c.p).sort();
    assert.deepEqual(checked, ['alpha/node_modules/pkg/bin/alpha.exe', ...(posix ? ['alpha/node_modules/pkg/bin/run'] : []), 'beta/native.node']);
    assert.equal(info.check.find((c) => c.p.endsWith('alpha.exe'))?.s, big.length);

    const out = join(dir, 'out');
    await unpackAgents(join(pkg, 'vendor', 'agents.pack'), out, info.sha256);
    assert.deepEqual(readdirSync(out).sort(), ['alpha', 'beta'], 'only the agents of the lock');
    assert.deepEqual(readFileSync(join(out, 'alpha', 'node_modules', 'pkg', 'bin', 'alpha.exe')), big);
    assert.equal(readFileSync(join(out, 'beta', 'lib', 'zero.txt'), 'utf8'), '');
    assert.equal(readFileSync(join(out, 'beta', 'lib', 'Ödeme ışık.md'), 'utf8'), 'şğü\n');
    assert.ok(statSync(join(out, 'beta', 'lib', 'empty')).isDirectory());
    assert.equal(readFileSync(join(out, 'alpha', '.kurultay-agent.json'), 'utf8'), '{"id":"alpha"}');
    if (posix) {
      assert.equal(statSync(join(out, 'alpha', 'node_modules', 'pkg', 'bin', 'run')).mode & 0o777, 0o755);
      assert.equal(statSync(join(out, 'beta', 'lib', 'main.js')).mode & 0o111, 0);
      assert.equal(readlinkSync(join(out, 'beta', 'main')), 'lib/main.js');
    }
  });

  it('the first start unpacks them once; the next only looks; the package points the agents there', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg, info } = await packageWith(dir);
    const home = join(dir, 'home');
    const first = await ensureAgents(pkg, home);
    assert.ok(first);
    assert.equal(first.unpacked, true);
    assert.equal(first.dir, unpackedDir(home, info));
    assert.equal(first.dir, join(home, 'bundled-agents', info.hash));
    assert.deepEqual(JSON.parse(readFileSync(join(first.dir, UNPACKED_MARK), 'utf8')).sha256, info.sha256);
    const mark = statSync(join(first.dir, UNPACKED_MARK)).mtimeMs;
    const again = await ensureAgents(pkg, home);
    assert.equal(again?.unpacked, false);
    assert.equal(statSync(join(first.dir, UNPACKED_MARK)).mtimeMs, mark, 'not written again');
    assert.deepEqual(readdirSync(join(home, 'bundled-agents')), [info.hash], 'nothing else left there');
    // where the agents are run from
    const saved = { dir: process.env.KURULTAY_AGENTS_DIR, home: process.env.KURULTAY_HOME };
    try {
      delete process.env.KURULTAY_AGENTS_DIR;
      process.env.KURULTAY_HOME = home;
      assert.equal(agentsInstallRoot(pkg), first.dir);
      assert.equal(agentsInstallRoot(join(dir, 'no-pack')), join(dir, 'no-pack', 'vendor', 'agents'), 'a package without a pack: its vendor/agents');
      process.env.KURULTAY_AGENTS_DIR = join(dir, 'given');
      assert.equal(agentsInstallRoot(pkg), join(dir, 'given'), 'KURULTAY_AGENTS_DIR first');
    } finally {
      for (const [k, v] of [['KURULTAY_AGENTS_DIR', saved.dir], ['KURULTAY_HOME', saved.home]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    assert.equal(ensureAgents(join(dir, 'no-pack'), home), undefined, 'nothing to do without a pack');
    assert.match(missingAgentText('OpenCode', join(first.dir, 'alpha', 'x.exe')), /usually an antivirus/);
  });

  it('a program taken away (an antivirus) or cut short: unpacked again, the rest as it was', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg } = await packageWith(dir);
    const home = join(dir, 'home');
    const { dir: d } = (await ensureAgents(pkg, home))!;
    const exe = join(d, 'alpha', 'node_modules', 'pkg', 'bin', 'alpha.exe');
    rmSync(exe);
    const r = await ensureAgents(pkg, home);
    assert.equal(r?.unpacked, true);
    assert.deepEqual(readFileSync(exe), big);
    truncateSync(join(d, 'beta', 'native.node'), 1);
    assert.equal((await ensureAgents(pkg, home))?.unpacked, true);
    assert.equal(statSync(join(d, 'beta', 'native.node')).size, 4);
    // a mark of another pack: not trusted
    writeFileSync(join(d, UNPACKED_MARK), JSON.stringify({ sha256: 'other' }));
    assert.equal((await ensureAgents(pkg, home))?.unpacked, true);
    assert.deepEqual(readdirSync(join(home, 'bundled-agents')), [readdirSync(join(home, 'bundled-agents'))[0]]);
  });

  it('an update with other agents unpacks them once and takes the earlier ones away; the same agents: nothing', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const home = join(dir, 'home');
    const v1 = await packageWith(dir, '', 'v1');
    await ensureAgents(v1.pkg, home);
    // a half-unpacked folder of a start that was ended (power off) is taken away too
    mkdirSync(join(home, 'bundled-agents', `${v1.info.hash}.part-1-1`, 'alpha'), { recursive: true });
    const v2 = await packageWith(dir, ' 2', 'v2');
    assert.notEqual(v2.info.hash, v1.info.hash);
    const r = await ensureAgents(v2.pkg, home);
    assert.equal(r?.unpacked, true);
    assert.deepEqual(r?.removed.sort(), [v1.info.hash, `${v1.info.hash}.part-1-1`].sort());
    assert.deepEqual(readdirSync(join(home, 'bundled-agents')), [v2.info.hash]);
    assert.match(readFileSync(join(r!.dir, 'beta', 'lib', 'main.js'), 'utf8'), /beta 2/);
    // a new exe with the same agents (packed again: the same bytes, the same hash)
    const v3 = await packageWith(dir, ' 2', 'v3');
    assert.equal(v3.info.hash, v2.info.hash, 'the same agents pack to the same bytes');
    assert.equal((await ensureAgents(v3.pkg, home))?.unpacked, false);
  });

  it('two looks at once unpack once', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg } = await packageWith(dir);
    const home = join(dir, 'home');
    const [a, b] = await Promise.all([ensureAgents(pkg, home), ensureAgents(pkg, home)]);
    assert.equal(a, b);
    assert.equal(a?.unpacked, true);
  });

  it('a pack that is not the one built (changed, cut short, a path out of its folder): an error, and nothing left behind', async () => {
    const dir = tmpProject({}, { prefix: 'k-pack-' });
    const { pkg, info } = await packageWith(dir);
    const home = join(dir, 'home');
    const file = join(pkg, 'vendor', 'agents.pack');
    const whole = readFileSync(file);
    const left = () => (existsSync(join(home, 'bundled-agents')) ? readdirSync(join(home, 'bundled-agents')) : []);
    // one byte changed
    const changed = Buffer.from(whole);
    changed[changed.length >> 1] ^= 0xff;
    writeFileSync(file, changed);
    await assert.rejects(ensureAgents(pkg, home)!, /agents' pack|Decompression|brotli|unexpected end|invalid/i);
    assert.deepEqual(left(), [], 'no half-unpacked folder');
    // cut short
    writeFileSync(file, whole.subarray(0, whole.length - 100));
    await assert.rejects(ensureAgents(pkg, home)!, /./);
    assert.deepEqual(left(), []);
    // whole again: fine
    writeFileSync(file, whole);
    assert.equal((await ensureAgents(pkg, home))?.unpacked, true);
    // the stream is right but not the pack of this package
    await assert.rejects(unpackAgents(file, join(dir, 'x'), '0'.repeat(64)), /not the one built with the app/);
    // a hand-made pack with a path outside its folder
    const len = (h: object) => {
      const j = Buffer.from(JSON.stringify(h));
      const b = Buffer.alloc(4);
      b.writeUInt32BE(j.length);
      return Buffer.concat([b, j]);
    };
    const evil = brotliCompressSync(Buffer.concat([len({ p: '../escape.txt', t: 'f', s: 1 }), Buffer.from('x'), Buffer.alloc(4)]));
    writeFileSync(join(dir, 'evil.pack'), evil);
    const sha = createHash('sha256').update(evil).digest('hex');
    await assert.rejects(unpackAgents(join(dir, 'evil.pack'), join(dir, 'evil-out'), sha), /outside its folder/);
    assert.equal(existsSync(join(dir, 'escape.txt')), false);
    // whole as Brotli, but its last entry missing (a pack written by a build that stopped)
    const cut = brotliCompressSync(Buffer.concat([len({ p: 'a.txt', t: 'f', s: 1 }), Buffer.from('x')]));
    writeFileSync(join(dir, 'cut.pack'), cut);
    await assert.rejects(unpackAgents(join(dir, 'cut.pack'), join(dir, 'cut-out'), createHash('sha256').update(cut).digest('hex')), /ends too early/);
    const short = brotliCompressSync(Buffer.concat([len({ p: 'a.txt', t: 'f', s: 5 }), Buffer.from('x'), Buffer.alloc(4)]));
    writeFileSync(join(dir, 'short.pack'), short);
    await assert.rejects(unpackAgents(join(dir, 'short.pack'), join(dir, 'short-out'), createHash('sha256').update(short).digest('hex')), /ends too early/);
    assert.equal(packInfo(join(dir, 'nothing')), undefined);
    void info;
  });
});

export type { PackInfo };
