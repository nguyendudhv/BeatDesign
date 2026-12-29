/**
 * Reference files already stored for the provider, so that a picture used by
 * many nodes is uploaded once. Kept in memory only, and Genway does not say how
 * long it keeps an upload, so nothing is reused for longer than this.
 */
export const REUSE_UPLOAD_FOR_MS = 2 * 60 * 60 * 1000;

type Entry<Upload> = {
  upload: Promise<Upload>;
  expiresAt: number;
  url?: string;
};

export function createUploadCache<Upload extends { url: string }>(
  now: () => number = Date.now
) {
  const entries = new Map<string, Entry<Upload>>();

  return {
    /** The stored copy of a file, uploading it only when there is none. */
    reuse: async (key: string, upload: () => Promise<Upload>) => {
      for (const [other, entry] of entries) {
        if (entry.expiresAt <= now()) entries.delete(other);
      }
      const existing = entries.get(key);
      // Also while it is on its way, so two nodes do not send it twice.
      if (existing) return existing.upload;

      const entry: Entry<Upload> = {
        upload: upload(),
        expiresAt: now() + REUSE_UPLOAD_FOR_MS,
      };
      entries.set(key, entry);
      try {
        const stored = await entry.upload;
        entry.url = stored.url;
        return stored;
      } catch (error) {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      }
    },
    /** Drops copies a generation failed with, so the next one stores them anew. */
    forget: (urls: readonly string[]) => {
      for (const [key, entry] of entries) {
        if (entry.url && urls.includes(entry.url)) entries.delete(key);
      }
    },
  };
}
