/**
 * The answer as it comes (a session, its stream) and Ask (its stream, an answer that does not come, the thread that
 * keeps an unanswered question) are scenarios of the app suite (test/app/streaming.test.ts, test/app/ask.test.ts);
 * they run with the integration tests too, so that the coverage of the app's service counts them.
 */
import '../app/streaming.test.js';
import '../app/ask.test.js';
