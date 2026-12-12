import { agentContract } from './contract.js';

agentContract('qwen', {
  mcp: 'Qwen Code defers MCP tools behind its tool_search tool; giving them to the model directly comes in phase 6',
  modelSwitch: true,
  fenceHosts: [],
});
