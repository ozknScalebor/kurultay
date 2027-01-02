import { agentFiles } from './files.js';
import { agentIdleResume } from './idle-resume.js';
import { agentLookUps } from './look-ups.js';
import { agentSmallWindow } from './small-window.js';
import { agentWindow } from './window.js';

// (beside the contract, which has a file of its own: see qwen-guard.test.ts)
agentIdleResume('qwen');
agentWindow('qwen');
agentSmallWindow('qwen');
agentFiles('qwen');
agentLookUps('qwen');
