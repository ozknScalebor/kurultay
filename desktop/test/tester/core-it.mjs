// node:test for the core tests on a real agent (real-agent-core-hooks.mjs puts it in the place of theirs): a test that
// cannot be about this agent is skipped with the reason, and the trace says which test a request belongs to.
import * as t from 'node:test';

const { notFor, note, agent } = globalThis.__core;
const wrap = (f) => Object.assign((name, ...rest) => {
  const fn = rest.pop();
  // (who declares it: the test's own file, or the suite it takes its tests from)
  const at = new Error().stack.replaceAll('\\', '/');
  const not = notFor.find(([file, re, agents]) => at.includes(file) && re.test(name) && (!agents || agents.includes(agent)));
  // (node's report would name this file)
  const file = [...at.matchAll(/dist\/test\/([\w./-]+\.js)/g)].map((x) => x[1]).find((x) => !/helpers|desktop-agent\.js/.test(x));
  note({ declared: name, file });
  return f(name, { ...(rest[0] ?? {}), ...(not ? { skip: `${agent}: ${not[3]}` } : {}) }, typeof fn === 'function' ? async (...a) => { note({ test: name }); return fn(...a); } : fn);
}, f);
export * from 'node:test';
export const it = wrap(t.it);
export const test = wrap(t.test);
export default test;
