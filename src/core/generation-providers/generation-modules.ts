/** The generation features a workspace may turn off. Safe to import in the browser. */
export const GENERATION_MODULES = ['image', 'video'] as const;
export type GenerationModule = (typeof GENERATION_MODULES)[number];

export type GenerationModuleSettings = Record<GenerationModule, boolean> & {
  /** Logical model IDs turned off one by one. */
  disabledModels: string[];
};

export const ALL_GENERATION_MODULES: GenerationModuleSettings = {
  image: true,
  video: true,
  disabledModels: [],
};

export const isGenerationModule = (value: unknown): value is GenerationModule =>
  GENERATION_MODULES.includes(value as GenerationModule);

/** Everything is on unless it was explicitly turned off. */
export function parseGenerationModules(value: unknown): GenerationModuleSettings {
  let source = value;
  if (typeof value === 'string') {
    try {
      source = JSON.parse(value);
    } catch {
      source = null;
    }
  }
  const record =
    source && typeof source === 'object'
      ? (source as Record<string, unknown>)
      : {};
  return {
    image: record.image !== false,
    video: record.video !== false,
    disabledModels: Array.isArray(record.disabledModels)
      ? record.disabledModels.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

/** What can actually be generated: a kind with every model off is off too. */
export function getUsableGenerationModules(
  settings: GenerationModuleSettings,
  models: Record<GenerationModule, readonly { id: string }[]>
): GenerationModuleSettings {
  const usable = (module: GenerationModule) =>
    settings[module] &&
    models[module].some(({ id }) => !settings.disabledModels.includes(id));
  return {
    image: usable('image'),
    video: usable('video'),
    disabledModels: settings.disabledModels,
  };
}

export const getGenerationModuleOffMessage = (module: GenerationModule) =>
  `${module === 'image' ? 'Image' : 'Video'} generation is turned off. Turn it on in Connections.`;

export const getGenerationModelOffMessage = (modelName: string) =>
  `${modelName} is turned off. Turn it on in Connections or choose another model.`;
