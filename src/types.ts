export type SourceKind = "local" | "git" | "marketplace";

export type ModelTier = "expert" | "daily" | "cheap";

export type ModelTierMap = Record<ModelTier, string>;

export interface PluginSource {
  readonly kind: SourceKind;
  readonly value: string;
  readonly ref?: string;
  readonly subdir?: string;
  readonly name?: string;
}

export interface InstalledPlugin {
  readonly name: string;
  readonly source: PluginSource;
  readonly root: string;
  readonly commit?: string;
  readonly manifestHash: string;
  readonly trusted: boolean;
}

export interface Registry {
  version: 1;
  plugins: InstalledPlugin[];
  modelTiers: ModelTierMap;
}

export interface CursorManifest {
  readonly name: string;
  readonly version?: string;
  readonly skills?: string | string[];
  readonly commands?: string | string[];
  readonly agents?: string | string[];
  readonly rules?: string | string[];
  readonly hooks?: unknown;
  readonly mcpServers?: unknown;
  readonly variables?: unknown;
}

export interface SkillFile {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly autoinvoke: boolean;
  readonly path: string;
  readonly content: string;
}

export interface AgentFile {
  readonly id: string;
  readonly description?: string;
  readonly system: string;
  readonly mode: "subagent" | "primary";
  readonly cursorModel?: string;
  readonly resolvedModel?: string;
  readonly readonlyMode: boolean;
}

export interface CommandFile {
  readonly name: string;
  readonly description?: string;
  readonly template: string;
}

export interface RuleFile {
  readonly id: string;
  readonly path: string;
  readonly content: string;
  readonly alwaysApply: boolean;
  readonly globs: readonly string[];
}

export interface HookFile {
  readonly event: string;
  readonly command: string;
  readonly matcher?: string;
  readonly loopLimit?: number;
  readonly pluginRoot: string;
}

export interface McpEntry {
  readonly name: string;
  readonly config: Record<string, unknown>;
}

export interface SkippedItem {
  readonly kind: string;
  readonly id: string;
  readonly reason: string;
}

export interface Translation {
  readonly skills: readonly SkillFile[];
  readonly agents: readonly AgentFile[];
  readonly commands: readonly CommandFile[];
  readonly rules: readonly RuleFile[];
  readonly hooks: readonly HookFile[];
  readonly mcp: readonly McpEntry[];
  readonly skipped: readonly SkippedItem[];
}
