import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { slug, firstExisting } from "./util.js";
import type { PluginSource } from "./types.js";

const DEFAULT_MARKETPLACE = "https://raw.githubusercontent.com/cursor/plugins/main/.cursor-plugin/marketplace.json";

export function cacheRoot(): string {
  return process.env.OPENCODE_CURSOR_CACHE_DIR || join(homedir(), ".local", "share", "opencode", "cursor-plugins");
}

export interface ResolvedSource {
  readonly root: string;
  readonly commit?: string;
}

/** Fixed locations so a writable PATH entry cannot supply the git binary. */
const GIT_PATHS = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git", "/bin/git"];

function git(args: string[], cwd?: string): string {
  return execFileSync(firstExisting(GIT_PATHS), args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface GitSpec {
  readonly repo: string;
  readonly ref: string;
  readonly subdir?: string;
}

export function parseGitSpec(value: string): GitSpec {
  let spec = value;
  let subdir: string | undefined;
  const pathIndex = spec.indexOf("::path:");
  if (pathIndex !== -1) {
    subdir = spec.slice(pathIndex + 7);
    spec = spec.slice(0, pathIndex);
  }
  let ref = "HEAD";
  const hashIndex = spec.indexOf("#");
  if (hashIndex !== -1) {
    ref = spec.slice(hashIndex + 1) || "HEAD";
    spec = spec.slice(0, hashIndex);
  }
  if (spec.startsWith("github:")) {
    const repoPath = spec.slice(7).replace(/\.git$/, "");
    spec = `https://github.com/${repoPath}.git`;
  }
  return { repo: spec, ref, subdir };
}

function cloneToCache(spec: GitSpec, name: string, force: boolean): ResolvedSource {
  const finalPath = join(cacheRoot(), slug(name));
  mkdirSync(cacheRoot(), { recursive: true });
  if (!force && existsSync(join(finalPath, ".git"))) {
    try {
      return { root: spec.subdir ? join(finalPath, spec.subdir) : finalPath, commit: git(["-C", finalPath, "rev-parse", "HEAD"]) };
    } catch {
      rmSync(finalPath, { recursive: true, force: true });
    }
  }
  const work = mkdtempSync(join(tmpdir(), "cursor-plugin-"));
  try {
    const branch = spec.ref === "HEAD" ? undefined : spec.ref;
    const args = ["clone", "--depth", "1", "--filter=blob:none", "--sparse"];
    if (branch) args.push("--branch", branch);
    args.push(spec.repo, work);
    git(args);
    if (spec.subdir) git(["-C", work, "sparse-checkout", "set", spec.subdir]);
    const commit = git(["-C", work, "rev-parse", "HEAD"]);
    rmSync(finalPath, { recursive: true, force: true });
    renameSync(work, finalPath);
    return { root: spec.subdir ? join(finalPath, spec.subdir) : finalPath, commit };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function readUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
  return response.text();
}

export async function resolveSource(source: PluginSource, force = false): Promise<ResolvedSource> {
  if (source.kind === "local") {
    const path = resolve(source.value);
    if (!existsSync(path)) throw new Error(`local source does not exist: ${path}`);
    return { root: path };
  }
  if (source.kind === "git") {
    const spec = parseGitSpec(source.value);
    return cloneToCache(spec, source.name || basename(spec.subdir || spec.repo).replace(/\.git$/, ""), force);
  }
  const marketplaceUrl = source.value === "cursor" || !source.value ? DEFAULT_MARKETPLACE : source.value;
  const text = await readUrl(marketplaceUrl);
  // A remote marketplace file gives us entries. The code host is derived from the default marketplace URL.
  const entries = parseMarketplaceFromText(text);
  const entry = entries.find((item) => item.name === source.name);
  if (!entry) throw new Error(`marketplace has no plugin named ${source.name ?? "(missing)"}`);
  return cloneToCache(marketplaceSpec(entry, source, marketplaceUrl), entry.name, force);
}

export function marketplaceSpec(
  entry: { name: string; source: string },
  source: PluginSource,
  marketplaceUrl: string,
): GitSpec {
  if (/^https?:\/\//.test(entry.source)) {
    return { repo: entry.source.replace(/\.git$/, "") + ".git", ref: source.ref || "HEAD", subdir: undefined };
  }
  const repo = marketplaceUrl === DEFAULT_MARKETPLACE ? "https://github.com/cursor/plugins.git" : marketplaceHost(marketplaceUrl);
  const spec = parseGitSpec(`github:cursor/plugins${source.ref ? `#${source.ref}` : ""}::path:${entry.source}`);
  return { ...spec, repo };
}

export function parseMarketplaceFromText(text: string): { name: string; source: string }[] {
  const raw = JSON.parse(text) as { plugins?: unknown };
  const list = Array.isArray(raw.plugins) ? raw.plugins : [];
  return list.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const entry = item as Record<string, unknown>;
    return typeof entry.name === "string" && typeof entry.source === "string"
      ? [{ name: entry.name, source: entry.source }]
      : [];
  });
}

export function marketplaceHost(url: string): string {
  const match = url.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\//);
  return match ? `https://${match[1]}/${match[2]}/${match[3]}.git` : url;
}

export function clearCache(name: string): void {
  rmSync(join(cacheRoot(), slug(name)), { recursive: true, force: true });
}
