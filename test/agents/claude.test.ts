import { agentContract } from './contract.js';
import { agentFiles } from './files.js';
import { agentIdleResume } from './idle-resume.js';
import { agentJiraGuard } from './jira-guard.js';
import { agentLookUps } from './look-ups.js';
import { agentShortened } from './shortened.js';
import { agentSmallWindow } from './small-window.js';
import { agentWindow } from './window.js';

agentContract('claude', {
  mcp: true,
  modelSwitch: true,
  reviewTools: ['Read', 'Glob', 'Grep', 'mcp__kurultay__review_comment'],
  // its AskUserQuestion
  questions: true,
  // a title, what to write next, notes for a memory, a summary of what a sub-agent does
  sideRequests: /\[SUGGESTION MODE|sentence-case title|extract(ed)? memor|summary of (the )?agent/i,
  fenceHosts: [],
});

agentIdleResume('claude');
agentJiraGuard('claude');
agentWindow('claude');
agentShortened('claude');
agentSmallWindow('claude');
agentFiles('claude');
agentLookUps('claude');
