import type { EventBus, KEvent } from '../util/events.js';
import { forTerminal } from './symbols.js';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const color = { dim: c(2), bold: c(1), red: c(31), green: c(32), yellow: c(33), blue: c(34), magenta: c(35), cyan: c(36), gray: c(90) };

function time(ts: number): string {
  return color.gray(new Date(ts).toTimeString().slice(0, 8)) + ' ';
}

/**
 * The live lines of a command (the capability probe): warnings and errors, a model measured or
 * not reachable, a request that is retried. Each request, its answer and timestamps only with --verbose.
 */
export function attachTerminal(bus: EventBus, opts: { verbose?: boolean; write?: (line: string) => void } = {}): () => void {
  const write = opts.write ?? ((line: string) => process.stderr.write(forTerminal(line) + '\n'));
  const handler = (e: KEvent) => {
    const line = format(e, !!opts.verbose);
    if (line === undefined) return;
    write(opts.verbose ? time(e.ts) + line.replace(/^\n+/, '') : line);
  };
  bus.on('event', handler);
  return () => bus.off('event', handler);
}

function format(e: KEvent, verbose: boolean): string | undefined {
  const d = e.data ?? {};
  const src = e.source ? color.dim(`${e.source}: `) : '';
  switch (e.type) {
    // ---- messages from components
    case 'log.debug':
      return verbose ? `  ${src}${color.dim(e.message ?? '')}` : undefined;
    case 'log.info': {
      const m = e.message ?? '';
      return `  ${src}${m}`;
    }
    case 'log.warn':
      return `  ${color.yellow(`⚠ ${e.source ? `${e.source}: ` : ''}${e.message ?? ''}`)}`;
    case 'log.error':
      return `  ${color.red(`✖ ${e.source ? `${e.source}: ` : ''}${e.message ?? ''}`)}`;

    // ---- LLM traffic (details only when verbose)
    case 'llm.request':
      return verbose ? `  ${src}${color.dim(`→ ${d.purpose ?? ''}${Number(d.attempt) > 1 ? ` (attempt ${d.attempt})` : ''}`)}` : undefined;
    case 'llm.response':
      return verbose ? `  ${src}${color.dim(`← ${d.purpose ?? ''} ${d.ms} ms, ${d.in} in / ${d.out} out tokens`)}` : undefined;
    case 'llm.error':
      if (verbose) return `  ${src}${color.yellow(`LLM error [${d.kind}] ${e.message?.slice(0, 200) ?? ''}`)}`;
      // a request that is retried is not a failure yet – keep it quiet
      if (d.retry) return `  ${color.dim(`↻ ${e.source ?? 'model'}: ${d.kind === 'timeout' ? 'no answer (timeout)' : /ECONNRESET|socket|closed/i.test(e.message ?? '') ? 'connection dropped' : `request failed (${String(d.kind)})`}, retrying`)}`;
      return `  ${color.yellow(`⚠ ${e.source ?? 'model'}: ${d.kind === 'timeout' ? 'no answer (timeout)' : `request failed (${String(d.kind)})`}`)}`;
    case 'model.quarantine':
      return `  ${color.yellow(`⚠ ${e.source}: paused for ${Math.round(Number(d.ms) / 1000)} s after a timeout`)}`;

    // ---- capability probe
    case 'probe.step':
      return verbose ? `  ${src}${color.dim(`[${d.index}/${d.total}] ${d.step}`)}` : undefined;
    case 'probe.model':
      return d.reachable ? `  ${color.green('✓')} ${e.source} ${color.dim(`(${fmtSeconds(Number(d.seconds ?? 0))})`)}` : `  ${color.red('✗')} ${e.source} ${color.dim('unreachable')}`;

    default:
      return undefined;
  }
}

export function fmtSeconds(sec: number): string {
  if (sec >= 60) return `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s`;
  return `${sec.toFixed(sec < 10 ? 1 : 0)} s`;
}
