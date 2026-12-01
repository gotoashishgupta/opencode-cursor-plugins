import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { ModelTier, ModelTierMap } from "./types.js";

export const MODEL_TIERS: readonly ModelTier[] = ["expert", "daily", "cheap"];

export const DEFAULT_MODEL_TIERS: ModelTierMap = {
  expert: "anthropic/claude-opus-5-5#xhigh",
  daily: "anthropic/claude-sonnet-5-5#high",
  cheap: "alibaba-token-plan/deepseek-v4-flash-0731",
};

const HINTS: readonly { tier: ModelTier; pattern: RegExp }[] = [
  { tier: "cheap", pattern: /haiku|flash|mini|lite|free|nano/i },
  { tier: "expert", pattern: /xhigh|gpt-6|o3|fable|neon/i },
  { tier: "daily", pattern: /high|opus|sonnet|gpt|gemini|pro/i },
];

export function tierForCursorModel(slug?: string): ModelTier {
  if (!slug) return "daily";
  for (const hint of HINTS) if (hint.pattern.test(slug)) return hint.tier;
  return "daily";
}

export function isModelTier(value: string): value is ModelTier {
  return (MODEL_TIERS as readonly string[]).includes(value);
}

export function normalizeTiers(value: unknown): ModelTierMap {
  if (!value || typeof value !== "object") return { ...DEFAULT_MODEL_TIERS };
  const source = value as Record<string, unknown>;
  const out = { ...DEFAULT_MODEL_TIERS };
  for (const tier of MODEL_TIERS) {
    if (typeof source[tier] === "string" && source[tier]) out[tier] = source[tier] as string;
  }
  return out;
}

function tiersPath(): string {
  const root = process.env.OPENCODE_CURSOR_CACHE_DIR || join(homedir(), ".local", "share", "opencode", "cursor-plugins");
  return join(root, "model-tiers.json");
}

export function loadTiers(): ModelTierMap {
  const path = tiersPath();
  if (!existsSync(path)) return { ...DEFAULT_MODEL_TIERS };
  try {
    return normalizeTiers(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { ...DEFAULT_MODEL_TIERS };
  }
}

export function saveTiers(tiers: ModelTierMap): void {
  const path = tiersPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(tiers, null, 2), "utf8");
}

export function parseModelRef(ref: string): { providerID: string; id: string; variant?: string } {
  const [modelPart, variant] = ref.split("#");
  const slash = modelPart.indexOf("/");
  if (slash === -1) throw new Error(`model ref must be provider/model#variant: ${ref}`);
  const providerID = modelPart.slice(0, slash);
  const id = modelPart.slice(slash + 1);
  return variant ? { providerID, id, variant } : { providerID, id };
}
