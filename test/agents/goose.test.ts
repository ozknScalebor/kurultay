import { agentContract } from './contract.js';

// Goose refreshes its model catalog from models.dev at every start and has no setting to stop it: the fence refuses it
agentContract('goose', { mcp: true, modelSwitch: true, fenceHosts: ['models.dev:443'] });
