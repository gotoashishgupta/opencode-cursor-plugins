import { relative } from "node:path";
import { matchesGlob } from "./util.js";
import type { RuleFile, SkippedItem } from "./types.js";

export interface RuleForContext {
  readonly plugin: string;
  readonly content: string;
}

interface RuleSource {
  readonly name: string;
  readonly root: string;
  readonly rules: readonly RuleFile[];
}

export function selectRules(sources: readonly RuleSource[], files: readonly string[]): { active: RuleForContext[]; skipped: SkippedItem[] } {
  const active: RuleForContext[] = [];
  const skipped: SkippedItem[] = [];
  for (const source of sources) {
    for (const rule of source.rules) {
      if (rule.alwaysApply) {
        active.push({ plugin: source.name, content: `Cursor rule from ${source.name}: ${rule.content}` });
        continue;
      }
      const rel = relative(source.root, rule.path).replace(/\\/g, "/");
      const matched = files.some((file) => rule.globs.some((glob) => matchesGlob(file, glob)));
      if (matched) active.push({ plugin: source.name, content: `Cursor rule from ${source.name} (${rel}): ${rule.content}` });
      else skipped.push({ kind: "rule", id: rel, reason: `no workspace file matches ${rule.globs.join(", ") || "(no globs)"}` });
    }
  }
  return { active, skipped };
}
