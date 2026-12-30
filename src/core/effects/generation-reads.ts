/**
 * When a page last asked about a job. A page that follows a job writes its
 * result to the Canvas, so the server queue keeps out of its way. Kept on the
 * global object, so that the route and the worker share it after a reload.
 */

const globalState = globalThis as typeof globalThis & {
  __beatdesignGenerationReads?: Map<string, number>;
};
const reads = (globalState.__beatdesignGenerationReads ??= new Map());

export const noteGenerationRead = (generationId: string) => {
  reads.set(generationId, Date.now());
};

export const wasGenerationReadSince = (generationId: string, since: number) =>
  (reads.get(generationId) ?? 0) >= since;
