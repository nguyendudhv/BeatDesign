import { VIDEO_ANALYSIS_UNAVAILABLE_MESSAGE } from './video-analysis';

type TranslateFn = (
  key: string,
  values?: Record<string, string | number>
) => string;

/** Localize errors produced by the local model contract; preserve provider errors verbatim. */
export function localizeModelError(message: string, translate: TranslateFn): string {
  if (message === 'Connect a Genway API key before generating.') return translate('messages.providerKeyRequired');
  if (message === VIDEO_ANALYSIS_UNAVAILABLE_MESSAGE) return translate('messages.analysisUnavailable');
  if (/cannot be combined with reference video or audio/i.test(message)) return translate('messages.mixedModelReferences');
  if (/^Unsupported (aspect_ratio|wmDuration|wmOutputQuality|wmSound|quality) for model /i.test(message)) return translate('messages.unsupportedModelParameter');

  const missingFrame = /^The prompt uses (@Image\d+) as the (?:first|last) frame, but that image is not attached/.exec(message);
  if (missingFrame) return translate('messages.frameImageMissing', { image: missingFrame[1] });
  if (/^The prompt names more than one (?:first|last) frame/.test(message)) return translate('messages.duplicateFrame');
  if (/ supports a first frame only$/.test(message)) return translate('messages.firstFrameOnly');
  if (/ accepts at most a first and a last frame$/.test(message)) return translate('messages.tooManyFrames');
  if (/^A last frame needs a first frame on /.test(message)) return translate('messages.lastFrameNeedsFirst');
  if (/ cannot mix a first or last frame with other images\b/.test(message)) return translate('messages.mixedFrameImages');
  return message;
}
