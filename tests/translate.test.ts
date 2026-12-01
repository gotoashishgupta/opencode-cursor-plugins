import { describe, expect, test } from "bun:test";
import { parseManifest } from "../src/manifest.js";
import { translate, manifestFingerprint } from "../src/translate.js";
import { parseGitSpec } from "../src/sources.js";
import { loadRegistry, saveRegistry, upsert, remove } from "../src/registry.js";
import { adapterText, entryCommands } from "../src/adapters.js";
import { parseFrontmatter, expandEnv, matchesGlob } from "../src/util.js";
import { selectRules } from "../src/rules.js";
import { tierForCursorModel, normalizeTiers, parseModelRef, DEFAULT_MODEL_TIERS, loadTiers, saveTiers } from "../src/models.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "fixtures", "demo");
process.env.DEMO_TOKEN = "secret";

describe("frontmatter", () => {
  test("reads nested metadata and body", () => {
    const result = parseFrontmatter("---\nname: x\nmetadata:\n  opencode/autoinvoke: false\n---\nBody\n");
    expect(result.data["metadata.opencode/autoinvoke"]).toBe("false");
    expect(result.body).toBe("Body");
  });

  test("expands environment placeholders", () => {
    process.env.DEMO_TOKEN = "secret";
    expect(expandEnv("Bearer ${DEMO_TOKEN}")).toBe("Bearer secret");
  });
});

describe("manifest translation", () => {
  const manifest = parseManifest(root);
  const t = translate(root, manifest);

  test("reads manifest name", () => {
    expect(manifest.name).toBe("demo");
  });

  test("maps a skill and hides it from autoinvoke", () => {
    expect(t.skills.length).toBe(1);
    expect(t.skills[0]!.id).toBe("demo-skill");
    expect(t.skills[0]!.autoinvoke).toBe(false);
  });

  test("maps an agent with subagent mode and readonly permissions", () => {
    expect(t.agents[0]!.mode).toBe("subagent");
    expect(t.agents[0]!.readonlyMode).toBe(true);
    expect(t.agents[0]!.cursorModel).toBeUndefined();
  });

  test("maps a command template", () => {
    expect(t.commands[0]!.template).toContain("$ARGUMENTS");
  });

  test("maps always-on and glob rules", () => {
    expect(t.rules.length).toBe(2);
    expect(t.rules.find((rule) => rule.alwaysApply)!.content).toContain("demo rule");
    expect(t.rules.find((rule) => !rule.alwaysApply)!.globs).toEqual(["**/*.ts", "src/**/*.tsx"]);
  });

  test("maps MCP servers and expands headers", () => {
    expect(t.mcp[0]!.config.type).toBe("remote");
    expect((t.mcp[0]!.config.headers as Record<string, string>).Authorization).toBe("Bearer secret");
  });

  test("reports unsupported hooks", () => {
    expect(t.hooks.length).toBe(1);
    expect(t.skipped.some((item) => item.kind === "hook" && item.id === "unknownEvent")).toBe(true);
  });

  test("produces a stable fingerprint", () => {
    expect(manifestFingerprint(manifest, t)).toBe(manifestFingerprint(manifest, t));
  });
});

describe("glob rules", () => {
  test("matches common Cursor glob forms", () => {
    expect(matchesGlob("src/a.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("a.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("src/a.tsx", "src/**/*.tsx")).toBe(true);
    expect(matchesGlob("src/a.js", "**/*.ts")).toBe(false);
    expect(matchesGlob("README.md", "*.md")).toBe(true);
    expect(matchesGlob("abc", "a**c")).toBe(true);
    expect(matchesGlob("ab/c", "a?/c")).toBe(true);
  });

  test("activates rules only when a workspace file matches", () => {
    const rules = translate(root, parseManifest(root)).rules;
    const source = [{ name: "demo", root, rules }];
    const matched = selectRules(source, ["src/app.ts"]);
    expect(matched.active.length).toBe(2);
    expect(matched.skipped.length).toBe(0);
    const unmatched = selectRules(source, ["README.md"]);
    expect(unmatched.active.length).toBe(1);
    expect(unmatched.skipped[0]!.kind).toBe("rule");
  });
});

describe("git sources", () => {
  test("parses a GitHub shortcut with a subdirectory", () => {
    const spec = parseGitSpec("github:cursor/plugins#main::path:pstack");
    expect(spec.repo).toBe("https://github.com/cursor/plugins.git");
    expect(spec.ref).toBe("main");
    expect(spec.subdir).toBe("pstack");
  });
});

describe("registry", () => {
  test("upserts and removes by name", async () => {
    const store = new Map<string, unknown>();
    const storage = {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: unknown) => { store.set(key, value); },
    };
    const plugin = {
      name: "demo",
      source: { kind: "local" as const, value: "/tmp/demo" },
      root: "/tmp/demo",
      manifestHash: "abc",
      trusted: false,
    };
    const first = upsert({ version: 1, plugins: [], modelTiers: { expert: "e/m", daily: "d/m", cheap: "c/m" } }, plugin);
    expect(first.plugins.length).toBe(1);
    await saveRegistry(storage, first);
    const loaded = await loadRegistry(storage);
    expect(loaded.plugins[0]!.name).toBe("demo");
    expect(remove(loaded, "demo").plugins.length).toBe(0);
  });
});

describe("model tiers", () => {
  test("maps Cursor model slugs to three tiers", () => {
    expect(tierForCursorModel("claude-opus-5-5-xhigh-fast")).toBe("expert");
    expect(tierForCursorModel("claude-opus-5-5-high-fast")).toBe("daily");
    expect(tierForCursorModel("claude-haiku-4-5")).toBe("cheap");
    expect(tierForCursorModel(undefined)).toBe("daily");
    expect(tierForCursorModel("unknown-model")).toBe("daily");
  });

  test("normalizes an incomplete tier map", () => {
    expect(normalizeTiers({ expert: "x/y#z" })).toEqual({ ...DEFAULT_MODEL_TIERS, expert: "x/y#z" });
  });

  test("parses a provider model reference", () => {
    expect(parseModelRef("anthropic/claude-opus-5-5#xhigh")).toEqual({ providerID: "anthropic", id: "claude-opus-5-5", variant: "xhigh" });
  });

  test("persists a tier map across loads", () => {
    const previous = process.env.OPENCODE_CURSOR_CACHE_DIR;
    const dir = mkdtempSync(join(tmpdir(), "cursor-tiers-"));
    process.env.OPENCODE_CURSOR_CACHE_DIR = dir;
    try {
      saveTiers({ ...DEFAULT_MODEL_TIERS, cheap: "anthropic/claude-haiku-4-5" });
      expect(loadTiers().cheap).toBe("anthropic/claude-haiku-4-5");
    } finally {
      if (previous) process.env.OPENCODE_CURSOR_CACHE_DIR = previous;
      else delete process.env.OPENCODE_CURSOR_CACHE_DIR;
    }
  });
});

describe("adapters", () => {
  test("includes the pstack adapter and entry commands", () => {
    expect(adapterText(["pstack"])).toContain("@poteto-mode");
    expect(entryCommands("pstack")).toEqual(["poteto-mode", "setup-pstack", "poteto-help"]);
  });
});
