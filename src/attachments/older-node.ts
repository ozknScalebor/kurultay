import { createRequire } from 'node:module';

type Fn = (x: unknown, i: number) => unknown;

/**
 * PDF.js is written for Node 22; Kurultay runs on Node 20, too. What it uses and an older Node does not have is added
 * here – in the thread that reads the file, and nothing that is there is changed.
 */
export function forOlderNode(): void {
  const add = (on: object, all: Record<string, unknown>): void => {
    for (const [name, value] of Object.entries(all)) if (!(name in on)) Object.defineProperty(on, name, { value, writable: true, configurable: true });
  };
  // what every iterator of the language has above it
  const iterator = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object;
  add(globalThis, { Iterator: Object.assign(function Iterator() { /* only its prototype is used */ }, { prototype: iterator }) });
  add(iterator, {
    *map(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) yield fn(x, i++); },
    *filter(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) if (fn(x, i++)) yield x; },
    *flatMap(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) yield* fn(x, i++) as Iterable<unknown>; },
    *take(this: Iterable<unknown>, n: number) { let i = 0; if (n > 0) for (const x of this) { yield x; if (++i >= n) return; } },
    *drop(this: Iterable<unknown>, n: number) { let i = 0; for (const x of this) if (i++ >= n) yield x; },
    some(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) if (fn(x, i++)) return true; return false; },
    every(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) if (!fn(x, i++)) return false; return true; },
    find(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) if (fn(x, i++)) return x; return undefined; },
    forEach(this: Iterable<unknown>, fn: Fn) { let i = 0; for (const x of this) fn(x, i++); },
    reduce(this: Iterable<unknown>, fn: (sum: unknown, x: unknown, i: number) => unknown, ...first: unknown[]) { return [...this].reduce(fn, ...(first as [unknown])); },
    toArray(this: Iterable<unknown>) { return [...this]; },
  });
  add(Set.prototype, { intersection(this: Set<unknown>, other: ReadonlySet<unknown>) { return new Set([...this].filter((x) => other.has(x))); } });
  add(URL, { parse: (url: string, base?: string) => (URL.canParse(url, base) ? new URL(url, base) : null) });
  add(ArrayBuffer.prototype, {
    transferToFixedLength(this: ArrayBuffer, length = this.byteLength) {
      const b = new ArrayBuffer(length);
      new Uint8Array(b).set(new Uint8Array(this, 0, Math.min(length, this.byteLength)));
      return b;
    },
  });
  for (const b of [Response, Blob]) add(b.prototype, { async bytes(this: Blob) { return new Uint8Array(await this.arrayBuffer()); } });
  add(process, { getBuiltinModule: createRequire(import.meta.url) });
}
