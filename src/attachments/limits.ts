/** The limits of what is attached to a message or a note – in one place, for the tests and the documentation. */
export const LIMITS = {
  /** one file, as it is on the disk */
  fileBytes: 50 * 1024 * 1024,
  /** files with one message or note */
  perMessage: 10,
  /** files read of one Jira issue, the ones its text names and the newest first – and all of them together */
  issueFiles: 50,
  issueBytes: 300 * 1024 * 1024,
  /** a picture as the model gets it (the window makes a large one smaller first) */
  viewBytes: 6 * 1024 * 1024,
  /** the text of one file that is kept: about a million tokens */
  textChars: 4_000_000,
  /** a file's text of this length stands in the message itself; a longer one is read by the agent in parts */
  inlineChars: 12_000,
  /** … and all files of one message together; less where the model's window is small (roomFor in tell.ts) */
  inlineAllChars: 24_000,
  /**
   * tokens of a window that are not for files: the agent's own words and tools (with a short message, Qwen Code about
   * 11,600 in a session and 7,500 in a review, OpenCode 8,300) and room for an answer
   */
  agentTokens: 14_000,
  /** what stands in the message of a longer one: its beginning */
  previewChars: 1_500,
  /** pictures of earlier messages given again to an agent that does not have them */
  picturesAgain: 5,
  /** reading one file */
  readMs: 60_000,
} as const;
