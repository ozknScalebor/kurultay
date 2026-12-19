import { jiraMrSuite } from './jira-mr-suite.js';

// the comments part on Azure DevOps (the pipeline part: jira-mr-on-azure.test.ts)
jiraMrSuite('azure', ['comments']);
