/**
 * No provider model analyses video, so new requests are refused. These ids and
 * readers keep the reports in saved projects and history readable.
 */
export const VIDEO_ANALYSIS_EFFECT_ID = 1001;
export const VIDEO_ANALYSIS_MODEL_ID = 'video-analysis';
export const VIDEO_ANALYSIS_UNAVAILABLE_MESSAGE =
  'Video analysis is not available with the current generation provider.';

export type VideoAnalysisDepth = 'standard' | 'deep';

export const isVideoAnalysisEffectId = (effectId: number) =>
  effectId === VIDEO_ANALYSIS_EFFECT_ID;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;

export const resolveVideoAnalysisText = (output: unknown): string | null => {
  const root = asRecord(output);
  const nested = asRecord(root?.output);
  for (const value of [root?.analysis_text, root?.text, nested?.text]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
};
