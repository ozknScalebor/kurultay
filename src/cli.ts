import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askedAgent, cliRun } from './agents/cli.js';
import { claudeConfig } from './agents/claude-find.js';
import { agentGuidance, turnSkills, WORK_STEPS } from './agents/guidance.js';
import { AgentHost, agentFor, agentInstalled, agentsAsked, forgetConversation, userMcpServers } from './agents/host.js';
import { AGENT_IDS, AGENTS } from './agents/specs.js';
import { jiraAgentRun, jiraModel, seeingModel } from './agents/jira-run.js';
import { createApp, type App } from './app.js';
import { ConfigError, SAMPLE_CONFIG, ensureSettingsFile, kurultayHome, loadConfig, stateDirFor } from './config.js';
import { unseenText } from './llm/images.js';
import { SKILL_TEMPLATE, SkillRegistry } from './skills/skills.js';
import { DEFAULT_MOCK_MODELS, startMockServer } from './mock/server.js';
import { detectVerifyCommands } from './analyze/verify.js';
import { renderCapabilitiesMarkdown, writeCapabilities } from './probe/probe.js';
import { profilePath, runProbe } from './probe/profile.js';
import { wordsOf } from './attachments/store.js';
import { hasPicture } from './attachments/tell.js';
import { startDashboard } from './ui/dashboard.js';
import { attachTerminal, color, fmtSeconds } from './ui/terminal.js';
import { EventBus, type KEvent } from './util/events.js';
import { forTerminal, setUnicode } from './ui/symbols.js';
import { plural } from './util/text.js';

const VERSION = JSON.parse(readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'package.json'), 'utf8')).version as string;

interface Args {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  const booleans = new Set(['deep', 'quick', 'minimal', 'watch', 'remove', 'force', 'dry-run', 'yes', 'ui', 'verbose', 'help', 'version', 'json', 'v', 'h', 'y', 'no-index', 'no-probe', 'no-analyze', 'continue', 'c', 'validate', 'keep', 'approve-plan', 'embed', 'ascii', 'history', 'keep-tests']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s, 2);
      if (v !== undefined) flags[k] = v;
      else if (booleans.has(k) || argv[i + 1] === undefined || argv[i + 1].startsWith('-')) flags[k] = true;
      else flags[k] = argv[++i];
    } else if (a.startsWith('-') && a.length === 2) {
      flags[a.slice(1)] = true;
    } else positional.push(a);
  }
  return { cmd: positional.shift() ?? '', positional, flags };
}

const HELP = `${color.bold('kurultay')} ${VERSION} — offline coding with ready-made agents on all your local LLMs

The work is done by an agent (OpenCode by default, or another one – see THIRD-PARTY-AGENTS.md). Kurultay connects it to your models through its own local gateway (one model
at a time, the others as backups), keeps it off the internet, and does the Jira and git work (GitLab or Azure DevOps).

Usage: kurultay                 the agent's own terminal interface (same as kurultay tui)
       kurultay <command> [options]

Commands:
  tui                  The agent's own terminal interface, on Kurultay's models (--agent opencode|qwen|claude)
  run "<task>"         The agent does the task in the project folder; it asks before commands
                         --agent <name>   --yes (ask nothing)   --continue (go on with the last conversation)
  ask "<question>"     The agent reads the project and answers; nothing changes (--agent <name>)
  probe                Measure the models and save the capability profile (runs once; use this to re-measure)
                         --deep (thorough, slower), --quick (no benchmark), --minimal (4 requests per model), --model <name> (only this model)
  jira                 Do a Jira issue assigned to you (--issue ABC-1) and follow the ones handed over: clone/update the repository
                         (GitLab or Azure DevOps), a branch per issue, the agent does the work (it asks nothing), merge request,
                         MR link as a Jira comment (--watch; --issue ABC-1; --all: every issue assigned to you; --dry-run; --agent <name>)
  jira startup         Start "kurultay jira --watch" when you log in (Windows Startup folder; --remove)
  eval <suite>         Measure quality: a task suite done by the agent, scored with hidden tests
                         (--agent <name> --tasks a,b --repeat N (pass@k, pass^k) --out <dir> --keep;
                          --validate: check that tasks fail on the base project and pass with the reference solution;
                          --score <dir>: score a folder another agent worked on with the same hidden tests;
                          --history: earlier runs per version, from ~/.kurultay/eval-history.jsonl)
  swebench prepare <dataset.jsonl>  SWE-bench: one checkout per instance at its base commit + prompts/<id>.txt
                         (--dir swebench-work --sample N --seed S | --instances a,b --repos <mirrors>)
  swebench run         The agent on the prepared instances → predictions-<name>.jsonl (resumable;
                         --agent <name> --dir --timeout <min> --instances a,b --name)
  swebench collect     Patches of folders another agent worked on → predictions (--dir --name other-agent)
                         Grade with the official harness: swebench eval verified -p <predictions> --run-id <id>
  init                 Create kurultay.config.json and rule/skill templates for the project
  skills               List and validate skills; "skills new <name> --description ..." creates one
  status               Models and the agents
  mock                 Start a fake OpenAI-compatible LLM server for testing (--port 9100, --latency <ms>)

Options:
  --root <dir>         Project root (default: current directory)
  --config <file>      Configuration file
  --ascii              Plain ASCII output (for consoles that cannot show symbols)
  --pause              Wait for Enter before the window closes (or KURULTAY_PAUSE=1)
`;

function out(s: string) {
  process.stdout.write(forTerminal(s) + '\n');
}

async function withUi(app: App, flags: Args['flags']): Promise<() => void> {
  const detach = attachTerminal(app.bus, { verbose: !!flags.verbose });
  if (!flags.ui) return detach;
  const port = Number(flags.port ?? 7420);
  try {
    const { server, url } = await startDashboard(app.bus, app.router, port);
    out(`${color.bold('Pano')}: ${url}`);
    return () => {
      detach();
      server.close();
    };
  } catch (e) {
    out(color.yellow(`Could not start the dashboard: ${(e as Error).message}`));
    return detach;
  }
}

function requireModels(app: App): void {
  if (app.router.size === 0) {
    throw new ConfigError('No model is reachable. Check the endpoint address and API key, then run "kurultay probe".');
  }
  if (!app.probed) out(color.yellow('Note: no capability profile yet, default values are used. Run "kurultay probe" once for the best results.'));
}

async function cmdInit(root: string, flags: Args['flags']) {
  const cfgPath = join(root, 'kurultay.config.json');
  if (existsSync(cfgPath) && !flags.force) {
    out(`${cfgPath} already exists (--force overwrites it).`);
  } else {
    const cfg = { ...SAMPLE_CONFIG, verify: detectVerifyCommands(root) };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
    out(`${color.green('✓')} created ${cfgPath} – edit the server address, API key and model names.`);
  }
  const state = stateDirFor(root);
  for (const d of ['rules', 'skills']) mkdirSync(join(state, d), { recursive: true });
  const tpl = (p: string, content: string) => {
    if (!existsSync(p)) writeFileSync(p, content);
  };
  tpl(
    join(state, 'rules', 'general.md'),
    `---\nname: general-rules\ndescription: Project rules for every change\n---\n# General rules\n\n- Keep the existing code style; no unnecessary reformatting.\n- Add a unit test for every new public function.\n- Never swallow error codes; log them and pass them up.\n`,
  );
  tpl(
    join(state, 'rules', 'java.md'),
    `---\nname: java-rules\napplies_to: "*.java"\n---\n# Java rules\n\n- Fields should be final where possible.\n- Add a context message before wrapping checked exceptions in RuntimeException.\n`,
  );
  mkdirSync(join(state, 'skills', 'add-new-driver', 'references'), { recursive: true });
  tpl(
    join(state, 'skills', 'add-new-driver', 'SKILL.md'),
    `---\nname: add-new-driver\ndescription: Steps for adding a new hardware driver - interface header, init/deinit/read/write, platform registration and tests. Use it when the task adds a new driver.\nkeywords: [driver]\n---\n# Adding a new driver\n\n1. Create the interface header under include/ (see references/interface-rules.md).\n2. Implement init/deinit/read/write under drivers/.\n3. Add the driver to the platform registration table.\n4. Add a unit test under tests/ and check that the build passes.\n`,
  );
  tpl(join(state, 'skills', 'add-new-driver', 'references', 'interface-rules.md'), `# Interface rules\n\n- Every function returns an error code (int); 0 = success.\n- Hardware register addresses are defined in a single header.\n`);
  tpl(join(state, 'review_rules.md'), `# Review rules\n\n- No memory leaks, buffer overflows or race conditions.\n- Every error path releases its resources.\n- Public API changes are documented.\n`);
  out(`${color.green('✓')} templates ready in ${state}: rules, skills, review_rules.md (nothing is written into the project but kurultay.config.json)`);
  out(`\nNext steps:\n  kurultay probe\n  kurultay analyze\n  kurultay run "describe the task"`);
}

async function cmdProbe(app: App, flags: Args['flags']) {
  const stop = await withUi(app, flags);
  try {
    const models = typeof flags.model === 'string' ? flags.model.split(',').map((m) => m.trim()).filter(Boolean) : undefined;
    const t0 = Date.now();
    out(`${color.bold('Capability probe')} – ${models ? models.join(', ') : 'all configured models'}${flags.deep ? ' (deep)' : flags.minimal ? ' (minimal)' : flags.quick ? ' (quick)' : ''}`);
    const run = await runProbe(app.config, app.bus, { deep: !!flags.deep, quick: !!flags.quick || !!flags.minimal, minimal: !!flags.minimal, scope: 'all', models });
    if (!run) return;
    const paths = writeCapabilities(app.stateDir, run.profile);
    out('\n' + renderCapabilitiesMarkdown(run.measured));
    out(`${color.green('✓')} measured ${run.measured.models.length} model${run.measured.models.length === 1 ? '' : 's'} in ${fmtSeconds((Date.now() - t0) / 1000)}`);
    out(`${color.green('✓')} saved ${profilePath()} ${color.dim('(used by every project; measured again only with "kurultay probe")')}`);
    out(`${color.green('✓')} ${paths.md}`);
  } finally {
    stop();
  }
}

async function cmdRun(app: App, args: Args) {
  const task = args.positional.join(' ').trim();
  const resume = !!(args.flags.continue || args.flags.c || args.flags.resume);
  if (!task) throw new ConfigError('A task is required: kurultay run "..." (--continue goes on with the last conversation of this project)');
  requireModels(app);
  const ctrl = new AbortController();
  const onSig = () => {
    out(color.yellow('\nStopping the agent… (what it changed stays in the folder)'));
    ctrl.abort(new Error('cancelled by the user'));
  };
  process.once('SIGINT', onSig);
  try {
    const r = await cliRun(app, task, { agent: typeof args.flags.agent === 'string' ? args.flags.agent : undefined, permissions: args.flags.yes || args.flags.y ? 'auto' : undefined, resume, signal: ctrl.signal });
    const ok = r.stop === 'end_turn';
    out(`${color.bold('Result')}: ${ok ? color.green('done') : color.yellow(r.stop)} · ${r.agent} · go on with: kurultay run --continue "..."`);
    if (!ok) process.exitCode = 2;
  } finally {
    process.off('SIGINT', onSig);
  }
}

/** the agent's own terminal interface (OpenCode's, Qwen Code's…) on Kurultay's gateway: model fallback works there too */
async function cmdTui(app: App, args: Args) {
  requireModels(app);
  const cfg = app.config as typeof app.config & { agentCore?: Record<string, Record<string, unknown>> };
  const agent = await askedAgent(app.config, typeof args.flags.agent === 'string' ? args.flags.agent : undefined);
  const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'cli', settings: (a) => cfg.agentCore?.[a] });
  try {
    process.exitCode = await host.interactive(agent, app.root, userMcpServers(app.config.mcp?.servers as never));
  } finally {
    await host.close().catch(() => undefined);
  }
}

async function cmdAsk(app: App, args: Args) {
  const q = args.positional.join(' ').trim();
  if (!q) throw new ConfigError('A question is required: kurultay ask "..."');
  requireModels(app);
  // read only: the agent reads the project and answers, nothing changes and nothing is asked
  const r = await cliRun(app, q, { agent: typeof args.flags.agent === 'string' ? args.flags.agent : undefined, ask: true });
  if (r.stop !== 'end_turn') process.exitCode = 2;
}

async function cmdSkills(root: string, args: Args, cfgSkills?: { paths: string[]; disabled: string[]; includeUser: boolean }) {
  const sub = args.positional[0];
  if (sub === 'new') {
    const name = (args.positional[1] ?? '').trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new ConfigError('A skill name uses lowercase letters, digits and hyphens (e.g. "code-review"), at most 64 characters.');
    const dir = join(stateDirFor(root), 'skills', name);
    if (existsSync(join(dir, 'SKILL.md'))) throw new ConfigError(`${join(dir, 'SKILL.md')} already exists.`);
    mkdirSync(dir, { recursive: true });
    const desc = typeof args.flags.description === 'string' ? args.flags.description : 'What this skill does and when to use it – the models choose skills by this sentence.';
    writeFileSync(join(dir, 'SKILL.md'), SKILL_TEMPLATE(name, desc));
    out(`${color.green('✓')} ${join(dir, 'SKILL.md')}`);
    return;
  }
  const reg = SkillRegistry.discover(root, { extraPaths: cfgSkills?.paths, disabled: cfgSkills?.disabled, includeUser: cfgSkills?.includeUser ?? true });
  if (!reg.size) out("No skills found. Create one with: kurultay skills new <name>  (searched: the project's skills in Kurultay's folder, .agents/skills, .claude/skills, .codex/skills, .qwen/skills, .goose/skills, .opencode/skills, .github/skills, skills/, ~/.agents/skills, ~/.claude/skills)");
  for (const s of reg.skills) {
    const flags = [s.hidden ? 'explicit selection only' : '', s.always ? 'always' : '', s.paths.length ? `paths: ${s.paths.join(' ')}` : '', s.keywords.length ? `keywords: ${s.keywords.join(', ')}` : '', s.files.length ? `${s.files.length} support files` : '']
      .filter(Boolean)
      .join(' · ');
    out(`${color.bold(s.name)}  ${color.dim(`[${s.source}${s.format === 'file' ? ', single file' : ''}]`)}
  ${s.description}${flags ? `
  ${color.dim(flags)}` : ''}`);
  }
  if (reg.diagnostics.length) {
    out(`
${color.yellow('Warnings:')}`);
    for (const d of reg.diagnostics) out(`  ${d.level === 'error' ? color.red('✖') : color.yellow('⚠')} ${d.path}: ${d.message}`);
    if (reg.diagnostics.some((d) => d.level === 'error')) process.exitCode = 1;
  }
}

async function cmdEval(args: Args) {
  const { runEval, validateSuite, scoreFolder, readHistory, renderHistory } = await import('./eval/eval.js');
  const historyFile = join(kurultayHome(), 'eval-history.jsonl');
  if (args.flags.history) {
    out(renderHistory(readHistory(historyFile)));
    return;
  }
  const dir = args.positional[0];
  if (!dir) throw new ConfigError('A suite folder is required: kurultay eval <dir>');
  const list = (v: unknown) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  const common = {
    suiteDir: resolve(dir),
    tasks: list(args.flags.tasks),
    outDir: typeof args.flags.out === 'string' ? resolve(args.flags.out) : undefined,
    config: typeof args.flags.config === 'string' ? args.flags.config : undefined,
    keepWork: !!args.flags.keep,
    onProgress: (l: string) => out(l),
    agent: typeof args.flags.agent === 'string' ? args.flags.agent : undefined,
  };
  try {
    if (typeof args.flags.score === 'string') {
      // score a folder another agent worked on (Qwen Code, Aider, a person) with the hidden tests
      const r = await scoreFolder({ ...common, dir: resolve(args.flags.score) });
      for (const x of r.filter((y) => !y.passed)) out(color.dim(`--- ${x.task}\n${x.output.split('\n').slice(-12).join('\n')}`));
      out(`${color.bold('Score')}: ${r.filter((x) => x.passed).length}/${r.length} tasks pass – ${r.map((x) => `${x.task} ${x.passed ? '✓' : '✗'}`).join(', ')}`);
      if (r.some((x) => !x.passed)) process.exitCode = 1;
      return;
    }
    if (args.flags.validate) {
      const r = await validateSuite(common);
      const bad = r.filter((x) => !x.baselineFails || x.solutionPasses === false);
      for (const b of bad) out(color.red(`✗ ${b.task}\n${b.output.split('\n').slice(-12).join('\n')}`));
      out(bad.length ? color.red(`${bad.length}/${plural(r.length, 'task')} invalid`) : color.green(`✓ ${plural(r.length, 'task')} valid`));
      if (bad.length) process.exitCode = 1;
      return;
    }
    const { summary, reportPath, jsonPath } = await runEval({ ...common, repeat: args.flags.repeat !== undefined ? Number(args.flags.repeat) : undefined, version: VERSION, historyFile });
    out('');
    for (const [m, b] of Object.entries(summary.byMode)) out(`${color.bold(m.padEnd(8))} ${b.passed}/${b.attempts} passed (${Math.round(b.passRate * 100)}%)${b.trials > 1 ? ` · pass@${b.trials} ${Math.round(b.passAtK * 100)}% · pass^${b.trials} ${Math.round(b.passHatK * 100)}%` : ''} · avg ${b.avgSeconds.toFixed(1)} s · ${Math.round(b.avgTokens)} tokens · ${b.avgRequests.toFixed(1)} requests`);
    out(`${color.bold('Report')}: ${reportPath}\n${color.bold('JSON')}:   ${jsonPath}`);
  } catch (e) {
    if (e instanceof Error && !(e instanceof ConfigError)) throw new ConfigError(e.message);
    throw e;
  }
}

/** SWE-bench: prepare checkouts, run Kurultay on them, or collect another agent's patches. */
async function cmdJira(args: Args) {
  const jw = await import('./integrations/jira-worker.js');
  const config = typeof args.flags.config === 'string' ? args.flags.config : undefined;
  if (args.positional[0] === 'startup') {
    const r = jw.installStartup({ remove: !!args.flags.remove, config });
    out(r.removed ? `${color.green('✓')} removed ${r.file}` : `${color.green('✓')} ${r.file}\n  "kurultay jira --watch" starts when you log in (log: ${join(kurultayHome(), 'jira.log')})`);
    return;
  }
  // (said before an issue is taken: it would only fail)
  const named = typeof args.flags.agent === 'string' ? await askedAgent(undefined, args.flags.agent) : undefined;
  const ctrl = new AbortController();
  process.once('SIGINT', () => ctrl.abort(new Error('stopped')));
  const { formatJiraLine, formatDone: formatJiraDone } = await import('./integrations/jira-progress.js');
  // the work of an issue is the bundled agent's (agents.jira of the settings, or --agent), as in the desktop app
  const worker = new jw.JiraWorker({
    config,
    run: async (root, task, rctx) => {
      const app = await createApp({ root, config, bus: new EventBus(), requireModels: true });
      const cfg = app.config as typeof app.config & { agents?: Record<string, unknown>; agentCore?: Record<string, Record<string, unknown>> };
      const agent = named ?? await askedAgent(cfg, undefined, 'jira', (s) => out(color.yellow(`  ${s}`)));
      // the model chosen for the issue in the desktop app, else the one of the settings
      const chosen = jw.modelFor(jw.readModel(rctx.key), typeof cfg.agents?.jiraModel === 'string' ? cfg.agents.jiraModel : undefined);
      const model = jiraModel(app.router, chosen, undefined, hasPicture(task));
      // no model answers at all: the issue waits and is taken up again later (jira.maxWaitMinutes)
      if (!app.router.size) throw new jw.ModelsDownError('no model could be reached');
      if (!model) throw new Error('no model can work with an agent (a model needs native tool calls and a window of 16K tokens)');
      const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'cli', settings: (a) => cfg.agentCore?.[a] });
      const skills = { extraPaths: cfg.skills.paths, disabled: cfg.skills.disabled, includeUser: cfg.skills.includeUser !== false };
      const unseen = new Set<string>();
      app.bus.on('llm.pictures', (e: KEvent) => {
        const what = unseenText(e, unseen);
        if (what) out(color.yellow(`  ${what}`));
      });
      // the conversation, once files of the issue went into it: it is never taken up again, the agent keeps no copy of them
      let talk = '';
      try {
        return await jiraAgentRun({
          host, agent, root, task, label: 'jira', model, signal: rctx.signal, mcpServers: userMcpServers(cfg.mcp?.servers as never),
          // a Jira issue goes through every step: the skills tagged for one are given in full, and the ones the issue asks for
          guidance: agentGuidance(root, app.stateDir, { ...skills, commands: cfg.verify, steps: WORK_STEPS }),
          skillsFor: (text) => turnSkills(wordsOf(text), root, app.stateDir, skills),
          onSkills: (_names, log) => out(color.dim(`  · ${log}`)),
          onStart: (title, version) => out(color.dim(`  ${title} ${version} works on it, on ${model.model}`)),
          onEvent: (e) => { if (e.type === 'tool' && e.step.status === 'pending') out(color.dim(`  · ${e.step.title.slice(0, 160)}`)); else if (e.type === 'note' && e.warn) out(color.yellow(`  ${e.text.trim()}`)); },
          // a change of the issue while it works: the agent gets it at once
          inbox: rctx.inbox,
          onFiles: (id) => { talk = id; },
          modelFor: (text) => (hasPicture(text) ? seeingModel(app.router, model, chosen) : undefined),
          onNote: (texts) => out(color.dim(`  · handed to the agent now: ${texts.map((t) => t.split('\n')[0]).join(' · ').slice(0, 160)}`)),
        });
      } finally {
        await host.close().catch(() => undefined);
        if (talk) await forgetConversation(agent, root, talk).catch(() => undefined);
      }
    },
    filesGo: true,
    dryRun: !!args.flags['dry-run'],
    issue: typeof args.flags.issue === 'string' ? args.flags.issue : undefined,
    // --all: every issue assigned to you is handed over (else only --issue, and the ones handed over before)
    ...(args.flags.all ? { handedOver: () => true } : {}),
    intervalMinutes: args.flags.interval !== undefined ? Number(args.flags.interval) : undefined,
    onProgress: (l, kind) => out(formatJiraLine(l, kind, process.stdout.columns || 100)),
    signal: ctrl.signal,
  });
  if (args.flags.watch) return worker.watch();
  const r = await worker.pass();
  if (!r.done.length) out(`  ${plural(r.seen, 'issue')} assigned to you; nothing handed over to do – hand one over with --issue <key>, or every one with --all`);
  else out(formatJiraDone(r.done, process.stdout.columns || 100));
}

async function cmdSwebench(args: Args) {
  const sub = args.positional[0];
  const list = (v: unknown) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  const sw = await import('./eval/swebench.js');
  const dir = resolve(typeof args.flags.dir === 'string' ? args.flags.dir : 'swebench-work');
  const progress = (l: string) => out(l);
  try {
    if (sub === 'prepare') {
      const dataset = args.positional[1];
      if (!dataset) throw new ConfigError('kurultay swebench prepare <dataset.jsonl> [--dir d] [--sample N --seed S | --instances a,b] [--repos dir]');
      const r = sw.prepare({ dataset: resolve(dataset), dir, instances: list(args.flags.instances), sample: args.flags.sample !== undefined ? Number(args.flags.sample) : undefined, seed: args.flags.seed !== undefined ? Number(args.flags.seed) : undefined, repos: typeof args.flags.repos === 'string' ? resolve(args.flags.repos) : undefined, gitBase: typeof args.flags['git-base'] === 'string' ? args.flags['git-base'] : undefined, onProgress: progress });
      out(`${color.green('✓')} ${plural(r.length, 'instance')} prepared in ${dir} (prompts/<id>.txt for other agents)`);
      return;
    }
    if (sub === 'run') {
      const name = typeof args.flags.name === 'string' ? args.flags.name : `kurultay-${VERSION}`;
      const r = await sw.runAll({ dir, name, config: typeof args.flags.config === 'string' ? args.flags.config : undefined, instances: list(args.flags.instances), timeoutMin: args.flags.timeout !== undefined ? Number(args.flags.timeout) : undefined, keepTests: !!args.flags['keep-tests'], onProgress: progress, agent: typeof args.flags.agent === 'string' ? args.flags.agent : undefined });
      out(`${color.bold('Predictions')}: ${r.out} (${r.done} new, ${r.skipped} already done)\nGrade: swebench eval verified -p ${r.out} --run-id ${name} -j 6`);
      return;
    }
    if (sub === 'collect') {
      const name = typeof args.flags.name === 'string' ? args.flags.name : 'other-agent';
      const r = sw.collect({ dir, name, out: typeof args.flags.out === 'string' ? args.flags.out : undefined, instances: list(args.flags.instances), keepTests: !!args.flags['keep-tests'], onProgress: progress });
      out(`${color.bold('Predictions')}: ${r.out} (${plural(r.predictions.length, 'instance')}, ${r.predictions.filter((p) => p.model_patch).length} with a patch)`);
      return;
    }
    throw new ConfigError('kurultay swebench prepare|run|collect – see kurultay --help');
  } catch (e) {
    if (e instanceof Error && !(e instanceof ConfigError)) throw new ConfigError(e.message);
    throw e;
  }
}

async function cmdStatus(app: App) {
  out(`${color.bold('Project')}: ${app.root}`);
  out(`${color.bold('Config')}:  ${app.configPath}`);
  out(`${color.bold('Models')} (${app.router.size}, ${app.probed ? 'capability profile' : 'discovered, not probed'}):`);
  for (const h of app.router.list()) {
    const c = h.caps;
    const best = Object.entries(c.roleScores).sort((a, b) => b[1] - a[1])[0];
    out(`  ${c.key.padEnd(40)} context ${String(c.contextWindow).padStart(7)} · ${c.nativeTools ? 'native tools' : 'prompt tools'} · ${c.tokensPerSec} tok/s · best role ${best[0]} (${best[1]})`);
  }
  // the agents: their versions, whether they are there, what the settings choose
  const cfg = app.config as typeof app.config & { agents?: Record<string, unknown> };
  out(`${color.bold('Agents')}:`);
  await agentsAsked();
  for (const id of AGENT_IDS) {
    const uses = (['session', 'jira', 'review'] as const).filter((k) => agentFor(typeof cfg.agents?.[k] === 'string' ? (cfg.agents[k] as string) : undefined) === id);
    out(`  ${AGENTS[id].title.padEnd(10)} ${AGENTS[id].version.padEnd(9)} ${agentInstalled(id) ? (AGENTS[id].program ? 'on this computer' : 'in the package') : color.yellow(AGENTS[id].missing?.() ?? 'not installed (node scripts/fetch-agents.mjs)')}${uses.length ? ` · ${uses.join(', ')}` : ''}`);
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  if (args.flags.ascii) setUnicode(false);
  if (args.flags.version || args.flags.v) return out(VERSION);
  // with no command in a terminal: the agent's own terminal interface, on Kurultay's gateway
  if (args.cmd === '' && !args.flags.help && !args.flags.h && process.stdin.isTTY && process.stdout.isTTY) args.cmd = 'tui';
  if (args.cmd === '' || args.cmd === 'help' || args.flags.help || args.flags.h) return out(HELP);
  // the settings with their defaults, written once so they can be found and changed
  ensureSettingsFile();
  if (typeof args.flags.config === 'string') claudeConfig(args.flags.config);
  const GONE: Record<string, string> = {
    console: 'kurultay tui opens the agent\'s own terminal interface',
    chat: 'kurultay tui opens the agent\'s own terminal interface',
    analyze: 'the agent reads the project itself',
    index: 'the agent reads the project itself',
    map: 'the agent reads the project itself',
    search: 'the agent searches the project itself',
    rewind: 'the agent works in the project folder; git puts its changes back',
    trajectories: 'the conversations are the agent\'s own',
    stats: 'the desktop app shows what each model works on',
  };
  if (GONE[args.cmd]) {
    out(`"kurultay ${args.cmd}" is gone in this version: ${GONE[args.cmd]}.`);
    process.exitCode = 1;
    return;
  }
  const KNOWN = ['init', 'mock', 'probe', 'run', 'ask', 'tui', 'status', 'skills', 'eval', 'swebench', 'jira'];
  if (!KNOWN.includes(args.cmd)) {
    out(`Unknown command: ${args.cmd}\n`);
    out(HELP);
    process.exitCode = 1;
    return;
  }
  const root = resolve(typeof args.flags.root === 'string' ? args.flags.root : process.cwd());
  const configPath = typeof args.flags.config === 'string' ? args.flags.config : undefined;
  try {
    switch (args.cmd) {
      case 'init':
        return await cmdInit(root, args.flags);
      case 'skills': {
        let cfgSkills;
        try {
          cfgSkills = loadConfig(root, configPath).config.skills;
        } catch {
          cfgSkills = undefined; // skills work without a config file
        }
        return await cmdSkills(root, args, cfgSkills);
      }
      case 'eval':
        return await cmdEval(args);
      case 'swebench':
        return await cmdSwebench(args);
      case 'jira':
        return await cmdJira(args);
      case 'mock': {
        const port = Number(args.flags.port ?? 9100);
        // --latency <ms>: answer slowly, to watch the live progress display
        const latency = Number(args.flags.latency ?? 0);
        const models = latency > 0 ? DEFAULT_MOCK_MODELS.map((m) => ({ ...m, latencyMs: latency })) : DEFAULT_MOCK_MODELS;
        const { url } = await startMockServer(models, port);
        out(`Mock LLM server running: ${url}\nModels: ${models.map((m) => m.id).join(', ')}\nPress Ctrl+C to stop.`);
        return await new Promise(() => undefined);
      }
    }
    const bus = new EventBus();
    const app = await createApp({ root, config: configPath, bus, requireModels: true });
    switch (args.cmd) {
      case 'probe':
        return await cmdProbe(app, args.flags);
      case 'run':
        return await cmdRun(app, args);
      case 'ask':
        return await cmdAsk(app, args);
      case 'tui':
        return await cmdTui(app, args);
      case 'status':
        return await cmdStatus(app);
      default:
        out(`Unknown command: ${args.cmd}\n`);
        out(HELP);
        process.exitCode = 1;
    }
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(color.red(`Error: ${e.message}`) + '\n');
      process.exitCode = 1;
      return;
    }
    throw e;
  }
}
