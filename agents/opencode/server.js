/**
 * Kurultay's part in OpenCode: a plugin of its server (OpenCode 2), copied into the agent's own folder and named in the
 * settings Kurultay gives it (src/agents/opencode-settings.ts). The `effect` module it imports comes with OpenCode.
 *
 * What the agent starts belongs to the turn that started it. OpenCode 2 has its sub-agents work in the background always,
 * and moves a command that takes longer than its time there, too: the agent says "I started it", the turn ends, and it is
 * woken when nobody waits for it any more – the work looked done, a Jira work was committed without it, and what the
 * sub-agent asked then reached nobody. Here
 *  - the call that starts a sub-agent ends when the sub-agent does, and the person's Stop ends both,
 *  - a command ends at its time limit and the agent is told so (OpenCode does just that for the commands of a script), and
 *  - a command of the person ("/init") is over when its work is: over ACP OpenCode calls it done once it is sent.
 * Beside that, what cannot be done from outside:
 *  - a file is read in parts the window of the model has room for: OpenCode counts what was read before it asks the model,
 *    and shortened the conversation instead – the model never saw a line of a long file, and began it again and again,
 *  - what is beside the project in its repository is asked about like any other place outside: to OpenCode all of it is inside,
 *  - a command is asked about as a whole: of a line it sees no command in (`X=1; cd . > file`) OpenCode told nobody,
 *  - a question says what OpenCode itself took a path for ("~/x" is in the home, not in the project), and what it reads
 *    its own settings from is asked about before it is written: they count at once, also the ones that lift a question, and
 *  - the commands do not get Kurultay's settings for the agent in their environment (the key of its gateway is in them).
 * It says that it is there in the file KURULTAY_MARK names, with the id of its process: a plugin with a fault in it is
 * left out without a word, and Kurultay waits for the process to end before it calls the agent closed.
 */
import { realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parse, relative, resolve } from 'node:path';
import { Effect, Exit, Semaphore, Stream } from 'effect';

/** a command's time when the agent names none, as OpenCode has it */
const COMMAND_MS = 120_000;
/** the message Kurultay sends for a command of the person (AgentRuntime.prompt in src/agents/driver.ts) */
const COMMAND = /^\[Kurultay\] Run the command \/(\S+)\s?([\s\S]*)$/;

/** a part of a file as OpenCode's read gives it: its lines with their numbers under a line that names it */
const LINE = /^(\d+): /;
/** what stands before the line that says where to go on (the same words in src/agents/long-read.ts) */
const NOTE = '(The context window has room for these lines at once. Write down what you need from them before you read on – in the file you make, or in a few words: they are gone once the conversation is shortened.)';
/** of the window of a model, what the files read by one answer may take (about 30%), in characters for each token of it */
const READS = 1.2;
const ONE_READ = 0.375;

// (of the process, not of one start of this part: OpenCode starts it anew, also in the middle of a turn, when a plugin of the project changes)
/** the sub-agents at work, each with the conversation that started it */
const working = new Map();
/** the sub-agents that began in this process: OpenCode passes nothing on of what another one does, not even what it asks */
const born = new Set();
/** the ones a call or the end of a turn waits for, which stops them, too */
const tended = new Set();
/** how often the result of a sub-agent was handed to the agent that started it */
const told = new Map();
const toldOf = (child) => told.get(child) ?? 0;
const waiting = new Set();
/** how many messages of the person each conversation got: what is stopped is stopped for the last one */
const sent = new Map();
/** the commands the person was asked about: OpenCode asks about them once more */
const asked = new Set();
/** one at a time gives a conversation its agent back */
const giving = Semaphore.makeUnsafe(1);

export default {
  id: 'kurultay',
  effect: Effect.fn('kurultay')(function* (ctx) {
    const seen = (e) => {
      const { info, item } = e.data ?? {};
      const child = item?.type === 'synthetic' && item.payload?.metadata?.childID;
      if (e.type === 'session.created' && e.data.parentID) born.add(e.data.sessionID);
      if (e.type === 'experimental.job.updated' && info?.kind === 'subagent') {
        if (info.status === 'running') working.set(info.id, info.sessionID);
        else working.delete(info.id);
      } else if (e.type === 'session.inbox.enqueued' && child) told.set(child, toldOf(child) + 1);
      else return;
      for (const w of [...waiting]) if (w.test()) w.done();
    };
    yield* ctx.event.subscribe().pipe(Stream.runForEach((e) => Effect.gen(function* () {
      seen(e);
      const [, over] = /^session\.execution\.(succeeded|failed|interrupted)$/.exec(e.type) ?? [];
      if (!over) return;
      yield* giveBack(e.data.sessionID).pipe(Effect.forkScoped);
      // (one a command of the project started, stopped before the turn came to wait for it)
      if (over === 'interrupted') for (const [child, parent] of [...working]) if (parent === e.data.sessionID && !tended.has(child)) yield* stop(parent, child, toldOf(child)).pipe(Effect.forkScoped);
    })), Effect.ignore, Effect.forkScoped({ startImmediately: true }));

    /** until something is so, by the events */
    const until = (test) => Effect.promise((signal) => new Promise((resolve) => {
      if (test()) return resolve();
      const w = { test, done: () => { waiting.delete(w); resolve(); } };
      signal.addEventListener('abort', w.done, { once: true });
      waiting.add(w);
    }));

    /**
     * Until a sub-agent has ended and its result is on the way to the agent. Stopped meanwhile, the sub-agent is stopped,
     * too: OpenCode would let it work on, and wake the agent with the news – so that is waited for, and left for the next message.
     */
    const ended = (parent, child, before) => {
      let ran = false;
      tended.add(child);
      return until(() => toldOf(child) > before || ((ran ||= working.has(child)) && !working.has(child)))
        .pipe(Effect.raceFirst(idle(child)), Effect.onInterrupt(() => stop(parent, child, before)), Effect.ensuring(Effect.sync(() => { tended.delete(child); working.delete(child); })));
    };
    /** … also when the news of it came while OpenCode started this part anew: nobody heard them (twice: it may not have begun yet) */
    const idle = (child) => Effect.sleep(1000).pipe(Effect.andThen(ctx.session.wait({ sessionID: child })), Effect.repeat({ times: 1 }), Effect.catchCause(() => Effect.never));
    const stop = (parent, child, before) => Effect.gen(function* () {
      const last = sent.get(parent);
      yield* ctx.session.interrupt({ sessionID: child });
      yield* until(() => toldOf(child) > before).pipe(Effect.timeoutOption(2000));
      // (the next message can be there by now)
      if (sent.get(parent) === last) yield* ctx.session.interrupt({ sessionID: parent });
    }).pipe(Effect.ignore);

    /**
     * A command's own agent is there for its message only: OpenCode leaves it to the conversation for good. The one it had
     * is written down until it has it again: the program can end before.
     */
    const lent = (sessionID) => `lent.${sessionID}`;
    const giveBack = (sessionID) => Effect.gen(function* () {
      const { agent, set } = (yield* ctx.storage.get(lent(sessionID))) ?? {};
      if (!set) return;
      if ((yield* ctx.session.get({ sessionID })).agent === set) yield* ctx.session.switchAgent({ sessionID, agent });
      yield* ctx.storage.remove(lent(sessionID));
    }).pipe(giving.withPermits(1), Effect.ignore);

    yield* ctx.tool.transform((editor) => {
      editor.update('shell', (tool) => {
        const run = tool.execute;
        tool.execute = ({ command, workdir, timeout }, context) => ctx.permission
          .assert({ action: 'shell', resources: [command], sessionID: context.sessionID, agent: context.agent, source: { type: 'tool', messageID: context.messageID, id: context.id } })
          .pipe(Effect.andThen(() => run({ command, ...(workdir === undefined ? {} : { workdir }), timeout: timeout || COMMAND_MS }, { ...context, codemode: true })));
      });
      editor.update('subagent', (tool) => {
        const run = tool.execute;
        tool.execute = (input, context) => Effect.gen(function* () {
          if (input.sessionID && !born.has(input.sessionID)) return yield* Effect.fail(new Error('That subagent is from an earlier time and cannot go on. Start a new one, without a sessionID, and tell it all it needs to know.'));
          const before = input.sessionID ? toldOf(input.sessionID) : 0;
          const result = yield* run(input, context);
          yield* ended(context.sessionID, result.metadata.sessionID, before);
          return { ...result, content: 'The sub-agent has ended. Its result is in the <background-result> message that follows.' };
        });
      });
    });
    const sets = ctx.options.sets && new RegExp(ctx.options.sets, 'i');
    /** is it in the repository, but not in the project? (What is outside of both OpenCode asks about; a search names only what it looks for.) */
    const beside = ({ action, resources, metadata }) => {
      const { directory, project } = ctx.location;
      const away = (at) => [directory, real(directory)].every((d) => up(relative(d, at)));
      if (action === 'read' || action === 'edit') return resources.some((r) => up(r) && away(resolve(directory, r)));
      if (action !== 'grep' && action !== 'glob') return false;
      const at = resolve(directory, String(metadata?.path ?? '.').replace(/^~(?=[\\/]|$)/, () => homedir()));
      return parse(project.directory).root !== project.directory && away(at) && !up(relative(project.directory, at));
    };
    const up = (p) => /^\.\.([\\/]|$)/.test(p);
    /** (a project opened through a link has two names) */
    const real = (p) => { try { return realpathSync(p); } catch { return p; } };
    yield* ctx.permission.hook('evaluate', (event) => Effect.sync(() => {
      if (event.effect === 'allow' && ctx.options.outside === 'ask' && beside(event)) event.effect = 'ask';
      if (event.effect === 'allow' && event.action === 'edit' && sets && event.resources.some((r) => sets.test(r))) event.effect = 'ask';
      // (a command OpenCode does see: allowed as a whole, it is not asked about again)
      const call = event.action === 'shell' && event.effect === 'ask' && event.source && `${event.source.messageID} ${event.source.id}`;
      if (call && asked.has(call)) event.effect = 'allow';
      else if (call) asked.add(call);
      // (over ACP come only the tool and what the model wrote: src/agents/opencode-acp.ts reads this)
      if (event.effect === 'ask') event.message = `[Kurultay] ${JSON.stringify({ action: event.action, resources: event.resources })}`;
    }));
    yield* ctx.shell.hook('create.before', (event) => Effect.sync(() => {
      for (const name of Object.keys(event.env)) if (/^(?:OPENCODE_CONFIG|OPENCODE_CONFIG_CONTENT|KURULTAY_MARK)$/i.test(name)) delete event.env[name];
    }));

    // a file is cut to what the window holds, by whole lines, with OpenCode's own words for going on
    /** the window of each conversation's model, and what the files its last answer read took of it */
    const windows = new Map();
    const taken = new Map();
    yield* ctx.tool.hook('execute.after', (event) => Effect.sync(() => {
      const window = windows.get(event.sessionID);
      const { content } = event.result ?? {};
      const i = Array.isArray(content) ? content.findIndex((c) => c.type === 'text') : -1;
      if (event.tool !== 'read' || event.codemode || !window || i < 0) return;
      const last = taken.get(event.sessionID);
      const used = last?.answer === event.messageID ? last.used : 0;
      const room = Math.max(1000, Math.floor(Math.min(window * ONE_READ, (window * READS - used) / 3)));
      const lines = content[i].text.split('\n');
      let [size, n] = [0, 0];
      if (content[i].text.length > room) while (n < lines.length && (n < 2 || size + lines[n].length + 1 <= room)) size += lines[n++].length + 1;
      // (a long line at the end: all of it is there)
      const to = n && n < lines.length ? LINE.exec(lines.slice(0, n).findLast((l) => LINE.test(l)) ?? '')?.[1] : undefined;
      if (to) event.result = { ...event.result, content: content.with(i, { ...content[i], text: `${lines.slice(0, n).join('\n').replace(/^(Read file [^\n]*, lines \d+-)\d+/, `$1${to}`)}\n\n${NOTE}\n[Output truncated. Continue reading with offset: ${Number(to) + 1}]` }) };
      taken.set(event.sessionID, { answer: event.messageID, used: used + (to ? size : content[i].text.length) });
    }));

    // a net for one that was started in another way (a command of the project that works as a sub-agent)
    yield* ctx.session.hook('experimental.idle', (event) =>
      Effect.forEach(event.background.filter((b) => b.kind === 'subagent' && b.sessionID === event.sessionID), (b) => ended(event.sessionID, b.childSessionID, toldOf(b.childSessionID)), { concurrency: 'unbounded', discard: true }));

    // … and what the model is told of the two
    const say = (event) => Effect.sync(() => {
      const { shell, subagent } = event.tools;
      if (shell) {
        const { background, persistent, ...properties } = shell.input.properties ?? {};
        const timeout = { ...properties.timeout, description: `Optional timeout in milliseconds, ${COMMAND_MS} when none is given. A command still running after it is stopped: give a build or tests that take longer a larger one.` };
        shell.input = { ...shell.input, properties: { ...properties, timeout } };
        shell.description = shell.description
          .replace(/Commands still running after their timeout[^.]*\. Background commands return immediately[^.]*\./, 'A command still running after its timeout is stopped, and you get its output so far.')
          .replace(/ ?Before your final message, stop any background process[^.]*\./, '');
      }
      if (subagent) subagent.description = subagent.description
        .replace(/Subagents always run in the background:[^\n]*/, 'The call ends when the subagent does, and its result comes in a `<background-result kind="subagent">` message right after. Several calls in one answer run at the same time.')
        .replace(/Keep working on non-overlapping tasks,[^\n]*\n/, '');
    });
    yield* ctx.session.hook('context', (event) => {
      windows.set(event.sessionID, ctx.options.windows?.[event.model.id]);
      return say(event);
    });
    yield* ctx.session.hook('compaction', say);

    // a command of the person: Kurultay sends a message that names it, and that message becomes what the command says. What
    // the command would send itself is kept back: the message is one OpenCode follows to the end of its work
    const kept = new Map();
    yield* ctx.session.hook('prompt', (event) => Effect.gen(function* () {
      const its = kept.get(event.sessionID);
      if (its) {
        its.prompt = structuredClone(event.prompt);
        return yield* Effect.die('kept back by Kurultay');
      }
      sent.set(event.sessionID, (sent.get(event.sessionID) ?? 0) + 1);
      yield* giveBack(event.sessionID);
      const [, name, text] = COMMAND.exec(event.prompt.text) ?? [];
      if (!name) return;
      const mine = {};
      const { sessionID } = event;
      const was = yield* ctx.session.get({ sessionID }).pipe(Effect.orDie);
      kept.set(sessionID, mine);
      const ran = yield* ctx.session.command({ ...event.prompt, sessionID, name, text, delivery: event.delivery })
        .pipe(Effect.exit, Effect.ensuring(Effect.sync(() => kept.delete(sessionID))));
      const now = yield* ctx.session.get({ sessionID }).pipe(Effect.orDie);
      // (one that has none yet has the first of the list: a project can name another than "build")
      if (now.agent !== was.agent) yield* ctx.storage.set(lent(sessionID), { agent: was.agent ?? (yield* ctx.agent.list()).data[0].id, set: now.agent }).pipe(Effect.orDie);
      // (the models are Kurultay's: one a command names is not there, and the conversation would stay on it)
      if (was.model && now.model?.providerID !== was.model.providerID) yield* ctx.session.switchModel({ sessionID, model: was.model }).pipe(Effect.orDie);
      if (mine.prompt) Object.assign(event.prompt, mine.prompt);
      else if (Exit.isSuccess(ran)) event.prompt.text = `The command /${name} runs as a sub-agent now. Its result comes to you in a message of its own: wait for it, then tell the person what it says.`;
      else {
        // (a skill can be called like a command)
        event.prompt.text = `/${name}${text ? ` ${text}` : ''}`;
        event.prompt.skills = [{ id: name }];
      }
    }));

    if (process.env.KURULTAY_MARK) writeFileSync(process.env.KURULTAY_MARK, String(process.pid));
  }),
};
