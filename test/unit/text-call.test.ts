import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calledInText, type ToolNames } from '../../src/agents/text-call.js';

/** A tool call written as text: the forms models use, what is none, and how early a text is known to be none. */

// (as the agents give them: name, what it needs, what else it takes – of OpenCode before 2 and Qwen Code)
const named = (list: string[][]): ToolNames[] => list.map(([name, needs, more]) => ({ name, needs: needs ? needs.split(' ') : [], takes: `${needs} ${more ?? ''}`.trim().split(' ') }));
const TOOLS = named([
  ['bash', 'command', 'timeout workdir'], ['edit', 'filePath oldString newString', 'replaceAll'], ['glob', 'pattern', 'path'], ['grep', 'pattern', 'path include'], ['question', 'questions'], ['read', 'filePath', 'offset limit'],
  ['skill', 'name'], ['task', 'description prompt subagent_type', 'task_id command'], ['todowrite', 'todos'], ['write', 'content filePath'], ['kurultay_review_comment', 'path line'],
  ['enter_plan_mode', '', 'userRequested'], ['grep_search', 'pattern', 'glob path limit'], ['read_file', 'file_path', 'offset limit pages'], ['run_shell_command', 'command', 'is_background timeout description directory'], ['write_file', 'file_path content', 'record_as_artifact'],
]);
/** … and OpenCode 2 calls some of them another way: models go on with the names they learned */
const TOOLS2 = named([
  ['shell', 'command', 'workdir timeout'], ['edit', 'path oldString newString', 'replaceAll'], ['glob', 'pattern', 'path limit'], ['grep', 'pattern', 'path include limit'], ['question', 'questions'], ['read', 'path', 'offset limit'],
  ['skill', 'id'], ['subagent', 'agent description prompt', 'sessionID'], ['todowrite', 'todos'], ['write', 'path content'], ['patch', 'patchText'], ['kurultay_review_comment', 'path line'],
]);
/** … and Claude Code's */
const TOOLS3 = named([
  ['Bash', 'command', 'timeout description run_in_background'], ['Edit', 'file_path old_string new_string', 'replace_all'], ['Glob', 'pattern', 'path'], ['Grep', 'pattern', 'path glob output_mode'], ['Read', 'file_path', 'offset limit pages'],
  ['Agent', 'description prompt', 'subagent_type'], ['TodoWrite', 'todos'], ['Write', 'file_path content'], ['mcp__kurultay__review_comment', 'path line'],
]);

describe('a tool call written as text', () => {
  const calls: Array<[string, string]> = [
    ['read', '[read{filePath: "tools/stats.py"}]'],
    ['read', '\n[read{filePath: "tools/stats.py"}]\n'],
    ['read', '[read(filePath="tools/stats.py")]'],
    ['read', 'read(filePath="a.py")'],
    ['bash', 'bash({"command": "ls (all)", "description": "it\'s a list"})'],
    ['read', 'read {"filePath": "a.py"}'],
    ['read', 'read\n```json\n{"filePath": "a.py"}\n```'],
    ['read', '<tool_call>\n{"name": "read", "arguments": {"filePath": "a.py"}}\n</tool_call>'],
    ['read', '<tool_call>\n{"name": "read", "arguments": {"filePath": "a.py"}}'],
    ['read', '<tool_call>{"name": "read", "arguments": {"filePath": "a.py"}}</tool_call>\n<tool_call>{"name": "glob", "arguments": {"pattern": "*"}}</tool_call>'],
    ['read', '<tool_call><function=read><parameter=filePath>a.py</parameter></function></tool_call>'],
    ['read', '<function=read>{"filePath": "a.py", "limit": 5}</function>'],
    ['read', '<function_calls><invoke name="read"><parameter name="filePath">a.py</parameter></invoke></function_calls>'],
    ['read', '<|tool_call>call:read{filePath:<|"|>tools/stats.py<|"|>}<tool_call|>'],
    ['read', '<read>\n<filePath>a.py</filePath>\n</read>'],
    ['read', '```json\n{"name": "read", "arguments": {"filePath": "a.py"}}\n```'],
    ['read', '```json {"name": "read", "arguments": {"filePath": "a.py"}}```'],
    ['read', '```\nread(filePath="a.py")\n```'],
    ['read', '```tool_code\nprint(default_api.read(filePath="a.py"))\n```'],
    ['read', '{"tool": "read", "tool_input": {"filePath": "a.py"}}'],
    ['read', '{"type": "function", "function": {"name": "read", "arguments": "{\\"filePath\\": \\"a.py\\"}"}}'],
    ['read', '{"tool_calls": [{"id": "1", "type": "function", "function": {"name": "read", "arguments": "{\\n  \\"filePath\\": \\"a.py\\"}"}}]}'],
    ['read', "[{'name': 'read', 'parameters': {'filePath': 'a.py'}}, {'name': 'glob', 'parameters': {'pattern': '*'}}]"],
    ['read', '[TOOL_CALLS][{"name": "read", "arguments": {"filePath": "a.py"}}]'],
    ['read', '[TOOL_CALLS]read[ARGS]{"filePath": "a.py"}'],
    ['read', '<|python_tag|>{"name": "read", "parameters": {"filePath": "a.py"}}<|eom_id|>'],
    ['read', 'Read(filePath="a.py")'],
    // a name the tool does not know, beside all it needs (OpenCode's bash takes no description); in the tags of a call any name
    ['bash', '<tool_call>{"name": "bash", "arguments": {"command": "npm test", "description": "Runs the tests"}}</tool_call>'],
    ['bash', '{"name": "bash", "arguments": {"command": "npm test", "description": "Runs the tests"}}'],
    ['bash', '[bash{command: "npm test", description: "Runs the tests"}]'],
    ['bash', '[bash{description: "Runs the tests", command: "npm test"}]'],
    ['bash', '<bash>\n<command>npm test</command>\n<description>Runs the tests</description>\n</bash>'],
    ['bash', '<function=bash><parameter=command>npm test</parameter><parameter=description>Runs the tests</parameter></function>'],
    ['read', '<tool_call>{"name": "read", "arguments": {"path": "a.py"}}</tool_call>\n<tool_call>{"name": "read", "arguments": {"path": "b.py"}}</tool_call>'],
    ['read_file', '<tool_call>\n<function=read_file>\n<parameter=path>\na.py\n</parameter>\n</function>\n</tool_call>'],
    ['write', '<write>\n<filePath>a.html</filePath>\n<content><p>one</p></content>\n</write>'],
    ['kurultay_review_comment', '{"name": "kurultay_review_comment", "arguments": {"path": "a", "line": 1}}'],
    // cut off at the length limit: still nothing but a call
    ['write', '[write{filePath: "a.py", content: "one\ntwo'],
  ];
  for (const [name, text] of calls) it(`is one: ${JSON.stringify(text).slice(0, 90)}`, () => {
    assert.equal(calledInText(text, TOOLS), name);
    // and nothing of it was let through before its end
    for (let i = 1; i < text.length; i++) assert.notEqual(calledInText(text.slice(0, i), TOOLS), undefined, `held after ${JSON.stringify(text.slice(0, i))}`);
  });

  const now: Record<string, string> = { bash: 'shell', task: 'subagent' };
  for (const [name, text] of [...calls.filter(([n]) => n !== 'read_file'),
    ['task', '{"name": "task", "arguments": {"description": "d", "prompt": "p", "subagent_type": "explore"}}'], ['patch', '<tool_call>{"name": "apply_patch", "arguments": {"patchText": "*** Begin"}}</tool_call>'],
    ['shell', '[shell{command: "npm test"}]'], ['read', '[read{path: "a.py"}]'], ['read', '[read{file_path: "a.py", offset: 5}]']] as Array<[string, string]>) it(`is one of OpenCode 2, too: ${JSON.stringify(text).slice(0, 90)}`, () => {
    assert.equal(calledInText(text, TOOLS2), now[name] ?? name);
    for (let i = 1; i < text.length; i++) assert.notEqual(calledInText(text.slice(0, i), TOOLS2), undefined, `held after ${JSON.stringify(text.slice(0, i))}`);
  });

  const theirs: Record<string, string> = { bash: 'Bash', read: 'Read', read_file: 'Read', write: 'Write', kurultay_review_comment: '' };
  for (const [name, text] of [...calls.filter(([n]) => theirs[n]),
    ['Agent', '{"name": "task", "arguments": {"description": "d", "prompt": "p", "subagent_type": "explore"}}'], ['Bash', '[shell{command: "npm test"}]'], ['Edit', '<tool_call>{"name": "edit", "arguments": {"filePath": "a", "oldString": "b", "newString": "c"}}</tool_call>'],
    ['mcp__kurultay__review_comment', '{"name": "mcp__kurultay__review_comment", "arguments": {"path": "a", "line": 1}}'], ['Read', '[Read{file_path: "a.py", offset: 5}]'], ['Read', '<read_file>\n<path>a.py</path>\n</read_file>']] as Array<[string, string]>) it(`is one of Claude Code, too: ${JSON.stringify(text).slice(0, 90)}`, () => {
    assert.equal(calledInText(text, TOOLS3), theirs[name] ?? name);
    for (let i = 1; i < text.length; i++) assert.notEqual(calledInText(text.slice(0, i), TOOLS3), undefined, `held after ${JSON.stringify(text.slice(0, i))}`);
  });

  /** an answer, and how much of it at most is held back until it is known to be one (undefined: at its end at the latest) */
  const answers: Array<[string, number?]> = [
    ['The file has two functions.', 2],
    ['Read the file first, then edit it.', 6],
    ['read', undefined],
    ['OK', 1],
    ['`read` opens a file.', 7],
    ['read(path) reads a file and gives its text.', 10],
    ['`read(path)`', 11],
    ['read("a.py") opens the file, edit(…) changes it.', undefined],
    ['I will read the file.\n[read{filePath: "a.py"}]', 2],
    ['[read{filePath: "a.py"}] is what I would call; it is not run.', undefined],
    ['[README](README.md) says it.', 6],
    ['[x] done', 2],
    ['```python\ndef read(path):\n    return 1\n```', 14],
    ['```json\n{"version": 1, "name": "read"}\n```', 13],
    ['{"name": "kurultay", "version": "0.6.1"}', 19],
    ['{"name": "read", "version": "0.6.1"}', undefined],
    ['{"findings": [{"id": "F1", "verdict": "right"}]}', 4],
    ['<div>one</div>', 2],
    ['1. read the file\n2. edit it', 1],
    ['delete{filePath: "a.py"}', 3],
    // a line of code, a piece of XML, a JSON object that shares a name with a tool: the answer that was asked for
    ['```php\nforeach (glob("*.php") as $f) echo $f;\n```', 7],
    ['```php\nglob("*.php");\n```', 7],
    ['glob("*.php")', 7],
    ['```python\nread(filePath="a.py")\n```', 10],
    ['print(read("a"))', 15],
    ['write({ a: 1 });', 10],
    ['```xml\n<Task version="1.4" xmlns="x">\n  <Triggers/>\n</Task>\n```', 7],
    ['<Task version="1.4">\n  <Triggers/>\n</Task>', 6],
    ['<Edit id={3} />', 6],
    ['<task><title>Milk</title></task>', 13],
    ['<task><description>Milk</description></task>', undefined],
    ['<skill><name>Java</name><level>5</level></skill>', 31],
    ['<skill>\n  <name>Java</name>\n  <level max="10">5</level>\n</skill>', undefined],
    ['enter_plan_mode({ a: 1 })', 20],
    ['{"action": "edit", "id": 5}', 23],
    ['{"id": 1, "name": "task"}', 25],
    ['{"name": "read", "arguments": {}}', 32],
    ['{"type": "function", "function": {"name": "read", "description": "Reads a file", "parameters": {"type": "object"}}}', 67],
    ['{"name": "read", "parameters": {"type": "object", "properties": {"filePath": {"type": "string"}}}}', 39],
    // … and a name that only begins as one, or begins with a sign no tool has
    ['[{"id": 1, "name": "Özkan 1", "city": "Ankara"}]', 21],
    ['[{"id": 1, "name": "Gül", "city": "Ankara"}]', 22],
    ['{"name": "@acme/app", "version": "1.0.0"}', 11],
    ['[{"name": "Write tests", "done": false}]', 17],
    ['Writing is done: {"a": 1}', 6],
    ['', undefined],
  ];
  for (const [text, most] of answers) it(`is none: ${JSON.stringify(text).slice(0, 90)}`, () => {
    assert.ok(!calledInText(text, TOOLS));
    assert.ok(!calledInText(text, TOOLS2));
    assert.ok(!calledInText(text, TOOLS3));
    if (most === undefined) return;
    const known = Array.from({ length: text.length }, (_, i) => i + 1).find((n) => calledInText(text.slice(0, n), TOOLS) === undefined);
    assert.ok(known !== undefined && known <= most, `known to be none after ${known} characters`);
  });

  it('a request with no tools has no call', () => assert.equal(calledInText('[read{filePath: "a.py"}]', []), undefined));
});
