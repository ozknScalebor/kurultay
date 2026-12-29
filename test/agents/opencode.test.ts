import { agentContract } from './contract.js';
import { agentFiles } from './files.js';
import { agentIdleResume } from './idle-resume.js';
import { agentLookUps } from './look-ups.js';
import { agentSmallWindow } from './small-window.js';
import { agentWindow } from './window.js';
import { agentShortened } from './shortened.js';
import { agentJiraGuard } from './jira-guard.js';
import { openCodePart } from './opencode-part.js';

agentContract('opencode', { mcp: true, modelSwitch: true, questions: true, reviewTools: ['glob', 'grep', 'read', 'skill', 'subagent', 'todowrite', 'kurultay_review_comment'], fenceHosts: [] });

agentIdleResume('opencode');
agentJiraGuard('opencode');
agentWindow('opencode');
agentSmallWindow('opencode');
agentShortened('opencode');
agentFiles('opencode');
agentLookUps('opencode');
openCodePart();
