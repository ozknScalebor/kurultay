import { agentContract } from './contract.js';

// Oh My Pi looks up the published reasoning levels of a model in its shared catalog (models.dev through
// catalog.stencil.so) and has no setting to stop it: the fence refuses it, the agent goes on without
agentContract('omp', { mcp: true, modelSwitch: true, fenceHosts: ['catalog.stencil.so:443'] });
