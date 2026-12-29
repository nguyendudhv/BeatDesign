import { eq } from 'drizzle-orm';

import { config } from '@/config/db/schema';
import { db } from '@/core/db';
import { saveConfigs } from '@/modules/config/service';

import {
  parseGenerationModules,
  type GenerationModuleSettings,
} from './generation-modules';

const CONFIG_KEY = 'GENERATION_MODULES';

/**
 * Read from the database every time: the MCP server is a separate process, so a
 * cached value would keep a module open after the browser turned it off.
 */
export async function readGenerationModules(): Promise<GenerationModuleSettings> {
  const [row] = await (await db())
    .select()
    .from(config)
    .where(eq(config.name, CONFIG_KEY));
  return parseGenerationModules(row?.value);
}

export const saveGenerationModules = (modules: GenerationModuleSettings) =>
  saveConfigs({ [CONFIG_KEY]: JSON.stringify(modules) });
