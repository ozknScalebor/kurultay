/** A question an agent asks the user: 2–4 options with what each means; "other" is always open. */
export interface AskQuestion {
  question: string;
  /** a very short label (a chip) */
  header: string;
  options: Array<{ label: string; description: string; recommended?: boolean }>;
  multiSelect?: boolean;
}
