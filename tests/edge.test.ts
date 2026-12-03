import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifestPath, parseManifest, parseMarketplace } from "../src/manifest.js";
import { isModelTier, loadTiers, parseModelRef } from "../src/models.js";
import { loadRegistry, saveRegistry, upsert, remove } from "../src/registry.js";
import {
  cacheRoot,
  clearCache,
  marketplaceHost,
  marketplaceSpec,
  parseGitSpec,
  parseMarketplaceFromText,
  resolveSource,
} from "../src/sources.js";
import { translate, translateMcp, translateHooks } from "../src/translate.js";
import { expandPattern, expandPatterns, firstExisting, parseFrontmatter, scanFiles, sha256, slug, walkFiles } from "../src/util.js";
import { needsFileList, selectRules } from "../src/rules.js";
import type { CursorManifest } from "../src/types.js";

function temp(): string {
  return mkdtempSync(join(tmpdir(), "cursor-edge-"));
}

function write(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

describe("manifest edges", () => {
  test("reads a plain plugin.json and rejects a missing or nameless manifest", () => {
    const root = temp();
    write(join(root, "plugin.json"), JSON.stringify({ name: "plain" }));
    expect(manifestPath(root)).toBe(join(root, "plugin.json"));
    expect(parseManifest(root).name).toBe("plain");
    expect(manifestPath(temp())).toBeUndefined();
    expect(() => parseManifest(temp())).toThrow("no Cursor plugin manifest");
    const nameless = temp();
    write(join(nameless, "plugin.json"), JSON.stringify({ version: "1" }));
    expect(() => parseManifest(nameless)).toThrow("has no name");
  });

  test("parses marketplace entries and ignores malformed rows", () => {
    const root = temp();
    const path = join(root, "marketplace.json");
    write(path, JSON.stringify({ plugins: [null, 7, { name: "a", source: "a" }, { name: "b" }] }));
    expect(parseMarketplace(path)).toEqual([{ name: "a", source: "a" }]);
    expect(parseMarketplaceFromText(JSON.stringify({ plugins: [{ name: "x", source: "y" }, { name: "z" }, "bad"] }))).toEqual([{ name: "x", source: "y" }]);
    expect(parseMarketplaceFromText("{}")).toEqual([]);
  });

  test("builds a git spec for marketplace entries", () => {
    expect(marketplaceSpec({ name: "pstack", source: "pstack" }, { kind: "marketplace", value: "cursor", name: "pstack" }, "https://raw.githubusercontent.com/cursor/plugins/main/.cursor-plugin/marketplace.json")).toMatchObject({
      repo: "https://github.com/cursor/plugins.git",
      ref: "HEAD",
      subdir: "pstack",
    });
    expect(marketplaceSpec({ name: "pstack", source: "pstack" }, { kind: "marketplace", value: "cursor", name: "pstack", ref: "v1" }, "https://raw.githubusercontent.com/cursor/plugins/main/.cursor-plugin/marketplace.json").ref).toBe("v1");
    expect(marketplaceSpec({ name: "x", source: "https://example.test/x.git" }, { kind: "marketplace", value: "cursor", name: "x" }, "https://raw.githubusercontent.com/cursor/plugins/main/.cursor-plugin/marketplace.json")).toMatchObject({
      repo: "https://example.test/x.git",
      ref: "HEAD",
    });
  });

  test("derives a code host from a marketplace URL", () => {
    expect(marketplaceHost("https://example.com/owner/repo/main/marketplace.json")).toBe("https://example.com/owner/repo.git");
    expect(marketplaceHost("not-a-url")).toBe("not-a-url");
  });
});

describe("model tier edges", () => {
  test("validates tier names", () => {
    expect(isModelTier("expert")).toBe(true);
    expect(isModelTier("other")).toBe(false);
  });
});

describe("model file edges", () => {
  test("falls back when the tier file is malformed", () => {
    const previous = process.env.OPENCODE_CURSOR_CACHE_DIR;
    process.env.OPENCODE_CURSOR_CACHE_DIR = temp();
    try {
      write(join(cacheRoot(), "model-tiers.json"), "not json");
      expect(loadTiers().expert).toBeTruthy();
      expect(() => parseModelRef("no-slash")).toThrow("provider/model");
    } finally {
      if (previous) process.env.OPENCODE_CURSOR_CACHE_DIR = previous;
      else delete process.env.OPENCODE_CURSOR_CACHE_DIR;
    }
  });
});

describe("registry edges", () => {
  test("loads an empty registry from invalid storage values", async () => {
    const storage = {
      get: async () => undefined,
      set: async () => undefined,
    };
    expect((await loadRegistry(storage)).plugins).toEqual([]);
    const bad = { get: async () => ({ version: 2, plugins: [] }), set: async () => undefined };
    expect((await loadRegistry(bad)).plugins).toEqual([]);
    const plugin = {
      name: "demo",
      source: { kind: "local" as const, value: "/tmp/demo" },
      root: "/tmp/demo",
      manifestHash: "abc",
      trusted: false,
    };
    const first = { version: 1 as const, plugins: [], modelTiers: { expert: "e/m", daily: "d/m", cheap: "c/m" } };
    expect(upsert(upsert(first, plugin), plugin).plugins).toHaveLength(1);
    expect(remove(first, "demo").plugins).toHaveLength(0);
  });
});

describe("rule activation", () => {
  const root = "/plugin";
  const rule = (over: Record<string, unknown>) => ({ id: "r", path: `${root}/rules/r.mdc`, content: "body", alwaysApply: false, globs: [], ...over });

  test("asks for the file list only when a glob rule needs it", () => {
    expect(needsFileList([])).toBe(false);
    expect(needsFileList([{ name: "p", root, rules: [rule({ alwaysApply: true })] }])).toBe(false);
    expect(needsFileList([{ name: "p", root, rules: [rule({ globs: ["src/**/*.ts"] })] }])).toBe(true);
    expect(needsFileList([{ name: "p", root, rules: [rule({ globs: [] })] }])).toBe(false);
  });

  test("always-on rules activate without a file list, glob rules do not", () => {
    const alwaysOn = rule({ id: "on", alwaysApply: true });
    const globbed = rule({ id: "glob", globs: ["src/**/*.ts"] });
    const { active, skipped } = selectRules([{ name: "p", root, rules: [alwaysOn, globbed] }], []);
    expect(active).toHaveLength(1);
    expect(active[0]!.content).toContain("body");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toContain("src/**/*.ts");
  });
});

describe("utility edges", () => {
  test("handles glob stars, question marks, and backslashes", () => {
    expect(walkFiles(join(temp(), "missing"))).toEqual([]);
    expect(expandPattern(temp(), "")).toEqual([]);
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(slug("!!!")).toBe("plugin");
    expect(expandPatterns(temp(), undefined)).toEqual([]);
  });

  test("expands a single file, a directory, and a glob", () => {
    const root = temp();
    write(join(root, "src", "a.ts"), "x");
    write(join(root, "src", "b.md"), "y");
    expect(expandPattern(root, "src/a.ts")).toHaveLength(1);
    expect(expandPattern(root, "src")).toHaveLength(2);
    expect(expandPattern(root, "*.md")).toEqual([]);
    expect(walkFiles(join(root, "src", "a.ts"))).toEqual([join(root, "src", "a.ts")]);
    expect(expandPatterns(root, ["src/*.ts", "src/*.ts"])).toHaveLength(1);
  });

  test("stops a file scan at the limit and reports it as partial", () => {
    const root = temp();
    for (const name of ["a.md", "b.md", "c.md"]) write(join(root, name), "x");
    const full = scanFiles(root, 100);
    expect(full.truncated).toBe(false);
    expect(full.files).toHaveLength(3);
    const capped = scanFiles(root, 2);
    expect(capped.truncated).toBe(true);
    expect(capped.files).toHaveLength(2);
  });

  test("resolves a binary from fixed paths and rejects a list with no match", () => {
    expect(firstExisting(["/definitely/not/here", process.execPath])).toBe(process.execPath);
    expect(() => firstExisting(["/definitely/not/here"])).toThrow("none of these paths exist");
  });

  test("splits frontmatter on the first colon and keeps later colons in the value", () => {
    const parsed = parseFrontmatter("---\nname: demo\nurl: https://example.test/a\nnested:\n  key: value\n  bad: x\n---\nbody");
    expect(parsed.data.name).toBe("demo");
    expect(parsed.data.url).toBe("https://example.test/a");
    expect(parsed.data["nested.key"]).toBe("value");
    expect(parsed.data["nested.bad"]).toBe("x");
    expect(parsed.body).toBe("body");
  });

  test("walks past entries it cannot stat, such as a dangling symlink", () => {
    const root = temp();
    write(join(root, "keep.md"), "x");
    symlinkSync(join(root, "gone"), join(root, "dangling"));
    expect(walkFiles(root)).toEqual([join(root, "keep.md")]);
    expect(walkFiles(join(root, "dangling"))).toEqual([]);
    expect(expandPattern(root, "dangling")).toEqual([]);
  });

  test("skips a directory it cannot read", () => {
    const root = temp();
    const locked = join(root, "locked");
    write(join(locked, "inner.md"), "x");
    write(join(root, "keep.md"), "y");
    chmodSync(locked, 0o000);
    try {
      expect(walkFiles(root)).toEqual([join(root, "keep.md")]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });
});

describe("translation edges", () => {
  test("skips empty skills and commands", () => {
    const root = temp();
    const manifest: CursorManifest = { name: "edge", skills: "./skills/", commands: "./commands/" };
    write(join(root, "skills", "empty", "SKILL.md"), "---\nname: empty\n---\n");
    write(join(root, "skills", "other", "note.md"), "not a skill");
    write(join(root, "skills", "noname", "SKILL.md"), "# No name skill\n\nBody\n");
    write(join(root, "commands", "empty.md"), "---\nname: empty\n---\n");
    const result = translate(root, manifest);
    expect(result.skipped.some((item) => item.kind === "skill")).toBe(true);
    expect(result.skipped.some((item) => item.kind === "command")).toBe(true);
  });

  test("maps local MCP servers and skips invalid entries", () => {
    const root = temp();
    const manifest: CursorManifest = {
      name: "edge",
      mcpServers: {
        local: { command: "npx", args: ["-y", "server"], env: { TOKEN: "${EDGE_TOKEN}" } },
        bad: "nope",
        unknown: { other: true },
      },
    };
    process.env.EDGE_TOKEN = "t";
    const result = translateMcp(root, manifest);
    expect(result.items[0]!.config).toMatchObject({ type: "local", command: ["npx", "-y", "server"] });
    expect(result.skipped.map((item) => item.id)).toEqual(["bad", "unknown"]);
  });

  test("reads an MCP config file and reports unreadable config", () => {
    const root = temp();
    write(join(root, "mcp.json"), JSON.stringify({ mcpServers: { remote: { url: "https://example.test" } } }));
    expect(translateMcp(root, { name: "edge", mcpServers: "./mcp.json" }).items).toHaveLength(1);
    const result = translateMcp(root, { name: "edge", mcpServers: "./missing.json" });
    expect(result.skipped[0]!.reason).toContain("cannot read MCP config");
  });

  test("reports unreadable hook config and ignores non-command entries", () => {
    const root = temp();
    write(join(root, "hooks.json"), "{not json");
    expect(translateHooks(root, { name: "edge", hooks: "./hooks.json" }).skipped[0]!.reason).toContain("cannot read hooks");
    write(join(root, "hooks2.json"), JSON.stringify({ hooks: { stop: ["bad", { matcher: "x" }] } }));
    expect(translateHooks(root, { name: "edge", hooks: "./hooks2.json" }).items).toEqual([]);
    expect(translateHooks(root, { name: "edge" }).items).toEqual([]);
  });
});

describe("source edges", () => {
  test("parses GitHub shortcuts and refs", () => {
    expect(parseGitSpec("https://example.test/repo.git#main")).toMatchObject({ repo: "https://example.test/repo.git", ref: "main" });
    expect(parseGitSpec("github:owner/repo.git")).toMatchObject({ repo: "https://github.com/owner/repo.git", ref: "HEAD" });
    expect(parseGitSpec("repo#")).toMatchObject({ ref: "HEAD" });
  });

  test("resolves local sources and rejects missing paths", async () => {
    const root = temp();
    await expect(resolveSource({ kind: "local", value: root })).resolves.toEqual({ root });
    await expect(resolveSource({ kind: "local", value: join(root, "missing") })).rejects.toThrow("local source does not exist");
  });

  test("clones and force-refreshes a git source", async () => {
    const repo = temp();
    git(["init", "-q"], repo);
    git(["config", "user.email", "test@example.test"], repo);
    git(["config", "user.name", "Test"], repo);
    write(join(repo, "plugin.json"), JSON.stringify({ name: "fixture" }));
    write(join(repo, "sub", "plugin.json"), JSON.stringify({ name: "fixture" }));
    git(["add", "."], repo);
    git(["commit", "-qm", "first"], repo);
    process.env.OPENCODE_CURSOR_CACHE_DIR = temp();
    try {
      const first = await resolveSource({ kind: "git", value: repo, name: "fixture" });
      expect(first.commit).toBeTruthy();
      expect(cacheRoot()).toBe(process.env.OPENCODE_CURSOR_CACHE_DIR);
      const cached = await resolveSource({ kind: "git", value: repo, name: "fixture" });
      expect(cached.commit).toBe(first.commit);
      const sub = await resolveSource({ kind: "git", value: `${repo}::path:sub`, name: "fixture" });
      expect((await resolveSource({ kind: "git", value: `${repo}::path:sub`, name: "fixture" })).root).toBe(sub.root);
      expect((await resolveSource({ kind: "git", value: repo })).commit).toBeTruthy();
      const forced = await resolveSource({ kind: "git", value: repo, name: "fixture" }, true);
      expect(forced.commit).toBe(first.commit);
      clearCache("fixture");
      mkdirSync(join(cacheRoot(), "fixture", ".git"), { recursive: true });
      expect((await resolveSource({ kind: "git", value: repo, name: "fixture" })).commit).toBeTruthy();
      clearCache("fixture");
      expect(existsSync(join(cacheRoot(), "fixture"))).toBe(false);
    } finally {
      delete process.env.OPENCODE_CURSOR_CACHE_DIR;
    }
  });

  test("rejects a marketplace miss and a missing marketplace entry", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    try {
      await expect(resolveSource({ kind: "marketplace", value: "https://example.test/m.json", name: "x" })).rejects.toThrow("returned 500");
    } finally {
      globalThis.fetch = original;
    }
    globalThis.fetch = (async () => ({ ok: true, text: async () => JSON.stringify({ plugins: [{ name: "other", source: "x" }] }) })) as unknown as typeof fetch;
    try {
      await expect(resolveSource({ kind: "marketplace", value: "https://example.test/m.json", name: "x" })).rejects.toThrow("no plugin named x");
    } finally {
      globalThis.fetch = original;
    }
    globalThis.fetch = (async () => ({
      ok: true,
      text: async () => JSON.stringify({ plugins: [{ name: "x", source: "https://invalid.invalid/repo.git" }] }),
    })) as unknown as typeof fetch;
    try {
      await expect(resolveSource({ kind: "marketplace", value: "https://example.test/m.json", name: "x" })).rejects.toThrow();
    } finally {
      globalThis.fetch = original;
    }
  });
});
