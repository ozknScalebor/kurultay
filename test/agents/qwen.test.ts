import { agentContract } from './contract.js';
import { agentIdleResume } from './idle-resume.js';
import { agentWindow } from './window.js';
import { agentJiraGuard } from './jira-guard.js';

agentContract('qwen', {
  // Kurultay turns its tool_search off: MCP tools go to the model directly
  mcp: true,
  modelSwitch: true,
  // in a session and the Jira work; a review has every tool at hand
  searchedTools: true,
  // its ask_user_question: a request to allow it, the questions beside it
  questions: true,
  // its follow-up suggestions after each turn, its managed auto-memory (notes and their "dream")
  sideRequests: /\[SUGGESTION MODE|managed memory extraction|managed auto-memory|managed memory entr/i,
  fenceHosts: [],
});

agentIdleResume('qwen');
agentJiraGuard('qwen');
agentWindow('qwen');
