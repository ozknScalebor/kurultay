/**
 * The Git panel's every case (a broken repository, conflicts, Discard, Pull and Push against a server that moved, a
 * commit of the list as a diff) is a file of the app suite (test/app/git-panel.test.ts); it runs with the integration
 * tests too, so that the coverage of the panel and the service counts it.
 */
import '../app/git-panel.test.js';
