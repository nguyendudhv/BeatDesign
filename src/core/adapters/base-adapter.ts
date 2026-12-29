export type EffectRecord = {
  id: number;
  name: string;
  type: number;
  model: string;
  version: string | null;
  linkName: string;
  description: string | null;
  platform: string | null;
  api: string | null;
  provider: string;
  inputSchema: unknown;
};

export type GenerationResult = {
  status: 'succeeded' | 'failed' | 'processing' | 'pending';
  output?: unknown;
  error?: string;
  /** The provider had no free slot: nothing was created, so try again later. */
  refusal?: 'at_capacity';
};

export type CreateGenerationOptions = {
  /**
   * Stable per generation. A provider that charges on submit uses it so that a
   * retried request returns the first job instead of paying for a second one.
   */
  idempotencyKey?: string;
};

export abstract class BaseAdapter {
  protected effect: EffectRecord;

  constructor(effect: EffectRecord) {
    this.effect = effect;
  }

  abstract createGeneration(
    input: unknown,
    options?: CreateGenerationOptions
  ): Promise<GenerationResult>;

  async checkStatus?(taskId: string): Promise<GenerationResult>;

  /** Asks the provider to stop a job and answers with its state afterwards. */
  async cancelGeneration?(taskId: string): Promise<GenerationResult>;

  estimateCost?(input: unknown): number;
}
