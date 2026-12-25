// The files of a message in the window: the marks they are in its text (src/attachments/store.ts), and a picture made
// ready for a model – the size one looks at, in a format every model server takes.
import { svgParts } from './svg.js';

const MARK = /\[\[file:([a-z0-9]{12}) ([^\]\n]*)\]\]/g;

/** the files a text names, each once: { id, name } */
export function filesIn(text) {
  const seen = new Map();
  for (const m of text.matchAll(MARK)) if (!seen.has(m[1])) seen.set(m[1], { id: m[1], name: m[2] });
  return [...seen.values()];
}
/** the words of a text without its files */
export const wordsOf = (text) => (text.includes('[[file:') ? text.replace(MARK, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : text);
/** the words, or the names of the files when there are none */
export const titleOf = (text) => wordsOf(text) || filesIn(text).map((f) => f.name).join(', ');

/** as much of a picture as a model looks at: 1920 × 1200 (about 2,300 tokens) */
const AREA = 1920 * 1200;
/** a model's server refuses a picture thinner than this, or much longer than it is wide */
const SIDE = 32;
const RATIO = 100;
/** a picture larger than this is written again, smaller */
const BYTES = 3 * 1024 * 1024;

/** the size a picture is drawn in (w, h) and the ground it stands on (cw, ch: the same, but for a very thin one) */
export function sizeFor(width, height) {
  const k = Math.min(1, Math.sqrt(AREA / (width * height)));
  const w = Math.max(1, Math.round(width * k));
  const h = Math.max(1, Math.round(height * k));
  return { w, h, cw: Math.max(w, SIDE, Math.ceil(h / RATIO)), ch: Math.max(h, SIDE, Math.ceil(w / RATIO)) };
}

const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const u32 = (b, i) => u16(b, i) * 65536 + u16(b, i + 2);

/**
 * What a picture is, by its bytes – undefined: none the window can open. `plain`: a model's server reads it the same
 * way as the window does. Not plain: turned by its camera's note, see-through, 16 bits, for print, cut off, moving.
 */
export function pictureType(b, name = '') {
  if (ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n') {
    let see = false;
    let end = false;
    for (let i = 8; i + 8 <= b.length;) {
      const type = ascii(b, i + 4, i + 8);
      if (type === 'tRNS') see = true;
      if (type === 'IEND') end = true;
      i += 12 + u32(b, i);
    }
    return { type: 'png', plain: end && !see && b[24] <= 8 && [0, 2, 3].includes(b[25]) };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'jpeg', plain: jpegPlain(b) };
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return { type: 'gif', plain: false };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return { type: 'webp', plain: false };
  if (/^ftypavi[fs]/.test(ascii(b, 4, 12))) return { type: 'avif', plain: false };
  if (ascii(b, 0, 2) === 'BM' && b.length > 26 && [12, 40, 52, 56, 64, 108, 124].includes(b[14])) return { type: 'bmp', plain: false };
  const head = new TextDecoder().decode(b.subarray(0, 4096));
  if (/^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>[]*(?:\[[^\]]*\])?[^>]*>\s*)*<svg[\s>]/i.test(head) || (/\.svg$/i.test(name) && /<svg[\s>]/.test(head))) return { type: 'svg', plain: false };
  return undefined;
}

function jpegPlain(b) {
  // (what stands after its end – some cameras write more – does not count)
  let end = false;
  for (let i = b.length - 2; i > Math.max(0, b.length - 65_536) && !end; i--) end = b[i] === 0xff && b[i + 1] === 0xd9;
  if (!end) return false;
  for (let i = 2; i + 4 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m === 0xda) break;
    const at = i + 4;
    // Exif: how the camera was held (6: turned right …)
    if (m === 0xe1 && ascii(b, at, at + 4) === 'Exif') {
      const t = at + 6;
      const le = b[t] === 0x49;
      const r16 = (p) => (le ? b[p] | (b[p + 1] << 8) : u16(b, p));
      const r32 = (p) => (le ? r16(p) + r16(p + 2) * 65536 : u32(b, p));
      const dir = t + r32(t + 4);
      for (let k = 0; k < r16(dir) && dir + 14 + k * 12 < b.length; k++) if (r16(dir + 2 + k * 12) === 0x0112 && r16(dir + 10 + k * 12) > 1) return false;
    }
    // its frame: bits, and one (grey) or three colours (four: for print)
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return b[at] === 8 && (b[at + 5] === 1 || b[at + 5] === 3);
    i += 2 + u16(b, i + 2);
  }
  return false;
}

const dataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** an SVG larger than this, or with more to draw (a second or two), is a text for the model */
const SVG_BYTES = 10 * 1024 * 1024;
const SVG_PARTS = 150_000;
/** an SVG is drawn by an <img>, in a size its lines can be seen in; what it links to is not loaded */
async function svgPicture(bytes) {
  // (the window stands still while it is drawn)
  if (bytes.length > SVG_BYTES || svgParts(new TextDecoder().decode(bytes)) > SVG_PARTS) throw new Error('there is too much in it to draw');
  const img = new Image();
  img.src = await dataUrl(new Blob([bytes], { type: 'image/svg+xml' }));
  await img.decode();
  const [w, h] = [img.naturalWidth || 300, img.naturalHeight || 150];
  const k = Math.max(1, 1000 / Math.max(w, h));
  return { img, width: Math.round(w * k), height: Math.round(h * k) };
}

/** a picture opened, or an error: a damaged one is none (an <img> shows what there is of it, or nothing) */
const openPicture = async (is, bytes) => (is.type === 'svg' ? svgPicture(bytes) : createImageBitmap(new Blob([bytes])).then((img) => ({ img, width: img.width, height: img.height })));

/** a picture as it is, for the window: its address and its size (undefined: it is none, or damaged) */
export async function wholePicture(bytes, name) {
  const is = pictureType(bytes, name);
  const src = is && (await openPicture(is, bytes).catch(() => undefined));
  src?.img.close?.();
  return src && { url: await dataUrl(new Blob([bytes], { type: is.type === 'svg' ? 'image/svg+xml' : `image/${is.type}` })), width: src.width, height: src.height };
}

/** is anything in it see-through – and is what one sees mostly light: on white it would be lost */
function seeThrough(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let see = false;
  let light = 0;
  let all = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 255) see = true;
    light += (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * d[i + 3];
    all += d[i + 3];
  }
  return { see, light: all > 0 && light / all > 170 };
}

/**
 * A chosen file as a picture for a model: undefined when it is none; { unseen } when it is one and cannot be opened;
 * else its size, and `view` (a data URL) when the model does not get the file as it is.
 */
export async function seePicture(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const is = pictureType(bytes, file.name);
  if (!is) return undefined;
  let src;
  try {
    src = await openPicture(is, bytes);
    const s = sizeFor(src.width, src.height);
    if (is.plain && file.size <= BYTES && s.w === src.width && s.cw === s.w && s.ch === s.h) return { width: src.width, height: src.height };
    const canvas = new OffscreenCanvas(s.cw, s.ch);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    const [x, y] = [Math.floor((s.cw - s.w) / 2), Math.floor((s.ch - s.h) / 2)];
    ctx.drawImage(src.img, x, y, s.w, s.h);
    const t = seeThrough(ctx, s.cw, s.ch);
    if (t.see) {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = t.light ? '#1e1e1e' : '#ffffff';
      ctx.fillRect(0, 0, s.cw, s.ch);
    }
    // a photo as a photo; all else without loss, unless that is far larger
    let out = is.type === 'jpeg' ? undefined : await canvas.convertToBlob({ type: 'image/png' });
    if (!out || out.size > BYTES) out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    return { view: await dataUrl(out), width: s.cw, height: s.ch };
  } catch {
    // (an SVG that cannot be drawn is still a text)
    return is.type === 'svg' ? undefined : { unseen: true };
  } finally {
    src?.img.close?.();
  }
}

/** a picture in the small size a list shows it in */
export async function smallPicture(url, height = 144) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const k = Math.min(1, height / img.naturalHeight, (height * 3) / img.naturalWidth);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return dataUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

const le16 = (b, i) => b[i] | (b[i + 1] << 8);
const le24 = (b, i) => le16(b, i) | (b[i + 2] << 16);
/** the points of a picture, as its first bytes say (0: they do not) */
export function pointsOf(b, type) {
  if (type === 'png') return u32(b, 16) * u32(b, 20);
  if (type === 'gif') return le16(b, 6) * le16(b, 8);
  if (type === 'bmp') return b[14] === 12 ? le16(b, 18) * le16(b, 20) : (le24(b, 18) + b[21] * 2 ** 24) * Math.abs((le24(b, 22) + b[25] * 2 ** 24) | 0);
  if (type === 'webp') {
    const kind = ascii(b, 12, 16);
    if (kind === 'VP8X') return (le24(b, 24) + 1) * (le24(b, 27) + 1);
    if (kind === 'VP8L') return ((le16(b, 21) & 0x3fff) + 1) * (((le24(b, 22) >> 6) & 0x3fff) + 1);
    return (le16(b, 26) & 0x3fff) * (le16(b, 28) & 0x3fff);
  }
  if (type === 'jpeg') {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return u16(b, i + 5) * u16(b, i + 7);
      i += 2 + u16(b, i + 2);
    }
  }
  if (type === 'avif') {
    // (it may be made of tiles: each says its size, and the whole does)
    let most = 0;
    for (let i = 0; i < Math.min(b.length - 16, 65_536); i++) if (b[i] === 0x69 && ascii(b, i, i + 4) === 'ispe') most = Math.max(most, u32(b, i + 8) * u32(b, i + 12));
    return most;
  }
  return 0;
}

/** a picture with more points than this (a photo of today's telephones has 12 to 50 million) is opened only by a click */
const PREVIEW_POINTS = 50_000_000;
/**
 * The small picture of a file that nobody asked to see yet. undefined: it is no picture, or one that is opened only by a
 * click – a very large one, and an SVG, which is a program to draw: who attached it says how long that takes.
 */
export async function previewOf(bytes, name) {
  const is = pictureType(bytes, name);
  if (!is || is.type === 'svg' || pointsOf(bytes, is.type) > PREVIEW_POINTS) return undefined;
  const whole = await wholePicture(bytes, name);
  if (!whole) throw new Error(DAMAGED);
  return smallPicture(whole.url);
}
export const DAMAGED = 'the picture could not be opened – it is damaged or not complete';

/**
 * The files of a paste or a drop. A text copied from Word or Excel brings a picture of itself along: it is pasted as
 * text; files copied in a file manager may bring their names along: they are pasted as files.
 */
export function filesOf(data, pathOf) {
  const files = [...(data?.files ?? [])];
  if (!files.length) return [];
  return !data.getData('text/plain').trim() || files.some((f) => pathOf(f)) ? files : [];
}
