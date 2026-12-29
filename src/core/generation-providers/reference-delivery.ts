import { isTrustedMediaUrl } from '@/core/effects/provider-media-url';

export type GenerationReferenceAssetDelivery = {
  publicUrl: string;
};

/**
 * Assets stored in the project are always sent from disk. A provider URL kept in
 * their metadata is not a substitute: provider outputs are deleted after the
 * provider's retention period while the local file stays.
 */
export const needsManagedGenerationReferenceUpload = (
  asset: GenerationReferenceAssetDelivery
) => !isTrustedMediaUrl(asset.publicUrl);
