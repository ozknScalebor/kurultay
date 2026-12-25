/** Reads one file in a thread of its own (see extract.ts): `{ path, name }` in, its type and text – or what is wrong with it – out. */
import { parentPort, workerData } from 'node:worker_threads';
import { FileProblem, IMAGE_TYPES, extract, sniff } from './extract.js';

const { path, name, max } = workerData as { path: string; name: string; max?: number };
try {
  const type = await sniff(path, name);
  parentPort!.postMessage({ type, ...(IMAGE_TYPES.includes(type) ? {} : { text: await extract(path, type, max) }) });
} catch (e) {
  parentPort!.postMessage({ problem: e instanceof FileProblem ? e.message : e instanceof RangeError ? 'it is too complex to read' : 'it could not be read', detail: e instanceof Error ? e.message : String(e) });
}
