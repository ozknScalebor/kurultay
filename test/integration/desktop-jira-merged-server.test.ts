/**
 * Cleaning up after a merge request is merged is a scenario of the Jira suite (test/jira/merged-server.test.ts, workflow
 * jira_test); it runs with the integration tests too, so that the coverage of the app's service counts it.
 */
import '../jira/merged-server.test.js';
