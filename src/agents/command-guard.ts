/**
 * Commands of a run nobody watches (the Jira work): the issue's text comes from the issue tracker, and
 * anyone who can write an issue could ask the agent to run something harmful. The agent may build, test
 * and change files in its work tree; a command that deletes or overwrites things outside it, changes the
 * computer itself or reaches other machines is refused without asking anyone. A guard against the obvious
 * cases, not a sandbox: the network fence and the work tree stay the real limits.
 */
import { posix } from 'node:path';

/** verbs that delete, change or take away what any of their arguments name (mv: its source is gone too) */
const ANY_ARG = /^(rm|rmdir|del|erase|rd|unlink|shred|rimraf|remove-item|ri|mv|move|move-item|set-content|out-file|add-content|clear-content|truncate|chmod|chown|icacls|takeown|attrib|tee)$/i;
/** verbs that write to their last argument (reading from elsewhere is fine) */
const LAST_ARG = /^(cp|copy|copy-item|xcopy|ln|mklink)$/i;
/** Windows commands whose options start with "/" */
const WIN_VERB = /^(del|erase|rd|rmdir|copy|xcopy|robocopy|move|attrib|icacls|takeown|mklink)$/i;
/** commands that change the computer itself or reach other machines – whatever their arguments */
const NEVER: Array<[RegExp, string]> = [
  [/(^|[\s;&|(])(shutdown|reboot|halt|poweroff|init\s+0|stop-computer|restart-computer)\b/i, 'shuts the computer down'],
  [/(^|[\s;&|(])(format|diskpart|mkfs(\.\w+)?|fdisk|parted|bcdedit|vssadmin)\b/i, 'changes the disks'],
  [/(^|[\s;&|(])reg(\.exe)?\s+(add|delete|import|load|unload)\b/i, 'changes the Windows registry'],
  [/(^|[\s;&|(])(set-itemproperty|new-itemproperty|remove-itemproperty)\s+.*\b(hklm|hkcu|registry::)/i, 'changes the Windows registry'],
  [/(^|[\s;&|(])(net\s+(user|localgroup)|useradd|userdel|usermod|passwd|sc(\.exe)?\s+(create|delete|config)|schtasks|crontab)\b/i, 'changes users, services or scheduled tasks'],
  [/(^|[\s;&|(])(ssh|scp|sftp|rsync|ftp|telnet|nc|ncat|netcat)\s/i, 'reaches another machine'],
  [/(^|[\s;&|(])(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)\b/i, 'reaches the network'],
  [/\bgit\s+(push|remote\s+(add|set-url))\b/i, 'pushes or changes where the repository goes'],
  [/\bdd\s+[^|;&]*\bof=/i, 'writes raw data over a file or disk'],
];

/** the text a command is made of: words, with quotes taken off */
function words(cmd: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** a word that names a place outside the work tree (an absolute path elsewhere, the home folder, a parent) */
function outside(word: string, root: string): boolean {
  const w = word.replace(/^[<>]+/, '').replace(/[;,)]+$/, '');
  if (!w) return false;
  if (/^(~|\$HOME|\$env:(USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|SystemRoot|windir)|%(USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|SystemRoot|windir)%)/i.test(w)) return true;
  // compared as text with "/" (a Windows path is judged the same on any computer), case folded
  const slash = (p: string) => p.replace(/\\/g, '/');
  const abs = /^[a-zA-Z]:\//.test(slash(w)) || slash(w).startsWith('/');
  if (!abs && !/(^|\/)\.\.(\/|$)/.test(slash(w))) return false;
  const base = posix.normalize(slash(root)).replace(/\/+$/, '').toLowerCase();
  const target = posix.normalize(abs ? slash(w) : `${base}/${slash(w)}`).replace(/\/+$/, '').toLowerCase();
  return target !== base && !target.startsWith(`${base}/`);
}

/** why the command may not run unattended, or undefined when it may */
export function unattendedCommandRisk(command: string, root: string): string | undefined {
  for (const [re, why] of NEVER) if (re.test(command)) return why;
  // each part of a chain on its own: `make && rm -rf ~/x`
  for (const part of command.split(/&&|\|\||[;&|\n]/)) {
    const w = words(part.trim());
    if (!w.length) continue;
    const verb = (w[0].split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '');
    // the places it names: no options ("-r", and "/s" of a Windows command)
    const args = w.slice(1).filter((a) => !/^-/.test(a) && !(WIN_VERB.test(verb) && /^\/[A-Za-z?]{1,4}(:\S*)?$/.test(a)));
    if (ANY_ARG.test(verb) && args.some((a) => outside(a, root))) return `${verb} on something outside the work folder`;
    if (LAST_ARG.test(verb) && args.length > 1 && outside(args[args.length - 1], root)) return `${verb} into a place outside the work folder`;
    if (/^robocopy$/i.test(verb) && args.length > 1 && outside(args[1], root)) return 'robocopy into a place outside the work folder';
    if (/^(powershell|pwsh|cmd|bash|sh)$/i.test(verb)) {
      const inner = args.filter((a) => !/^[-/]/.test(a)).join(' ');
      const why = inner && unattendedCommandRisk(inner, root);
      if (why) return why;
    }
    // a redirection that writes a file outside: `echo x > C:\Windows\x`, `> ~/.bashrc`
    for (let i = 0; i < w.length; i++) {
      const r = /^(\d?>>?)(.*)$/.exec(w[i]);
      if (!r) continue;
      const target = r[2] || w[i + 1];
      if (target && !/^&\d$/.test(target) && !/^(nul|\/dev\/null|\$null)$/i.test(target) && outside(target, root)) return 'writes a file outside the work folder';
    }
  }
  return undefined;
}
