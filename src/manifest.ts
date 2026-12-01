import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, asString } from "./util.js";
import type { CursorManifest } from "./types.js";

export interface MarketplaceEntry {
  readonly name: string;
  readonly source: string;
}

export function manifestPath(root: string): string | undefined {
  const preferred = join(root, ".cursor-plugin", "plugin.json");
  if (existsSync(preferred)) return preferred;
  const plain = join(root, "plugin.json");
  return existsSync(plain) ? plain : undefined;
}

export function parseManifest(root: string): CursorManifest {
  const path = manifestPath(root);
  if (!path) throw new Error(`no Cursor plugin manifest under ${root}`);
  const raw = readJson(path) as Record<string, unknown>;
  const name = asString(raw.name);
  if (!name) throw new Error(`manifest ${path} has no name`);
  return {
    name,
    version: asString(raw.version),
    skills: raw.skills as CursorManifest["skills"],
    commands: raw.commands as CursorManifest["commands"],
    agents: raw.agents as CursorManifest["agents"],
    rules: raw.rules as CursorManifest["rules"],
    hooks: raw.hooks,
    mcpServers: raw.mcpServers,
    variables: raw.variables,
  };
}

export function parseMarketplace(path: string): MarketplaceEntry[] {
  const raw = readJson(path) as { plugins?: unknown };
  const list = Array.isArray(raw.plugins) ? raw.plugins : [];
  const out: MarketplaceEntry[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const name = asString(entry.name);
    const source = asString(entry.source);
    if (name && source) out.push({ name, source });
  }
  return out;
}

export function hookConfigPath(manifest: CursorManifest, root: string): string | undefined {
  if (typeof manifest.hooks === "string") return join(root, manifest.hooks);
  return undefined;
}
