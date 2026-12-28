import { agentContract } from './contract.js';
import { agentFiles } from './files.js';
import { agentIdleResume } from './idle-resume.js';
import { agentLookUps } from './look-ups.js';
import { agentSmallWindow } from './small-window.js';
import { agentWindow } from './window.js';
import { agentShortened } from './shortened.js';
import { agentJiraGuard } from './jira-guard.js';

// OpenCode installs @opencode-ai/plugin into its settings folder in the background: the fence refuses it, nothing waits on it
agentContract('opencode', { mcp: true, modelSwitch: true, questions: true, reviewTools: ['glob', 'grep', 'read', 'skill', 'task', 'todowrite', 'kurultay_review_comment'], fenceHosts: ['registry.npmjs.org:443'] });

agentIdleResume('opencode');
agentJiraGuard('opencode');
agentWindow('opencode');
agentSmallWindow('opencode');
agentShortened('opencode');
agentFiles('opencode');
agentLookUps('opencode');
