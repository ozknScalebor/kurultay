import { agentContract } from './contract.js';

// Cline still calls data.cline.bot (with CLINE_TELEMETRY_DISABLED set): the fence refuses it
agentContract('cline', { mcp: true, modelSwitch: true, fenceHosts: ['data.cline.bot:443'] });
