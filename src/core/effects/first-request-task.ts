/**
 * Runs a task once per server process, in the background of the first request.
 * The returned function only schedules it, so the task can neither delay a
 * request nor fail one.
 */
export function createFirstRequestTask(
  label: string,
  task: () => Promise<unknown>
) {
  let isScheduled = false;
  return () => {
    if (isScheduled) return;
    isScheduled = true;
    setTimeout(async () => {
      try {
        await task();
      } catch (cause) {
        console.error(`${label} failed:`, cause);
      }
    }, 0);
  };
}
