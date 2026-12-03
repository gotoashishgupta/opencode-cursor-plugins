import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export interface Frontmatter {
  readonly data: Record<string, string>;
  readonly body: string;
}

export function parseFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { data: {}, body: normalized.trim() };
  const end = normalized.indexOf("\n---\n", 4);
  if (end === -1) return { data: {}, body: normalized.trim() };
  const head = normalized.slice(4, end);
  const body = normalized.slice(end + 5).trim();
  const data: Record<string, string> = {};
  let section = "";
  for (const line of head.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    const separator = trimmed.indexOf(":");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim().replace(/^["']|["']$/g, "");
    const value = trimmed.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
    if (indent === 0) {
      section = key;
      data[key] = value;
    } else {
      data[`${section}.${key}`] = value;
    }
  }
  return { data, body };
}

function visit(path: string, out: string[], limit: number): void {
  if (out.length >= limit) return;
  let isDirectory: boolean;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch {
    // Dangling symlink, vanished entry, or unreadable path: skip it instead of failing the walk.
    return;
  }
  if (!isDirectory) {
    out.push(path);
    return;
  }
  let names: string[];
  try {
    names = readdirSync(path).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (out.length >= limit) return;
    if (name === "node_modules" || name === ".git") continue;
    visit(join(path, name), out, limit);
  }
}

export interface FileScan {
  readonly files: string[];
  readonly truncated: boolean;
}

/**
 * Walks a tree and stops after `limit` files. The walk is synchronous, so callers
 * that run on a shared event loop must pass a limit.
 */
export function scanFiles(root: string, limit: number): FileScan {
  const files: string[] = [];
  visit(root, files, limit);
  return { files, truncated: files.length >= limit };
}

export function walkFiles(root: string): string[] {
  return scanFiles(root, Number.POSITIVE_INFINITY).files;
}

/**
 * Returns the first path that exists. Callers pass fixed locations so a writable
 * PATH entry cannot choose which binary runs.
 */
export function firstExisting(paths: readonly string[]): string {
  for (const path of paths) if (existsSync(path)) return path;
  throw new Error(`none of these paths exist: ${paths.join(", ")}`);
}

function globToRegex(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const glob = pattern.replace(/^\.\//, "").replace(/\\/g, "/");
  return globToRegex(glob).test(normalized);
}

export function expandPattern(root: string, pattern: string): string[] {
  if (!pattern) return [];
  const target = resolve(root, pattern);
  const direct = walkFiles(target);
  if (direct.length > 0 || existsSync(target)) return direct;
  const matcher = globToRegex(pattern.replace(/^\.\//, ""));
  return walkFiles(root).filter((path) => matcher.test(relative(root, path).replace(/\\/g, "/")));
}

export function expandPatterns(root: string, patterns: string | string[] | undefined): string[] {
  if (!patterns) return [];
  const list = typeof patterns === "string" ? [patterns] : patterns;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pattern of list) {
    for (const path of expandPattern(root, pattern)) {
      if (!seen.has(path)) {
        seen.add(path);
        out.push(path);
      }
    }
  }
  return out;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function expandEnv(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => process.env[name] ?? "");
}

export function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "plugin";
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
