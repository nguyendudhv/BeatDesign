/**
 * The percentage the provider last reported, or null while it has reported
 * none. It is passed on as it is, never estimated.
 */
export function readGenerationProgress(output: unknown): number | null {
  if (typeof output !== 'object' || output === null) return null;
  const { progress } = output as { progress?: unknown };
  return typeof progress === 'number' && progress >= 0 && progress <= 100
    ? progress
    : null;
}
