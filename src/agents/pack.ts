import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, open, symlink, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createBrotliDecompress } from 'node:zlib';

/**
 * The bundled agents as one file in the desktop package (vendor/agents.pack, described by
 * vendor/agents.pack.json), unpacked once into the user's Kurultay folder instead of with the app
 * at every start. The portable exe unpacks all of itself into %TEMP% each time it starts – the
 * agents were more than half of it (some 400 MB in 1,500 files, an antivirus scanning each one
 * every time); as one compressed file they cost the start a fraction of a second, and they are
 * unpacked once per version of them (the pack's hash names their folder): an update with other
 * agents unpacks those once, one with the same agents nothing.
 *
 * The pack: a Brotli stream of entries, each a 4-byte big-endian length, a JSON header
 * ({p: path with "/", t: f(ile)|d(ir)|l(ink), m: mode, s: size, l: link target}) and, for a
 * file, its bytes; a length of 0 ends it.
 */

export const PACK_FORMAT = 1;
/** the file in an unpacked folder that says it is whole: written last */
export const UNPACKED_MARK = '.kurultay-pack.json';

export interface PackInfo {
  format: number;
  /** names the unpacked folder: the first 16 hex digits of sha256 */
  hash: string;
  /** of the pack file, checked as it is unpacked */
  sha256: string;
  size: number;
  files: number;
  /** what is looked at on every start (programs and native modules, what an antivirus takes away), with their sizes */
  check: Array<{ p: string; s: number }>;
  /** what was packed (see agentsFingerprint): a build with the same agents takes the pack it made before */
  source?: string;
}

type Header = { p: string; t: 'f' | 'd' | 'l'; m?: number; s?: number; l?: string };

/** a program or a native module: what an antivirus removes */
const watched = (p: string, mode: number) => /\.(exe|dll|node|so|dylib|cmd)$/i.test(p) || (mode & 0o111) !== 0;

function entries(src: string): Array<{ rel: string; abs: string }> {
  const out: Array<{ rel: string; abs: string }> = [];
  const walk = (dir: string, rel: string) => {
    for (const n of readdirSync(dir).sort()) {
      const abs = join(dir, n);
      const r = rel ? `${rel}/${n}` : n;
      out.push({ rel: r, abs });
      if (lstatSync(abs).isDirectory()) walk(abs, r);
    }
  };
  walk(src, '');
  return out;
}

const frame = (h: Header) => {
  const json = Buffer.from(JSON.stringify(h));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length);
  return Buffer.concat([len, json]);
};

/** the folders `ids` of `src` as they are (paths, kinds, sizes, modes, times, links): whether a pack of them is still theirs */
export function agentsFingerprint(src: string, ids: string[]): string {
  const h = createHash('sha256');
  for (const id of ids) {
    h.update(`${id}\n`);
    for (const e of entries(join(src, id))) {
      const st = lstatSync(e.abs);
      h.update(`${e.rel}\0${st.isSymbolicLink() ? `l:${readlinkSync(e.abs)}` : st.isDirectory() ? 'd' : `f:${st.size}:${st.mode & 0o777}:${Math.round(st.mtimeMs)}`}\n`);
    }
  }
  return h.digest('hex');
}

/**
 * Pack the folders `ids` of `src` (vendor/agents) into `out`; writes `${out}.json` (PackInfo).
 * `quality`: Brotli's – 5 packs the agents (some 500 MB) in seconds where 9 takes minutes, a tenth
 * larger; the same agents pack to the same bytes, so an update with them unpacks nothing.
 */
export async function packAgents(src: string, ids: string[], out: string, quality = 5): Promise<PackInfo> {
  const fingerprint = agentsFingerprint(src, ids);
  const list = ids.flatMap((id) => [{ rel: id, abs: join(src, id) }, ...entries(join(src, id)).map((e) => ({ rel: `${id}/${e.rel}`, abs: e.abs }))]);
  const total = list.reduce((n, e) => n + (lstatSync(e.abs).isFile() ? lstatSync(e.abs).size : 0), 0);
  const check: PackInfo['check'] = [];
  let files = 0;
  async function* source() {
    for (const e of list) {
      const st = lstatSync(e.abs);
      if (st.isSymbolicLink()) yield frame({ p: e.rel, t: 'l', l: readlinkSync(e.abs) });
      else if (st.isDirectory()) yield frame({ p: e.rel, t: 'd' });
      else {
        files++;
        const mode = st.mode & 0o777;
        if (watched(e.rel, process.platform === 'win32' ? 0 : mode)) check.push({ p: e.rel, s: st.size });
        yield frame({ p: e.rel, t: 'f', m: mode, s: st.size });
        for await (const c of createReadStream(e.abs)) yield c as Buffer;
      }
    }
    yield Buffer.alloc(4);
  }
  mkdirSync(dirname(out), { recursive: true });
  await pipeline(source, createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: total } }), createWriteStream(out));
  const sha256 = createHash('sha256');
  for await (const c of createReadStream(out)) sha256.update(c as Buffer);
  const digest = sha256.digest('hex');
  const info: PackInfo = { format: PACK_FORMAT, hash: digest.slice(0, 16), sha256: digest, size: statSync(out).size, files, check, source: fingerprint };
  writeFileSync(`${out}.json`, `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

/** a path of the pack inside `dest`, or an error (absolute, or "..") */
function inside(dest: string, p: string): string {
  const n = normalize(p.replace(/\//g, sep));
  if (!p || isAbsolute(n) || n.split(sep).includes('..')) throw new Error(`the agents' pack names a path outside its folder: ${p}`);
  return join(dest, n);
}

/** Unpack `pack` into `dest` (which must not be there); its sha256 must be `sha256`. */
export async function unpackAgents(pack: string, dest: string, sha256: string): Promise<void> {
  mkdirSync(dest, { recursive: true });
  const hash = createHash('sha256');
  const tap = new Transform({
    transform(c: Buffer, _e, cb) {
      hash.update(c);
      cb(null, c);
    },
  });
  let buf: Buffer = Buffer.alloc(0);
  let header: Header | undefined;
  let left = 0;
  let fh: FileHandle | undefined;
  let ended = false;
  const startEntry = async (h: Header) => {
    const abs = inside(dest, h.p);
    if (h.t === 'd') await mkdir(abs, { recursive: true });
    else if (h.t === 'l') {
      await mkdir(dirname(abs), { recursive: true });
      await symlink(h.l ?? '', abs);
    } else {
      await mkdir(dirname(abs), { recursive: true });
      fh = await open(abs, 'w', h.m ?? 0o644);
      left = h.s ?? 0;
      if (!left) await endFile();
    }
  };
  const endFile = async () => {
    await fh?.close();
    fh = undefined;
    header = undefined;
  };
  const sink = new Writable({
    async write(chunk: Buffer, _e, cb) {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        for (;;) {
          if (ended) {
            if (buf.length) throw new Error('the agents\' pack goes on after its end');
            break;
          }
          if (header && fh) {
            if (!buf.length) break;
            const n = Math.min(left, buf.length);
            await fh.write(buf.subarray(0, n));
            buf = buf.subarray(n);
            left -= n;
            if (!left) await endFile();
            continue;
          }
          if (buf.length < 4) break;
          const len = buf.readUInt32BE(0);
          if (!len) {
            ended = true;
            buf = buf.subarray(4);
            continue;
          }
          if (buf.length < 4 + len) break;
          const h = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')) as Header;
          buf = buf.subarray(4 + len);
          header = h.t === 'f' ? h : undefined;
          await startEntry(h);
        }
        cb();
      } catch (e) {
        cb(e as Error);
      }
    },
    final(cb) {
      cb(ended && !fh ? null : new Error('the agents\' pack ends too early – it is not whole'));
    },
  });
  try {
    await pipeline(createReadStream(pack), tap, createBrotliDecompress(), sink);
    const got = hash.digest('hex');
    if (got !== sha256) throw new Error(`the agents' pack is not the one built with the app (sha256 ${got.slice(0, 16)}…, expected ${sha256.slice(0, 16)}…)`);
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

const cache = new Map<string, PackInfo | null>();
/** the pack of a package (pkgRoot/vendor/agents.pack.json), if it has one */
export function packInfo(pkgRoot: string): PackInfo | undefined {
  if (!cache.has(pkgRoot)) {
    const f = join(pkgRoot, 'vendor', 'agents.pack.json');
    let info: PackInfo | null = null;
    try {
      if (existsSync(f)) info = JSON.parse(readFileSync(f, 'utf8')) as PackInfo;
    } catch {
      info = null;
    }
    cache.set(pkgRoot, info);
  }
  return cache.get(pkgRoot) ?? undefined;
}

/** where the agents of a pack are unpacked: <Kurultay folder>/bundled-agents/<hash> */
export const unpackedRoot = (home: string) => join(home, 'bundled-agents');
export const unpackedDir = (home: string, info: Pick<PackInfo, 'hash'>) => join(unpackedRoot(home), info.hash);

/** is the folder whole: its mark names this pack, and the programs are there with their sizes */
export function unpackedWhole(dir: string, info: PackInfo): boolean {
  try {
    const mark = JSON.parse(readFileSync(join(dir, UNPACKED_MARK), 'utf8')) as { sha256?: string };
    if (mark.sha256 !== info.sha256) return false;
    return info.check.every((c) => {
      try {
        return statSync(inside(dir, c.p)).size === c.s;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export interface EnsureResult {
  dir: string;
  /** they were unpacked now (the first start of these agents, or some were missing) */
  unpacked: boolean;
  /** the folders of other packs taken away (earlier versions) */
  removed: string[];
  ms: number;
}

const running = new Map<string, Promise<EnsureResult>>();

/** the agents of a package are being unpacked now (the first start of them: it takes seconds) */
export function agentsUnpacking(pkgRoot: string, home: string): boolean {
  const info = packInfo(pkgRoot);
  return !!info && running.has(unpackedDir(home, info));
}

/** the package's pack has this agent (its programs are among what it looks at) */
export function packHas(pkgRoot: string, agent: string): boolean {
  return !!packInfo(pkgRoot)?.check.some((c) => c.p.split(/[\\/]/)[0] === agent);
}

/**
 * The agents of the package ready in their folder: nothing to do when it is whole (a look at the
 * programs); else unpacked into a folder of its own next to it and put in place by a rename, so a
 * start that stops halfway leaves nothing half done. The folders of other packs go (an earlier
 * version's, after an update); one still in use (Windows) stays for the next start.
 */
export function ensureAgents(pkgRoot: string, home: string): Promise<EnsureResult> | undefined {
  const info = packInfo(pkgRoot);
  if (!info) return undefined;
  const dir = unpackedDir(home, info);
  const busy = running.get(dir);
  if (busy) return busy;
  const p = (async (): Promise<EnsureResult> => {
    const t0 = Date.now();
    let unpacked = false;
    if (!unpackedWhole(dir, info)) {
      const tmp = `${dir}.part-${process.pid}-${Date.now()}`;
      try {
        await unpackAgents(join(pkgRoot, 'vendor', 'agents.pack'), tmp, info.sha256);
        writeFileSync(join(tmp, UNPACKED_MARK), JSON.stringify({ sha256: info.sha256, at: new Date().toISOString() }));
        // the folder there (missing programs): out of the way first; a program of it still running keeps it
        if (existsSync(dir)) {
          const old = `${dir}.old-${process.pid}-${Date.now()}`;
          renameSync(dir, old);
          rmSync(old, { recursive: true, force: true, maxRetries: 2 });
        }
        renameSync(tmp, dir);
        unpacked = true;
      } catch (e) {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 2 });
        // another start put it in place meanwhile
        if (!unpackedWhole(dir, info)) throw e;
      }
    }
    const removed: string[] = [];
    for (const n of existsSync(unpackedRoot(home)) ? readdirSync(unpackedRoot(home)) : []) {
      if (n === info.hash) continue;
      const f = join(unpackedRoot(home), n);
      try {
        rmSync(f, { recursive: true, force: true });
        removed.push(n);
      } catch {
        /* in use: the next start */
      }
    }
    return { dir, unpacked, removed, ms: Date.now() - t0 };
  })().finally(() => running.delete(dir));
  running.set(dir, p);
  return p;
}
