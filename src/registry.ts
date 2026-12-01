import type { InstalledPlugin, Registry } from "./types.js";
import { normalizeTiers } from "./models.js";

export interface StorageLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

const KEY = "cursor-plugins.registry";

function empty(): Registry {
  return { version: 1, plugins: [], modelTiers: normalizeTiers(undefined) };
}

export async function loadRegistry(storage: StorageLike): Promise<Registry> {
  const value = await storage.get(KEY);
  if (!value || typeof value !== "object") return empty();
  const candidate = value as Partial<Registry>;
  if (candidate.version !== 1 || !Array.isArray(candidate.plugins)) return empty();
  return { version: 1, plugins: candidate.plugins as InstalledPlugin[], modelTiers: normalizeTiers(candidate.modelTiers) };
}

export async function saveRegistry(storage: StorageLike, registry: Registry): Promise<void> {
  await storage.set(KEY, registry);
}

export function upsert(registry: Registry, plugin: InstalledPlugin): Registry {
  const plugins = registry.plugins.filter((item) => item.name !== plugin.name);
  plugins.push(plugin);
  return { version: 1, plugins, modelTiers: registry.modelTiers };
}

export function remove(registry: Registry, name: string): Registry {
  return { version: 1, plugins: registry.plugins.filter((item) => item.name !== name), modelTiers: registry.modelTiers };
}
