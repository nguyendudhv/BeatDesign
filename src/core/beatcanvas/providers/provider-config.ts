export const BEATCANVAS_PROVIDER_IDS = ['genway'] as const;

export type BeatCanvasProviderId =
  (typeof BEATCANVAS_PROVIDER_IDS)[number];

export type BeatCanvasProviderPublicConfig = {
  id: BeatCanvasProviderId;
  label: string;
  isDefault: boolean;
  supports: readonly ['image', 'video'];
};

/** Fixed: a user supplies only an API key, never an endpoint. */
export const DEFAULT_GENWAY_BASE_URL = 'https://api.genway.io';

export const resolveBeatCanvasProviderId = (
  _value: string | null | undefined
): BeatCanvasProviderId => 'genway';

export const getBeatCanvasProviderPublicConfig = (
  providerId: string | null | undefined
): BeatCanvasProviderPublicConfig => ({
  id: resolveBeatCanvasProviderId(providerId),
  label: 'Genway',
  isDefault: true,
  supports: ['image', 'video'],
});
