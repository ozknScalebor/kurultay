import { agentContract } from './contract.js';

agentContract('qwen', {
  // Kurultay turns its tool_search off: MCP tools go to the model directly
  mcp: true,
  modelSwitch: true,
  fenceHosts: [],
});
