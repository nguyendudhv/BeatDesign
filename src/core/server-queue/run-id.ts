/** Safe for the browser: how to tell the server queue's jobs from the others. */

/** Command ids of queue jobs start with this. */
export const QUEUE_COMMAND_PREFIX = 'queue-';
const QUEUE_RUN_PREFIX = `run:${QUEUE_COMMAND_PREFIX}`;

/** Only the server writes the cards of its own jobs. */
export const isServerQueueRun = (generationRunId: string | null | undefined) =>
  Boolean(generationRunId?.startsWith(QUEUE_RUN_PREFIX));
