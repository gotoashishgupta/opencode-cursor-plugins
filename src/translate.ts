import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parseFrontmatter, expandPatterns, expandEnv, sha256, slug } from "./util.js";
import { hookConfigPath } from "./manifest.js";
import type {
  AgentFile,
  CommandFile,
  CursorManifest,
  HookFile,
  McpEntry,
  RuleFile,
  SkippedItem,
  SkillFile,
  Translation,
} from "./types.js";

const SUPPORTED_HOOKS = new Set([
  "afterFileEdit",
  "beforeShellExecution",
  "afterAgentResponse",
  "subagentStop",
  "stop",
]);

function readText(path: string): string {
  return readFileSync(path, "utf8");
}

function idFromPath(root: string, path: string): string {
  const dir = basename(relative(root, path).replace(/\/[^/]+$/, ""));
  return slug(basename(path, ".md") === "SKILL.md" ? dir : basename(path).replace(/\.[^.]+$/, ""));
}

function mapStrings(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) if (typeof item === "string") out[key] = expandEnv(item);
  return out;
}

export function translateSkills(root: string, manifest: CursorManifest): { items: SkillFile[]; skipped: SkippedItem[] } {
  const items: SkillFile[] = [];
  const skipped: SkippedItem[] = [];
  for (const path of expandPatterns(root, manifest.skills)) {
    if (basename(path) !== "SKILL.md") continue;
    const { data, body } = parseFrontmatter(readText(path));
    const id = slug(data.name || idFromPath(root, path));
    if (!body) {
      skipped.push({ kind: "skill", id, reason: "empty SKILL.md" });
      continue;
    }
    const disabled = data["disable-model-invocation"] === "true" || data["metadata.opencode/autoinvoke"] === "false";
    items.push({ id, name: data.name || id, description: data.description, autoinvoke: !disabled, path, content: body });
  }
  return { items, skipped };
}

export function translateAgents(root: string, manifest: CursorManifest): { items: AgentFile[]; skipped: SkippedItem[] } {
  const items: AgentFile[] = [];
  const skipped: SkippedItem[] = [];
  for (const path of expandPatterns(root, manifest.agents)) {
    if (!path.endsWith(".md")) continue;
    const { data, body } = parseFrontmatter(readText(path));
    const id = slug(data.name || basename(path).replace(/\.[^.]+$/, ""));
    items.push({
      id,
      description: data.description,
      system: body,
      mode: "subagent",
      cursorModel: data.model && !["auto", "inherit-parent"].includes(data.model) ? data.model : undefined,
      readonlyMode: data.readonly === "true",
    });
  }
  return { items, skipped };
}

export function translateCommands(root: string, manifest: CursorManifest): { items: CommandFile[]; skipped: SkippedItem[] } {
  const items: CommandFile[] = [];
  const skipped: SkippedItem[] = [];
  for (const path of expandPatterns(root, manifest.commands)) {
    if (!path.endsWith(".md")) continue;
    const { data, body } = parseFrontmatter(readText(path));
    const name = slug(data.name || basename(path).replace(/\.[^.]+$/, ""));
    if (!body) {
      skipped.push({ kind: "command", id: name, reason: "empty command file" });
      continue;
    }
    items.push({ name, description: data.description, template: body });
  }
  return { items, skipped };
}

export function translateRules(root: string, manifest: CursorManifest): { items: RuleFile[]; skipped: SkippedItem[] } {
  const items: RuleFile[] = [];
  const skipped: SkippedItem[] = [];
  for (const path of expandPatterns(root, manifest.rules)) {
    if (!path.endsWith(".md") && !path.endsWith(".mdc")) continue;
    const { data, body } = parseFrontmatter(readText(path));
    items.push({
      id: slug(data.description || relative(root, path)),
      path,
      content: body,
      alwaysApply: data.alwaysApply === "true",
      globs: data.globs
        ? data.globs.split(/[,\n]/).map((item) => item.trim()).filter(Boolean)
        : [],
    });
  }
  return { items, skipped };
}

function convertMcp(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  if (typeof raw.url === "string") {
    return { type: "remote", url: expandEnv(raw.url), ...(raw.headers ? { headers: mapStrings(raw.headers) } : {}) };
  }
  if (typeof raw.command === "string") {
    const args = Array.isArray(raw.args) ? raw.args.filter((item): item is string => typeof item === "string") : [];
    return {
      type: "local",
      command: [expandEnv(raw.command), ...args.map(expandEnv)],
      ...(raw.env ? { environment: mapStrings(raw.env) } : {}),
    };
  }
  return undefined;
}

export function translateMcp(root: string, manifest: CursorManifest): { items: McpEntry[]; skipped: SkippedItem[] } {
  const items: McpEntry[] = [];
  const skipped: SkippedItem[] = [];
  const source = manifest.mcpServers;
  if (!source) return { items, skipped };
  let raw: Record<string, unknown> = {};
  if (typeof source === "string") {
    try {
      const parsed = JSON.parse(readText(join(root, source))) as Record<string, unknown>;
      raw = (parsed.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : parsed) as Record<string, unknown>;
    } catch (error) {
      skipped.push({ kind: "mcp", id: source, reason: `cannot read MCP config: ${String(error)}` });
      return { items, skipped };
    }
  } else if (typeof source === "object") {
    raw = source as Record<string, unknown>;
  }
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null) {
      skipped.push({ kind: "mcp", id: name, reason: "MCP entry is not an object" });
      continue;
    }
    const config = convertMcp(value as Record<string, unknown>);
    if (!config) {
      skipped.push({ kind: "mcp", id: name, reason: "unsupported MCP server shape" });
      continue;
    }
    items.push({ name, config });
  }
  return { items, skipped };
}

export function translateHooks(root: string, manifest: CursorManifest): { items: HookFile[]; skipped: SkippedItem[] } {
  const items: HookFile[] = [];
  const skipped: SkippedItem[] = [];
  const path = hookConfigPath(manifest, root);
  if (!path) return { items, skipped };
  let parsed: { hooks?: Record<string, unknown> };
  try {
    parsed = JSON.parse(readText(path)) as { hooks?: Record<string, unknown> };
  } catch (error) {
    skipped.push({ kind: "hook", id: path, reason: `cannot read hooks: ${String(error)}` });
    return { items, skipped };
  }
  for (const [event, entries] of Object.entries(parsed.hooks ?? {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.command !== "string") continue;
      if (!SUPPORTED_HOOKS.has(event)) {
        skipped.push({ kind: "hook", id: event, reason: "no OpenCode hook equivalent" });
        continue;
      }
      items.push({
        event,
        command: item.command,
        matcher: typeof item.matcher === "string" ? item.matcher : undefined,
        loopLimit: typeof item.loop_limit === "number" ? item.loop_limit : undefined,
        pluginRoot: root,
      });
    }
  }
  return { items, skipped };
}

export function translate(root: string, manifest: CursorManifest): Translation {
  const skills = translateSkills(root, manifest);
  const agents = translateAgents(root, manifest);
  const commands = translateCommands(root, manifest);
  const rules = translateRules(root, manifest);
  const mcp = translateMcp(root, manifest);
  const hooks = translateHooks(root, manifest);
  if (manifest.variables) skills.skipped.push({ kind: "variables", id: manifest.name, reason: "plugin variables are not mapped yet" });
  return {
    skills: skills.items,
    agents: agents.items,
    commands: commands.items,
    rules: rules.items,
    hooks: hooks.items,
    mcp: mcp.items,
    skipped: [...skills.skipped, ...agents.skipped, ...commands.skipped, ...rules.skipped, ...mcp.skipped, ...hooks.skipped],
  };
}

export function manifestFingerprint(manifest: CursorManifest, translation: Translation): string {
  return sha256(JSON.stringify({ manifest, counts: {
    skills: translation.skills.length,
    agents: translation.agents.length,
    commands: translation.commands.length,
    rules: translation.rules.length,
    hooks: translation.hooks.length,
    mcp: translation.mcp.length,
  } }));
}
