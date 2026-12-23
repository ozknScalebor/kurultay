/**
 * For git that only looks (status, diff): it writes nothing. git status refreshes the index file on the way, and while
 * one does, another that reads at that moment can take a file edited in the second of the last index write, its size
 * the same, for unchanged – it was missing from the changed files until the next look. What has to write the index
 * (add, commit, checkout) still does.
 */
export const NO_INDEX_WRITES = { GIT_OPTIONAL_LOCKS: '0' } as const;
