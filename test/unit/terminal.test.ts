import assert from 'node:assert/strict';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { onPath, openTerminal, terminalCommand, terminalFolder } from '../../src/desktop/terminal.js';
import { tmpProject } from '../helpers.js';

/** The command window beside Search: in the open project's folder (else home), cmd on Windows, the system terminal elsewhere. */

describe('command window', () => {
  it('opens in the given folder when it is one; a file, a missing folder or none: the home folder', () => {
    const root = tmpProject({ 'a.txt': 'a' }, { prefix: 'k-term-' });
    assert.equal(terminalFolder(root, '/home/me'), root);
    assert.equal(terminalFolder(join(root, 'a.txt'), '/home/me'), '/home/me');
    assert.equal(terminalFolder(join(root, 'gone'), '/home/me'), '/home/me');
    assert.equal(terminalFolder(undefined, '/home/me'), '/home/me');
    assert.equal(terminalFolder('', '/home/me'), '/home/me');
  });

  it('Windows: a cmd window of its own through "start", in the folder (spaces and Turkish letters quoted); nothing of Electron in its environment', () => {
    const dir = 'C:\\Users\\Özkan\\iş projesi';
    const c = terminalCommand(dir, 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe', ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', PATH: 'C:\\bin' });
    assert.equal(c.command, 'C:\\Windows\\system32\\cmd.exe');
    assert.deepEqual(c.args, ['/d', '/s', '/c', '"start "Kurultay" /D "C:\\Users\\Özkan\\iş projesi" "C:\\Windows\\system32\\cmd.exe" /K"']);
    assert.equal(c.verbatim, true);
    assert.equal(c.cwd, dir);
    assert.equal(c.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(c.env.ELECTRON_NO_ATTACH_CONSOLE, undefined);
    assert.equal(c.env.PATH, 'C:\\bin', 'the rest of the environment stays');
    assert.equal(terminalCommand('C:\\x', 'win32', {}).command, 'cmd.exe', 'without ComSpec: cmd.exe');
  });

  it('macOS: Terminal in the folder; Linux: $TERMINAL, else the first terminal on the PATH; none: says so', () => {
    assert.deepEqual(terminalCommand('/p', 'darwin', {}).args, ['-a', 'Terminal', '/p']);
    const bin = tmpProject({}, { prefix: 'k-term-bin-' });
    mkdirSync(bin, { recursive: true });
    for (const t of ['konsole', 'xterm']) {
      writeFileSync(join(bin, t), '#!/bin/sh\n');
      chmodSync(join(bin, t), 0o755);
    }
    const env = { PATH: bin };
    assert.equal(onPath('konsole', env), join(bin, 'konsole'));
    assert.equal(onPath('nope', env), undefined);
    assert.deepEqual([terminalCommand('/p', 'linux', env).command, terminalCommand('/p', 'linux', env).cwd], [join(bin, 'konsole'), '/p'], 'the first of the list that is there');
    assert.equal(terminalCommand('/p', 'linux', { ...env, TERMINAL: 'xterm' }).command, join(bin, 'xterm'), '$TERMINAL first');
    assert.throws(() => terminalCommand('/p', 'linux', { PATH: '' }), /no terminal program was found \(tried x-terminal-emulator, gnome-terminal/);
  });

  it('starts it on its own (detached, unref\'d), with the command line as written on Windows; a failed start does not throw', () => {
    const seen: Array<{ command: string; args: string[]; o: Record<string, unknown> }> = [];
    let unref = 0;
    const fake = ((command: string, args: string[], o: Record<string, unknown>) => {
      seen.push({ command, args, o });
      const p = new EventEmitter() as EventEmitter & { unref: () => void };
      p.unref = () => void unref++;
      setImmediate(() => p.emit('error', new Error('ENOENT')));
      return p;
    }) as unknown as typeof spawn;
    openTerminal(terminalCommand('C:\\p', 'win32', { ComSpec: 'cmd.exe' }), fake);
    assert.equal(seen[0].o.detached, true);
    assert.equal(seen[0].o.stdio, 'ignore');
    assert.equal(seen[0].o.windowsVerbatimArguments, true);
    assert.equal(seen[0].o.cwd, 'C:\\p');
    assert.equal(unref, 1);
    openTerminal(terminalCommand('/p', 'darwin', {}), fake);
    assert.equal(seen[1].o.windowsVerbatimArguments, undefined);
  });
});
