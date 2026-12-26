/**
 * The files of a stand-in Jira: attached to its issues, and given out as Jira Server, Data Center and Cloud do – the
 * whole file, or as told (`how`): a refusal, the sign-in page, a file cut off, a server that takes its time.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface How {
  status?: number;
  /** 200 and Jira's sign-in page: what a Jira before 8.17 gives to a token */
  signIn?: boolean;
  /** only so many bytes come, then the connection is closed */
  cut?: number;
  /** it answers when this is over */
  after?: Promise<unknown>;
}

type Fields = { attachment?: unknown[] };

/** `at`: where this Jira says that it is (never where the tests reach it – as behind a proxy) */
export function jiraFiles(at = 'https://jira.sirket.local') {
  let next = 20_001;
  const all = new Map<string, { data: Buffer; type: string; how: How[] }>();
  /** every request for a file's content */
  const reads: Array<{ id: string; url: string; auth: string }> = [];
  return {
    all,
    reads,
    /** how often a file was asked for */
    asked: (id: string): number => reads.filter((r) => r.id === id).length,
    /** attached to an issue; `how`: the answers to the first requests, one after the other (then the file itself) */
    attach(to: { fields: object }, name: string, data: Buffer | string, o: { type?: string; created?: string; size?: number; by?: string; how?: How[]; cloud?: boolean } = {}): string {
      const id = String(next++);
      const b = Buffer.from(data as string);
      const type = o.type ?? 'application/octet-stream';
      all.set(id, { data: b, type, how: o.how ?? [] });
      const created = o.created ?? new Date(Date.UTC(2026, 11, 20, 8, 0, next - 20_001)).toISOString().replace('Z', '+0000');
      ((to.fields as Fields).attachment ??= []).push({ self: `${at}/rest/api/2/attachment/${id}`, id, filename: name, author: { displayName: o.by ?? 'Ayşe K' }, created, size: o.size ?? b.length, mimeType: type, content: o.cloud ? `${at}/rest/api/2/attachment/content/${id}` : `${at}/secure/attachment/${id}/${encodeURIComponent(name)}` });
      return id;
    },
    detach(from: { fields: object }, id: string): void {
      const f = from.fields as Fields;
      f.attachment = f.attachment?.filter((a) => (a as { id: string }).id !== id);
      all.delete(id);
    },
    /** answers a request for a file's content (false: it is about something else) */
    answer(req: IncomingMessage, res: ServerResponse): boolean {
      const m = /\/secure\/attachment\/(\d+)\/|\/rest\/api\/[23]\/attachment\/content\/(\d+)/.exec(req.url ?? '');
      if (!m) return false;
      const id = m[1] ?? m[2];
      reads.push({ id, url: req.url!, auth: req.headers.authorization ?? '' });
      const f = all.get(id);
      void (async () => {
        const how = f?.how.shift();
        await how?.after;
        if (!f || how?.status) return res.writeHead(how?.status ?? 404, { 'content-type': 'application/json' }).end('{"errorMessages":["no"]}');
        if (how?.signIn) return res.writeHead(200, { 'content-type': 'text/html;charset=UTF-8' }).end('<html><title>Log in - Jira</title><form action="/login.jsp"></form></html>');
        if (how?.cut !== undefined) {
          res.writeHead(200, { 'content-type': f.type, 'content-length': f.data.length });
          return res.write(f.data.subarray(0, how.cut), () => setTimeout(() => res.destroy(), 20));
        }
        return res.writeHead(200, { 'content-type': f.type, 'content-length': f.data.length }).end(f.data);
      })();
      return true;
    },
  };
}
