import { agentContract } from './contract.js';

// OpenCode installs @opencode-ai/plugin into its settings folder in the background: the fence refuses it, nothing waits on it
agentContract('opencode', { mcp: true, modelSwitch: true, fenceHosts: ['registry.npmjs.org:443'] });
