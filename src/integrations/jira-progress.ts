import { wrap } from '../ui/markdown.js';
import { color } from '../ui/terminal.js';

/**
 * What the Jira work shows while it runs. Every line has a kind; the console and the command line
 * draw it with a heading per issue, the log file keeps the plain text:
 *
 *   ── Jira ───────────────────────────────────────────
 *     1 issue to do: YNAVYS-3883 (new)
 *
 *   ── YNAVYS-3883 ────────────────────────────────────
 *   Silah Muhimmat > Atesleme Bilgileri ekranindaki …
 *     repo     https://gitlab.company.local/team/app.git
 *     branch   kurultay/YNAVYS-3883 → dev
 *     ⚠ no build/test commands – the changes are not compiled or tested
 *     0:12  step 1 · Qwen3.8-Flash-Next-FP8 · looking at the repository map
 *     0:40  step 2 · reading AteslemeBilgileriPanel.java
 *     2:10  still working · waiting for Qwen3.8-Flash-Next-FP8 for 1m 30s
 *     ✓ merge request opened: https://…
 */
export type JiraLineKind = 'pass' | 'issue' | 'info' | 'step' | 'change' | 'warn' | 'ok' | 'fail' | 'plain';

/** A line as it goes to the log file (no colours, the tab of a label becomes spaces). */
export function plainLine(text: string, kind: JiraLineKind): string {
  const t = text.replace(/\t/g, '  ');
  if (kind === 'issue') return `== ${t}`;
  if (kind === 'warn') return `! ${t}`;
  if (kind === 'fail') return `x ${t}`;
  return t;
}

const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length;

/**
 * A heading in colour, not only bold or dim: a classic Windows console shows dim text as plain
 * text, so the start of every line has its own colour (headings cyan, labels cyan, times gray,
 * step numbers magenta).
 */
function heading(title: string, width: number): string {
  const w = Math.max(30, Math.min(width, 120) - 1);
  return `\n${color.gray('── ')}${color.bold(color.cyan(title))} ${color.gray('─'.repeat(Math.max(3, w - title.length - 4)))}`;
}

/** A line for the terminal: headings, labels, symbols and colours; long text goes on in the next line. */
export function formatJiraLine(text: string, kind: JiraLineKind, width = 100): string {
  const w = Math.max(40, Math.min(width, 140) - 1);
  // wrapped under its own start: "  ⚠ text …\n    … text"
  const block = (t: string, lead: string, paint: (s: string) => string = (x) => x, rest = ' '.repeat(visible(lead))) =>
    wrap(t, w - visible(lead)).map((l, i) => (i ? rest : lead) + paint(l)).join('\n');
  switch (kind) {
    case 'pass':
      return `${heading('Jira', width)}\n${block(text, '  ')}`;
    case 'issue': {
      const [key, ...rest] = text.split('\t');
      const summary = rest.join(' ').trim();
      return `${heading(key, width)}${summary ? `\n${block(summary, '', color.bold)}` : ''}`;
    }
    case 'info': {
      const [label, ...rest] = text.split('\t');
      return rest.length ? block(rest.join(' '), `  ${color.cyan(label.padEnd(8))} `) : block(text, '  ', color.gray);
    }
    case 'step': {
      const [time, ...rest] = text.split('\t');
      if (!rest.length) return block(text, '  ');
      const body = rest.join(' ');
      const lead = `  ${color.gray(time.padStart(5))}  `;
      // "step 3 · reading X": the step number in its own colour
      const m = /^(step \d+)( · )([\s\S]*)$/.exec(body);
      if (m) return block(m[3], `${lead}${color.magenta(m[1])}${color.gray(m[2])}`, undefined, ' '.repeat(9));
      if (/^still working|^no model answers/.test(body)) return block(body, lead, color.gray, ' '.repeat(9));
      if (/^build\/tests: passed/.test(body)) return block(body, lead, color.green, ' '.repeat(9));
      return block(body, lead, undefined, ' '.repeat(9));
    }
    case 'change':
      return block(text, `  ${color.cyan('↻')} `, color.cyan, '    ');
    case 'warn':
      return block(text, `  ${color.yellow('⚠')} `, color.yellow, '    ');
    case 'ok':
      return block(text, `  ${color.green('✓')} `, undefined, '    ');
    case 'fail':
      return block(text, `  ${color.red('✗')} `, color.red, '    ');
    default:
      return text;
  }
}

/** The "Done" heading and one line per issue (console and command line). */
export function formatDone(done: Array<{ key: string; status: string; mr?: string; error?: string }>, width = 100): string {
  const lines = done.map((d) => {
    const sym = d.status === 'merge-request' ? color.green('✓') : d.status === 'failed' || d.status === 'no-repo' ? color.red('✗') : color.yellow('⚠');
    const err = d.error && d.status !== 'merge-request' ? color.gray(`  ${d.error.split('\n')[0].slice(0, 120)}`) : '';
    return `  ${sym} ${color.bold(d.key.padEnd(14))} ${d.status}${d.mr ? `  ${d.mr}` : ''}${err}`;
  });
  return [heading('Done', width), ...lines].join('\n');
}
