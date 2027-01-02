/**
 * Bug reports from the app: each a row of a table on a Confluence page of its own – "Kurultay – Bug reports" – under
 * the page Kurultay is downloaded from (or the one Settings names). The page is made the first time; rows are added
 * at its end, a save another person made meanwhile read again first (409: the page changed). The sign-in is the one
 * of the updates: the personal access token (Bearer), then user name and token (Basic).
 */
import { AS_PROGRAM } from '../integrations/jira.js';

type Fetch = typeof fetch;
export type Via = 'bearer' | 'basic';
export interface ConfluenceAuth {
  token?: string;
  user?: string;
}

/** A page of Confluence: its server (with the context path, /confluence say) and the page – by number, or by space and title */
export interface ConfluencePlace {
  base: string;
  id?: string;
  space?: string;
  title?: string;
}

export interface BugReport {
  title: string;
  description: string;
  /** Kurultay's version */
  version: string;
  /** the operating system: Windows 10.0.22631 x64 */
  system: string;
  /** when it was written: 2026-12-19 14:05 */
  at: string;
}

export interface BugSent {
  /** the bug's number on the page */
  n: number;
  /** the page's address */
  url: string;
  page: string;
}

export const BUG_PAGE_TITLE = 'Kurultay – Bug reports';
export const BUG_TITLE_MAX = 200;
export const BUG_TEXT_MAX = 20_000;
const HEAD = ['#', 'Date', 'Reported by', 'Title', 'Description', 'Version', 'System'];

/**
 * The page an address names: …/download/attachments/<id>/<file> (a file attached to it – the update file),
 * …/pages/viewpage.action?pageId=<id>, …/spaces/<KEY>/pages/<id>/…, …/display/<KEY>/<Title>. What comes before is
 * the server with its context path.
 */
export function confluencePlace(address: string): ConfluencePlace {
  let u: URL;
  try {
    u = new URL(address.trim());
  } catch {
    throw new Error(`not an address of a Confluence page: ${address}`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`not an address of a Confluence page: ${address}`);
  const p = u.pathname;
  const at = (re: RegExp) => re.exec(p);
  let m = at(/^(.*?)\/download\/attachments\/(\d+)(?:\/|$)/) ?? at(/^(.*?)\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/);
  if (m) return { base: `${u.origin}${m[1]}`, id: m[2] };
  m = at(/^(.*?)\/pages\/viewpage\.action$/);
  if (m && /^\d+$/.test(u.searchParams.get('pageId') ?? '')) return { base: `${u.origin}${m[1]}`, id: u.searchParams.get('pageId')! };
  m = at(/^(.*?)\/display\/([^/]+)\/([^/]+)\/?$/);
  if (m) return { base: `${u.origin}${m[1]}`, space: decodeURIComponent(m[2]), title: decodeURIComponent(m[3].replace(/\+/g, ' ')) };
  throw new Error(`not an address of a Confluence page: ${address} – give the page's address (…/pages/viewpage.action?pageId=…, …/display/SPACE/Title or …/spaces/SPACE/pages/…)`);
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** text as a table cell: escaped, its lines kept */
const cell = (t: string) => `<td>${esc(t.trim()).replace(/\r?\n/g, '<br/>') || '–'}</td>`;

/** the page as it is made the first time: a line on what it is, and the table's head */
export function bugPageBody(): string {
  return `<p>Bugs reported from the Kurultay app (the bug button beside Settings), the newest at the end.</p><table><tbody><tr>${HEAD.map((x) => `<th>${x}</th>`).join('')}</tr></tbody></table>`;
}

/** the page with the bug as the last row of its (last) table – a page whose table was taken away gets a new one; the bug's number */
export function withBugRow(body: string, bug: BugReport, by: string): { body: string; n: number } {
  const end = body.lastIndexOf('</tbody>');
  const start = end < 0 ? -1 : body.lastIndexOf('<tbody', end);
  if (end < 0 || start < 0) {
    const fresh = withBugRow(bugPageBody().replace(/^<p>.*?<\/p>/, ''), bug, by);
    return { body: `${body}${fresh.body}`, n: fresh.n };
  }
  const rows = body.slice(start, end).match(/<tr[\s>]/g)?.length ?? 0;
  const heads = /<th[\s>]/.test(body.slice(start, end)) ? 1 : 0;
  const n = rows - heads + 1;
  const row = `<tr><td>${n}</td>${[bug.at, by, bug.title, bug.description, bug.version, bug.system].map(cell).join('')}</tr>`;
  return { body: `${body.slice(0, end)}${row}${body.slice(end)}`, n };
}

interface Page {
  id: string;
  title: string;
  space?: { key?: string };
  version?: { number?: number };
  body?: { storage?: { value?: string } };
  _links?: { webui?: string; base?: string };
}

class ConfluenceError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A few calls of Confluence's REST API, with the sign-in that works (found by the first read). */
export class Confluence {
  private via?: Via;

  constructor(
    readonly base: string,
    private readonly auth: ConfluenceAuth,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs = 30_000,
  ) {}

  private headers(via: Via): Record<string, string> {
    return via === 'bearer' ? { Authorization: `Bearer ${this.auth.token}` } : { Authorization: `Basic ${Buffer.from(`${this.auth.user}:${this.auth.token}`).toString('base64')}` };
  }

  async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    if (!this.auth.token) throw new Error('no token for Confluence: set the CONFLUENCE_TOKEN environment variable to a personal access token (or "update.token" in Settings › General)');
    const ways: Via[] = this.via ? [this.via] : ['bearer', ...(this.auth.user ? (['basic'] as Via[]) : [])];
    let last: Response | undefined;
    for (const via of ways) {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        method: init.method ?? 'GET',
        headers: { ...AS_PROGRAM, ...this.headers(via), accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      // a sign-in page instead of the answer, or the token not taken: the next way
      const html = /text\/html/i.test(res.headers.get('content-type') ?? '');
      if (res.status === 401 || (res.ok && html)) {
        await res.body?.cancel().catch(() => undefined);
        last = res;
        continue;
      }
      this.via = via;
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 300);
        let said = text;
        try {
          said = (JSON.parse(text) as { message?: string }).message ?? text;
        } catch {
          /* as it came */
        }
        throw new ConfluenceError(`Confluence: HTTP ${res.status} for ${path.split('?')[0]}${said ? ` – ${said}` : ''}`, res.status);
      }
      return (await res.json()) as T;
    }
    throw new ConfluenceError(`Confluence did not take the token (${last && last.status >= 400 ? `HTTP ${last.status}` : 'a sign-in page'}): check CONFLUENCE_TOKEN${this.auth.user ? '' : ' – or the Jira user name for a sign-in with user name and token'}`, 401);
  }

  page(id: string, body = false): Promise<Page> {
    return this.call<Page>(`/rest/api/content/${encodeURIComponent(id)}?expand=space,version${body ? ',body.storage' : ''}`);
  }

  async byTitle(space: string, title: string, body = false): Promise<Page | undefined> {
    const r = await this.call<{ results?: Page[] }>(`/rest/api/content?type=page&spaceKey=${encodeURIComponent(space)}&title=${encodeURIComponent(title)}&expand=space,version${body ? ',body.storage' : ''}`);
    return r.results?.find((x) => x.title === title);
  }

  async me(): Promise<string | undefined> {
    const u = await this.call<{ displayName?: string; username?: string; publicName?: string }>('/rest/api/user/current').catch(() => undefined);
    return u?.displayName || u?.publicName || u?.username || undefined;
  }

  link(p: Page): string {
    return p._links?.webui ? `${this.base}${p._links.webui}` : `${this.base}/pages/viewpage.action?pageId=${p.id}`;
  }

  create(space: string, parent: string, title: string, body: string): Promise<Page> {
    return this.call<Page>('/rest/api/content', { method: 'POST', body: { type: 'page', title, space: { key: space }, ancestors: [{ id: parent }], body: { storage: { value: body, representation: 'storage' } } } });
  }

  update(p: Page, body: string, message: string): Promise<Page> {
    return this.call<Page>(`/rest/api/content/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { id: p.id, type: 'page', title: p.title, version: { number: (p.version?.number ?? 1) + 1, message }, body: { storage: { value: body, representation: 'storage' } } } });
  }
}

/**
 * Write a bug as the last row of the bug page under the page at `address` – the page made the first time. A save
 * another person made meanwhile (409): read again and added to that, a few times.
 */
export async function reportBug(address: string, auth: ConfluenceAuth, bug: BugReport, opts: { fetchImpl?: Fetch; by?: string; timeoutMs?: number } = {}): Promise<BugSent> {
  const title = bug.title.trim();
  if (!title) throw new Error('write what the bug is (its title)');
  if (title.length > BUG_TITLE_MAX) throw new Error(`the title is too long (${title.length} characters, at most ${BUG_TITLE_MAX}) – put the rest in the description`);
  if (bug.description.length > BUG_TEXT_MAX) throw new Error(`the description is too long (${bug.description.length} characters, at most ${BUG_TEXT_MAX})`);
  const place = confluencePlace(address);
  const c = new Confluence(place.base, auth, opts.fetchImpl, opts.timeoutMs);
  const forbidden = (e: unknown, what: string) => (e instanceof ConfluenceError && e.status === 403 ? new Error(`Confluence: your token may not ${what}`) : e);
  const parent = place.id ? await c.page(place.id) : await c.byTitle(place.space!, place.title!);
  if (!parent) throw new Error(`no such page in Confluence: ${place.title} in the space ${place.space}`);
  const space = parent.space?.key;
  if (!space) throw new Error(`Confluence did not say the space of the page ${parent.title}`);
  const by = opts.by || (await c.me()) || 'someone';
  const one = { ...bug, title };
  // the page as made by hand: its title with a plain "-" too (a keyboard has no "–")
  let page = (await c.byTitle(space, BUG_PAGE_TITLE, true)) ?? (await c.byTitle(space, BUG_PAGE_TITLE.replace(' – ', ' - '), true));
  if (!page) {
    try {
      page = await c.create(space, parent.id, BUG_PAGE_TITLE, bugPageBody());
    } catch (e) {
      // made by another person meanwhile (the title is taken in the space): theirs
      const again = e instanceof ConfluenceError && e.status === 400 ? await c.byTitle(space, BUG_PAGE_TITLE, true) : undefined;
      if (!again) throw forbidden(e, `make the page "${BUG_PAGE_TITLE}" under "${parent.title}" (space ${space}) – make that page there yourself (empty is fine; Kurultay then only adds its rows), or ask the space's admin for the right to add pages`);
      page = again;
    }
    if (!page.body?.storage) page = await c.page(page.id, true);
  }
  for (let i = 0; ; i++) {
    const next = withBugRow(page.body?.storage?.value ?? '', one, by);
    try {
      await c.update(page, next.body, `Kurultay: bug ${next.n} – ${title.slice(0, 80)}`);
      return { n: next.n, url: c.link(page), page: page.title };
    } catch (e) {
      if (!(e instanceof ConfluenceError && e.status === 409) || i >= 4) throw forbidden(e, `edit the page "${page.title}" – ask for the right to edit it (its page restrictions, or the space's permissions)`);
      page = await c.page(page.id, true);
    }
  }
}
