/**
 * An SVG drawn to a picture. It is a program more than a picture: a few lines can ask for more than any computer draws in a
 * year. So the app's window never draws one; it is done here, in a process of its own that is ended when it takes too long.
 */
import { WebContentsView } from 'electron';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { sizeFor } from './renderer/files.js';

const LIMIT_MS = 10_000;
/** a larger one is a text for the model */
const BYTES = 10 * 1024 * 1024;

/* What runs in that process: an <img> loads nothing of what the drawing links to, and runs no script in it. */
const open = async (data) => {
  const img = (globalThis.img = new globalThis.Image());
  img.src = `data:image/svg+xml;base64,${data}`;
  await img.decode();
  return [img.naturalWidth || 300, img.naturalHeight || 150];
};
const draw = async (width, height) => {
  const canvas = new globalThis.OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(globalThis.img, 0, 0, width, height);
  const png = await canvas.convertToBlob({ type: 'image/png' });
  return new Promise((done, fail) => {
    const r = new globalThis.FileReader();
    r.onload = () => done(r.result.slice(r.result.indexOf(',') + 1));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(png);
  });
};

/** those that were too much: the next look at them does not wait as long once more */
const tooMuch = new Set();

async function drawn(bytes) {
  const its = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length > BYTES || tooMuch.has(its)) return undefined;
  const view = new WebContentsView({ webPreferences: { partition: 'drawing', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false } });
  const page = view.webContents;
  let timer;
  const late = new Promise((_done, fail) => {
    timer = globalThis.setTimeout(() => {
      tooMuch.add(its);
      fail(new Error('it takes too long'));
    }, LIMIT_MS);
    page.once('render-process-gone', () => fail(new Error('its process ended')));
  });
  late.catch(() => page.isDestroyed() || page.forcefullyCrashRenderer());
  const run = (f, ...args) => Promise.race([late, page.executeJavaScript(`(${f})(${args.map((a) => JSON.stringify(a)).join(', ')})`)]);
  try {
    await Promise.race([late, page.loadURL('about:blank')]);
    const [w, h] = await run(open, Buffer.from(bytes).toString('base64'));
    // (small ones larger: their lines are to be seen)
    const k = Math.max(1, 1000 / Math.max(w, h));
    const [width, height] = [Math.round(w * k), Math.round(h * k)];
    const s = sizeFor(width, height);
    return { png: Buffer.from(await run(draw, s.w, s.h), 'base64'), width, height };
  } catch {
    return undefined;
  } finally {
    globalThis.clearTimeout(timer);
    // (`view`, not only its page: with nothing holding it, it goes in the middle of the work)
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
  }
}

let before = Promise.resolve();
/** { png, width, height } – the size it says it has; undefined: it is none, or too much to draw. One after another. */
export const drawSvg = (bytes) => (before = before.then(() => drawn(bytes)).catch(() => undefined));
