import { relative } from "node:path";
import { Plugin, Agent, Skill } from "@opencode/plugin";
import { parseManifest } from "./manifest.js";
import { resolveSource, clearCache } from "./sources.js";
import { translate, manifestFingerprint } from "./translate.js";
import { loadRegistry, saveRegistry, upsert, remove } from "./registry.js";
import { registerHooks } from "./hooks.js";
import { adapterText } from "./adapters.js";
import {
  USAGE,
  commandNames,
  constrainEcho,
  createEchoQueue,
  deliver,
  modelTierText,
  parseCommandArgs,
  renderReport,
} from "./commands.js";
import { tierForCursorModel, isModelTier, parseModelRef, loadTiers, saveTiers } from "./models.js";
import { scanFiles } from "./util.js";
import { selectRules, needsFileList, type RuleForContext } from "./rules.js";
import type { AgentFile, CursorManifest, InstalledPlugin, PluginSource, Registry, SkippedItem, Translation } from "./types.js";

type Ctx = any;

/** Upper bound for the synchronous workspace scan used to activate glob rules. */
const RULE_SCAN_LIMIT = 20_000;

interface Loaded {
  readonly installed: InstalledPlugin;
  readonly manifest: CursorManifest;
  readonly translation: Translation;
}

interface State {
  loaded: Loaded[];
  skipped: SkippedItem[];
  owned: { skills: Set<string>; agents: Set<string>; commands: Set<string>; mcp: Set<string> };
  rules: RuleForContext[];
}

function parseSourceInput(input: string): PluginSource {
  const value = input.trim();
  if (value.startsWith("local:")) return { kind: "local", value: value.slice(6) };
  if (value.startsWith("git:")) return { kind: "git", value: value.slice(4) };
  const name = value.replace(/^cursor:/, "");
  return { kind: "marketplace", value: "cursor", name };
}

export default Plugin.define({
  id: "cursor-plugins",
  async setup(ctx: Ctx) {
    let registry = await loadRegistry(ctx.storage);
    registry = { ...registry, modelTiers: loadTiers() };
    const state: State = { loaded: [], skipped: [], owned: { skills: new Set(), agents: new Set(), commands: new Set(), mcp: new Set() }, rules: [] };
    const echo = createEchoQueue();

    async function rebuild(): Promise<void> {
      const loaded: Loaded[] = [];
      const skipped: SkippedItem[] = [];
      for (const installed of registry.plugins) {
        try {
          const manifest = parseManifest(installed.root);
          const raw = translate(installed.root, manifest);
          const agents: AgentFile[] = raw.agents.map((agent) => ({
            ...agent,
            resolvedModel: agent.cursorModel ? registry.modelTiers[tierForCursorModel(agent.cursorModel)] : undefined,
          }));
          const translation: Translation = { ...raw, agents };
          loaded.push({ installed, manifest, translation });
          skipped.push(...translation.skipped);
          if (!installed.trusted) {
            if (translation.mcp.length) skipped.push({ kind: "mcp", id: installed.name, reason: "trust the plugin to enable MCP servers" });
            if (translation.hooks.length) skipped.push({ kind: "hook", id: installed.name, reason: "trust the plugin to enable hooks" });
          }
        } catch (error) {
          skipped.push({ kind: "plugin", id: installed.name, reason: String(error) });
        }
      }
      const workspace = ctx.location?.directory ?? process.cwd();
      const sources = loaded.map((item) => ({ name: item.installed.name, root: item.installed.root, rules: item.translation.rules }));
      // The walk is synchronous and the workspace can be a home directory with a
      // million files, so only scan when a glob rule actually needs the file list.
      const scanned = needsFileList(sources) ? scanFiles(workspace, RULE_SCAN_LIMIT) : { files: [], truncated: false };
      const files = scanned.files.map((file) => relative(workspace, file).replace(/\\/g, "/"));
      const rules = selectRules(sources, files);
      state.loaded = loaded;
      state.skipped = [...skipped, ...rules.skipped];
      if (scanned.truncated) {
        state.skipped.push({ kind: "rule", id: workspace, reason: `glob rules were matched against the first ${RULE_SCAN_LIMIT} files only` });
      }
      state.rules = rules.active;
    }

    await rebuild();

    async function reloadAll(): Promise<void> {
      await ctx.skill.reload();
      await ctx.agent.reload();
      await ctx.command.reload();
      await ctx.mcp.reload();
    }

    let hookDispose: (() => Promise<void>) | undefined;

    await ctx.skill.transform((editor: any) => {
      const desired = new Set<string>();
      for (const item of state.loaded) {
        for (const skill of item.translation.skills) {
          desired.add(skill.id);
          if (editor.get(skill.id) && !state.owned.skills.has(skill.id)) {
            state.skipped.push({ kind: "skill", id: skill.id, reason: "ID collision with an existing skill" });
            continue;
          }
          editor.add({
            id: Skill.ID.make(skill.id),
            name: Skill.Name.make(skill.name),
            description: skill.description,
            autoinvoke: skill.autoinvoke,
            path: Skill.Info.fields.path.make(skill.path),
            content: skill.content,
          });
        }
      }
      state.owned.skills = desired;
    });

    await ctx.agent.transform((editor: any) => {
      const desired = new Set<string>();
      for (const item of state.loaded) {
        for (const agent of item.translation.agents) {
          desired.add(agent.id);
          if (editor.get(agent.id) && !state.owned.agents.has(agent.id)) {
            state.skipped.push({ kind: "agent", id: agent.id, reason: "ID collision with an existing agent" });
            continue;
          }
          editor.update(Agent.ID.make(agent.id), (info: any) => {
            info.description = agent.description;
            info.system = agent.system;
            info.mode = agent.mode;
            if (agent.resolvedModel) {
              try {
                info.model = parseModelRef(agent.resolvedModel);
              } catch {
                delete info.model;
              }
            }
            info.permissions = agent.readonlyMode
              ? [
                  { action: "edit", resource: "*", effect: "deny" },
                  { action: "write", resource: "*", effect: "deny" },
                  { action: "patch", resource: "*", effect: "deny" },
                ]
              : [{ action: "*", resource: "*", effect: "allow" }];
          });
        }
      }
      state.owned.agents = desired;
    });

    await ctx.command.transform((editor: any) => {
      const desired = new Set<string>();
      const definitions = new Map<string, { description: string; template: string }>();
      for (const item of state.loaded) {
        for (const name of commandNames(item)) {
          const command = item.translation.commands.find((entry) => entry.name === name);
          definitions.set(name, {
            description: command?.description ?? `Run the ${name} pstack skill`,
            template: command?.template ?? `Load the ${name} skill with the skill tool, then follow it for $ARGUMENTS`,
          });
        }
      }
      for (const [name, definition] of definitions) {
        desired.add(name);
        editor.add({
          name,
          description: definition.description,
          execute: async (input: any) => {
            const text = String(input?.prompt?.text ?? "");
            const args = text.replace(new RegExp(`^/${name}\\s*`), "").trim();
            const expanded = definition.template
              .replace(/\$ARGUMENTS/g, args)
              .replace(/\$(\d+)/g, (_, index: string) => args.split(/\s+/)[Number(index) - 1] ?? "");
            await ctx.session.prompt({ ...input.prompt, sessionID: input.sessionID, text: expanded, delivery: input.delivery });
          },
        });
      }
      desired.add("cursor-plugin");
      editor.add({
        name: "cursor-plugin",
        description: "Manage Cursor plugins installed in OpenCode",
        execute: async (input: any) => {
          const { action, rest } = parseCommandArgs(String(input?.prompt?.text ?? ""));
          let text: string;
          let description: string;
          let changed = false;
          try {
            if (!action || action === "list") {
              text = renderReport(state.loaded, state.skipped, registry.modelTiers);
              description = "Installed Cursor plugins";
            } else if (action === "add") {
              if (!rest.length) throw new Error("usage: /cursor-plugin add <name|git:...|local:...>");
              const source = parseSourceInput(rest.join(" "));
              const resolved = await resolveSource(source);
              const manifest = parseManifest(resolved.root);
              const installed: InstalledPlugin = {
                name: manifest.name,
                source,
                root: resolved.root,
                commit: resolved.commit,
                manifestHash: manifestFingerprint(manifest, translate(resolved.root, manifest)),
                trusted: false,
              };
              registry = upsert(registry, installed);
              await saveRegistry(ctx.storage, registry);
              await rebuild();
              text = `Added ${installed.name}. Skills and agents are active. Run /cursor-plugin trust ${installed.name} to enable MCP servers and hooks.`;
              description = `Added ${installed.name}`;
              changed = true;
            } else if (action === "remove") {
              const name = rest[0];
              if (!name) throw new Error("usage: /cursor-plugin remove <name>");
              if (!registry.plugins.some((plugin) => plugin.name === name)) throw new Error(`plugin ${name} is not installed`);
              registry = remove(registry, name);
              clearCache(name);
              await saveRegistry(ctx.storage, registry);
              await rebuild();
              text = `Removed ${name}.`;
              description = `Removed ${name}`;
              changed = true;
            } else if (action === "trust") {
              const name = rest[0];
              if (!name) throw new Error("usage: /cursor-plugin trust <name>");
              if (!registry.plugins.some((plugin) => plugin.name === name)) throw new Error(`plugin ${name} is not installed`);
              registry = { ...registry, plugins: registry.plugins.map((plugin) => (plugin.name === name ? { ...plugin, trusted: true } : plugin)) };
              await saveRegistry(ctx.storage, registry);
              await rebuild();
              text = `Trusted ${name}. MCP servers and hooks are active.`;
              description = `Trusted ${name}`;
              changed = true;
            } else if (action === "models") {
              text = modelTierText(registry.modelTiers);
              description = "Model tiers";
            } else if (action === "model") {
              if (rest.length < 2) throw new Error("usage: /cursor-plugin model <tier> <provider/model#variant>");
              const aliases: Record<string, string> = { high: "expert", medium: "daily", low: "cheap" };
              const name = aliases[rest[0]!] ?? rest[0]!;
              if (!isModelTier(name)) throw new Error(`unknown tier ${rest[0]}. Use expert, daily, or cheap.`);
              const modelRef = rest.slice(1).join(" ");
              parseModelRef(modelRef);
              registry = { ...registry, modelTiers: { ...registry.modelTiers, [name]: modelRef } };
              saveTiers(registry.modelTiers);
              await saveRegistry(ctx.storage, registry);
              await rebuild();
              text = `${name} model set to ${modelRef}. Rerun the session so agents reload with the new model.`;
              description = `Model tier ${name} updated`;
              changed = true;
            } else if (action === "update") {
              const targets = rest.length ? rest : registry.plugins.map((plugin) => plugin.name);
              if (!targets.length) throw new Error("no plugins installed to update");
              const updated: string[] = [];
              for (const name of targets) {
                const plugin = registry.plugins.find((item) => item.name === name);
                if (!plugin) throw new Error(`plugin ${name} is not installed`);
                const resolved = await resolveSource(plugin.source, true);
                const manifest = parseManifest(resolved.root);
                registry = upsert(registry, { ...plugin, root: resolved.root, commit: resolved.commit, manifestHash: manifestFingerprint(manifest, translate(resolved.root, manifest)) });
                updated.push(name);
              }
              await saveRegistry(ctx.storage, registry);
              await rebuild();
              text = `Updated ${updated.join(", ")}.`;
              description = "Plugins updated";
              changed = true;
            } else {
              text = USAGE;
              description = "cursor-plugin usage";
            }
          } catch (error) {
            text = `cursor-plugin ${action ?? ""} failed: ${String(error)}`;
            description = "cursor-plugin failed";
          }
          if (changed) {
            await reloadAll();
            await refreshHooks();
          }
          await deliver(ctx, input, text, description, echo);
        },
      });
      state.owned.commands = desired;
    });

    await ctx.mcp.transform((editor: any) => {
      const desired = new Set<string>();
      for (const item of state.loaded) {
        if (!item.installed.trusted) continue;
        for (const entry of item.translation.mcp) {
          const name = `${item.installed.name}-${entry.name}`;
          desired.add(name);
          if (editor.get(name) && !state.owned.mcp.has(name)) {
            state.skipped.push({ kind: "mcp", id: name, reason: "ID collision with an existing MCP server" });
            continue;
          }
          editor.set(name, entry.config as any);
        }
      }
      state.owned.mcp = desired;
    });

    await ctx.session.hook("context", (event: any) => {
      const names = state.loaded.map((item) => item.installed.name);
      const text = [adapterText(names), ...state.rules.map((rule) => rule.content)].join("\n\n");
      event.system.push({ type: "text", text });
      const pending = echo.take(event.sessionID);
      if (pending !== undefined) constrainEcho(event, pending);
    });

    async function refreshHooks(): Promise<void> {
      if (hookDispose) await hookDispose();
      const enabled = state.loaded.filter((item) => item.installed.trusted).flatMap((item) => item.translation.hooks);
      hookDispose = enabled.length ? await registerHooks(ctx, enabled) : undefined;
    }
    await refreshHooks();

    const configured = (ctx.options as any)?.sources;
    if (Array.isArray(configured) && configured.length) {
      for (const input of configured) {
        const source = typeof input === "string" ? parseSourceInput(input) : (input as PluginSource);
        if (registry.plugins.some((plugin) => plugin.name === source.name)) continue;
        try {
          const resolved = await resolveSource(source);
          const manifest = parseManifest(resolved.root);
          registry = upsert(registry, {
            name: manifest.name,
            source,
            root: resolved.root,
            commit: resolved.commit,
            manifestHash: manifestFingerprint(manifest, translate(resolved.root, manifest)),
            trusted: false,
          });
        } catch (error) {
          state.skipped.push({ kind: "source", id: String((input as any)?.value ?? input), reason: String(error) });
        }
      }
      await saveRegistry(ctx.storage, registry);
      await rebuild();
      await reloadAll();
      await refreshHooks();
    }

    return async () => {
      if (hookDispose) await hookDispose();
    };
  },
});
