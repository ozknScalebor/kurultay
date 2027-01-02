// The places of the tests of the Jira work and of attached files that are about the stand-in itself, in the words of the
// real agent (see core-swaps.mjs).
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const TITLE = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
/** the one a test changes to, where it changes the agent */
const OTHER = { opencode: 'qwen', qwen: 'opencode', claude: 'qwen' };

const dirs = (d) => { try { return readdirSync(d).map((x) => join(d, x)); } catch { return []; } };
const databaseOf = (home) => join(home, 'data', 'opencode', 'opencode.db');
function database(home, what, readOnly = false) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(databaseOf(home), { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    return what(db);
  } finally {
    db.close();
  }
}
/** what the built tests are given (the same process: real-agent-core-hooks.mjs loads this file before them) */
globalThis.__agentRecords = {
  /** the conversations the agent has in its own records in this folder of it, by their ids (not those of its sub-agents) */
  ids(home, agent) {
    if (agent === 'opencode') {
      if (!existsSync(databaseOf(home))) return [];
      return database(home, (db) => {
        const has = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session', 'session_v2')").all().map((r) => String(r.name));
        return [...new Set(has.flatMap((t) => db.prepare(`SELECT id FROM ${t} WHERE parent_id IS NULL`).all().map((r) => String(r.id))))];
      });
    }
    const files = agent === 'qwen' ? dirs(join(home, 'qwen', 'projects')).flatMap((p) => dirs(join(p, 'chats'))) : dirs(join(home, 'claude', 'projects')).flatMap(dirs);
    return files.filter((f) => f.endsWith('.jsonl')).map((f) => /([^\\/]+)\.jsonl$/.exec(f)[1]);
  },
  /** the files of the agent's folder that have this in them: words, or the bytes of a picture that is given as a data address (a database keeps those as they are) */
  files(home, what) {
    const b64 = /^data:[\w/]+;base64,(.+)$/.exec(what)?.[1];
    // (a piece of it: a long one stands in several pages of a database)
    const needles = b64 ? [Buffer.from(b64.slice(0, 200)), Buffer.from(b64, 'base64').subarray(0, 150)] : [Buffer.from(what)];
    const walk = (d) => dirs(d).flatMap((f) => { try { return statSync(f).isDirectory() ? walk(f) : [f]; } catch { return []; } });
    return existsSync(home) ? walk(home).filter((f) => { try { const b = readFileSync(f); return needles.some((n) => b.includes(n)); } catch { return false; } }).map((f) => f.slice(home.length + 1)) : [];
  },
  /** its record of a conversation is there, and nothing it can read */
  spoil(home, agent, id) {
    if (agent === 'opencode') database(home, (db) => db.prepare("UPDATE session_message SET data = 'null' WHERE session_id = ?").run(id));
    else for (const f of (agent === 'qwen' ? dirs(join(home, 'qwen', 'projects')).flatMap((p) => dirs(join(p, 'chats'))) : dirs(join(home, 'claude', 'projects')).flatMap(dirs)).filter((x) => x.endsWith(`${id}.jsonl`))) writeFileSync(f, 'null');
  },
  /** OpenCode's records as an OpenCode 1 left them that OpenCode 2 cannot take over: the conversation stands in the table of 1 alone, and a part of that table is missing */
  earlier(home, id) {
    database(home, (db) => {
      db.exec('PRAGMA foreign_keys = ON; CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT)');
      db.prepare('INSERT INTO session VALUES (?, NULL)').run(id);
      db.prepare('DELETE FROM session_v2 WHERE id = ?').run(id);
      db.exec("DELETE FROM kv WHERE key = 'migration.v1-v2'");
    });
  },
};

const RECORDS = 'where this agent keeps its conversations';

export const swaps = [
  // ---- files in a session
  ['integration/desktop-files.test.js', "const records = (project, agent = 'opencode') => {\n        const d = join(agentHomeFor(project, agent), 'test-agent', 'sessions');\n        return existsSync(d) ? readdirSync(d) : [];\n    };",
    (agent) => `const records = (project, agent = '${agent}') => __agentRecords.ids(agentHomeFor(project, agent), agent);`, RECORDS],
  ['integration/desktop-files.test.js', "id: s.id, agent: 'qwen' }", (agent) => `id: s.id, agent: '${OTHER[agent]}' }`, 'another agent'],
  ['integration/desktop-files.test.js', "records(project, 'qwen')", (agent) => `records(project, '${OTHER[agent]}')`, 'another agent'],
  // (the one that loses them is Qwen Code in every run; the one that keeps them OpenCode or Claude Code)
  ['integration/desktop-files.test.js', "await at('opencode')", "await at('claude')", 'an agent that keeps the pictures', { agents: ['claude'] }],
  ['integration/desktop-files.test.js', 'assert.equal(r.images.length, 6 + 5 + 1);', 'assert.equal(r.images.length, 5 + 1);', 'Qwen Code itself has lost the six: the stand-in had them still'],
  ['integration/desktop-files.test.js', "writeFileSync(join(agentHomeFor(project, 'opencode'), 'test-agent', 'sessions', old), 'null');", (agent) => `__agentRecords.spoil(agentHomeFor(project, '${agent}'), '${agent}', old);`, RECORDS],
  ['integration/desktop-files.test.js', "({ agent: 'qwen', missing: 'OpenCode is missing on this computer' })", (agent) => `({ agent: '${OTHER[agent]}', missing: '${TITLE[agent]} is missing on this computer' })`, 'another agent'],
  ['integration/desktop-files.test.js', "const has = (needle) => records(project).some((f) => readFileSync(join(agentHomeFor(project, 'opencode'), 'test-agent', 'sessions', f), 'utf8').includes(needle));",
    (agent) => `const has = (needle) => __agentRecords.files(agentHomeFor(project, '${agent}'), needle).join(', ');`, RECORDS],
  ['integration/desktop-files.test.js', "assert.ok(has(PICTURE.slice(30, 200)), 'the agent keeps the picture whole');", "assert.ok(has(PICTURE), 'the agent keeps the picture whole');\n        assert.ok(has(mine.id));", RECORDS, { agents: ['opencode', 'claude'] }],
  ['integration/desktop-files.test.js', "assert.ok(has(PICTURE.slice(30, 200)), 'the agent keeps the picture whole');", "assert.ok(has(mine.id), 'the agent keeps where the picture is');", 'Qwen Code keeps no picture of a message, only the words about it', { agents: ['qwen'] }],
  ['integration/desktop-files.test.js', 'assert.ok(!has(PICTURE.slice(30, 200)));', "await until(() => !has(PICTURE) && !has(mine.id), 10_000, 'nothing of it in any file of the agent').catch((e) => { throw new Error(`${e.message}: ${has(PICTURE)} | ${has(mine.id)}`); });", RECORDS],
  ['integration/desktop-files.test.js', "assert.ok(!existsSync(agentHomeFor(project, 'opencode')), 'the agents\\' folders went whole');", (agent) => `assert.ok(!existsSync(agentHomeFor(project, '${agent}')), 'the agents\\' folders went whole');`, 'the folder of this agent'],
  // (the stand-in deletes a file; the real agent is ended first, and OpenCode's own program deletes the conversation, which takes seconds)
  ['integration/desktop-files.test.js', "assert.ok(!existsSync(join(kit.home, 'forget.json')), 'nothing waits to be deleted');", "await until(() => !existsSync(join(kit.home, 'forget.json')), 30_000, 'nothing waits to be deleted');", 'the deletion takes its time'],
  ['integration/desktop-files.test.js', "assert.ok(!existsSync(join(kit.home, 'forget.json')));", "await until(() => !existsSync(join(kit.home, 'forget.json')), 30_000, 'nothing waits to be deleted');", 'the deletion takes its time'],
  ['integration/desktop-files-jira.test.js', "assert.ok(!existsSync(join(process.env.KURULTAY_HOME, 'forget.json')), 'nothing waits to be deleted');", "await until(() => !existsSync(join(process.env.KURULTAY_HOME, 'forget.json')), 30_000, 'nothing waits to be deleted');", 'the deletion takes its time'],
  // an OpenCode 1 whose conversations cannot be taken over (its table lacks what 2 reads of it): OpenCode says so itself
  ['integration/desktop-files.test.js', "const its = join(agentHomeFor(project, 'opencode'), 'test-agent');", "const its = agentHomeFor(project, 'opencode');", RECORDS, { agents: ['opencode'] }],
  ['integration/desktop-files.test.js', "fs.renameSync(join(its, 'sessions', record), join(its, record));\n        writeFileSync(join(its, 'ready.json'), JSON.stringify({ says: ['it takes over the earlier conversations (1 of 9)', 'it takes over the earlier conversations (5 of 9)'], left: 'the disk is full' }));",
    "__agentRecords.earlier(its, record);\n        fs.rmSync(join(its, 'records-ready'));", RECORDS, { agents: ['opencode'] }],
  ['integration/desktop-files.test.js', "assert.equal(log.split('it takes over the earlier conversations').length, 2, 'said once');", "assert.ok(log.split(/takes over the earlier conversations/).length <= 2, 'said once at most');", 'said only when it takes longer than 3 s', { agents: ['opencode'] }],
  ['integration/desktop-files.test.js', 'could not take over the earlier conversations of this project: the disk is full/', 'could not take over the earlier conversations of this project: Failed query: .*no such column/', "OpenCode's own reason", { agents: ['opencode'] }],
  ['integration/desktop-files.test.js', "(t) => `${t.id}.json`), [record]", '(t) => t.id), [record]', RECORDS, { agents: ['opencode'] }],
  ['integration/desktop-files.test.js', "rmSync(join(its, 'ready.json'));\n        fs.renameSync(join(its, record), join(its, 'sessions', record));", '', 'the old record is where it was', { agents: ['opencode'] }],

  // ---- files with a Jira issue
  ['integration/desktop-files-jira.test.js', "const records = (tree) => {\n    const d = join(agentHomeFor(tree, 'opencode'), 'test-agent', 'sessions');\n    return existsSync(d) ? readdirSync(d) : [];\n};",
    (agent) => `const records = (tree) => __agentRecords.ids(agentHomeFor(tree, '${agent}'), '${agent}');`, RECORDS],
  ['integration/desktop-files-jira.test.js', 'assert.match(closed, /den|refus|reject|not allowed/i, closed);', 'assert.match(closed, /^PreToolUse:Read hook error: Not done: nobody watches this work, and it may only read, edit and run commands inside its work folder|Not done: nobody watches this work/, closed);', 'what Claude Code is told of a step that is refused where nobody watches', { agents: ['claude'] }],

  ['integration/desktop-files-jira.test.js', "if (!/ABC-301: Write the limit/.test(user))\n                return undefined;", "if (/^\\[Kurultay\\] `[^`]+` was refused \\(.*Nobody can allow it/.test(user)) {\n                closed ||= user;\n                return step === 0 ? { ...write('limit.txt', `${limit}\\n`), after: held } : say('limit.txt is written.');\n            }\n            if (!/ABC-301: Write the limit/.test(user))\n                return undefined;", 'OpenCode and Qwen Code end their turn at a refused step, and Kurultay tells them to go on without it', { agents: ['opencode', 'qwen'] }],

  // ---- the Jira work
  // (20 steps are the stand-in's own limit. Qwen Code has one, a setting of the person's; OpenCode and Claude Code never stop for that: there the model's answer is cut off instead, which leaves the work as unfinished)
  ['app/jira-worker.test.js', "await svc.call('jira.run', { key: 'ABC-94', source: src(), mode: 'auto' });\n        await settled('ABC-94');\n        let v", "assert.deepEqual((await svc.call('agents.core.save', { id: 'qwen', values: { 'model.maxSessionTurns': 20 } })).problems, []);\n        await svc.call('jira.run', { key: 'ABC-94', source: src(), mode: 'auto' });\n        await settled('ABC-94');\n        let v", "Qwen Code's limit of steps", { agents: ['qwen'] }],
  ['app/jira-worker.test.js', 'second = true;\n', "second = true;\n        await svc.call('agents.core.reset', { id: 'qwen' });\n", "Qwen Code's limit of steps", { agents: ['qwen'] }],
  ['app/jira-worker.test.js', 'return step < 20 ? write(names[step], `${step}\\n`) : undefined;', "return step < 20 ? write(names[step], `${step}\\n`) : { content: 'The last one is', finish: 'length' };", 'no limit of steps: the answer is cut off', { agents: ['opencode', 'claude'] }],
  ['app/jira-worker.test.js', '/the agent did not finish: .* reached its limit of steps before it ended its work/', "/the agent did not finish: the model's answer was cut at its length limit before .* ended its work/", 'no limit of steps: the answer is cut off', { agents: ['opencode', 'claude'] }],
  ['integration/desktop-jira-lifecycle.test.js', "mode: 'manual', agent: 'opencode' }", (agent) => `mode: 'manual', agent: '${agent}' }`, 'the agent of the run'],
  ['integration/desktop-jira-lifecycle.test.js', "{ name: 'ask_user', args: { question: 'Left of what?' } }", "{ name: 'ask_user_question', args: { questions: [{ question: 'Left of what?', header: 'Left', options: [{ label: 'The page' }, { label: 'The window' }] }] } }", "its question is one with the agent's own tool for it: no agent asks with a bare permission, and one that is answered with words ends its turn"],
  ['integration/desktop-jira-skills.test.js', "await svc.call('sessions.send', { id: sid, text: 'Go on please' });\n", "await svc.call('sessions.send', { id: sid, text: 'Go on please' });\n        const asks = await until(async () => (await session(sid)).ask?.questions[0]?.question, 60_000, 'the question about its own folder');\n        assert.match(asks, /\\.opencode[\\\\/]skills[\\\\/]zz-made[\\\\/]SKILL\\.md/);\n        await svc.call('sessions.reply', { id: sid, answers: ['Allow'] });\n", 'OpenCode reads .opencode while it works (programs, too): an edit there is asked, and the person allows it', { agents: ['opencode'] }],
  // (the bridge stops the real agent's programs a moment after its command has begun: Stop is pressed when they hear nothing any more)
  ['integration/desktop-stop-jira.test.js', "await new Promise((r) => setTimeout(r, 200));\n        const t0 = Date.now();\n        // Stop in the conversation", "await until(() => globalThis.__bridge.deaf?.some((x) => /ABC-2$/.test(x.cwd)), 20_000, 'the agent to hear nothing any more');\n        const t0 = Date.now();\n        // Stop in the conversation", 'the real agent is stopped in its command, a moment after it began'],
  ['integration/desktop-stop-jira.test.js', "await new Promise((r) => setTimeout(r, 200));\n        await svc.call('jira.stop', { key: 'ABC-5' });", "await until(() => globalThis.__bridge.deaf?.some((x) => /ABC-5$/.test(x.cwd)), 20_000, 'the agent to hear nothing any more');\n        await svc.call('jira.stop', { key: 'ABC-5' });", 'the real agent is stopped in its command, a moment after it began'],
];

export const notFor = [
  ['integration/desktop-files.test.js', /^an update of the agent could not take over the conversation/, ['qwen', 'claude'], 'only OpenCode has records of an earlier version to take over before it starts'],
];
