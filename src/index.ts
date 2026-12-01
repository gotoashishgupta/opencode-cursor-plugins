import { relative } from "node:path";
import { Plugin, Agent, Skill } from "@opencode/plugin";
import { parseManifest } from "./manifest.js";
import { resolveSource, clearCache } from "./sources.js";
import { translate, manifestFingerprint } from "./translate.js";
import { loadRegistry, saveRegistry, upsert, remove } from "./registry.js";
import { registerHooks } from "./hooks.js";
import { adapterText, entryCommands } from "./adapters.js";
import { tierForCursorModel, isModelTier, parseModelRef, MODEL_TIERS, loadTiers, saveTiers } from "./models.js";
import { walkFiles } from "./util.js";
import { selectRules, type RuleForContext } from "./rules.js";
import type { AgentFile, CursorManifest, InstalledPlugin, PluginSource, Registry, SkippedItem, Translation } from "./types.js";

type Ctx = any;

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
  report: string;
}

function parseSourceInput(input: string): PluginSource {
  const value = input.trim();
  if (value.startsWith("local:")) return { kind: "local", value: value.slice(6) };
  if (value.startsWith("git:")) return { kind: "git", value: value.slice(4) };
  const name = value.replace(/^cursor:/, "");
  return { kind: "marketplace", value: "cursor", name };
}

function renderReport(state: State, registry: Registry): string {
  const tiers = MODEL_TIERS.map((tier) => `${tier}=${registry.modelTiers[tier]}`).join(", ");
  const lines = [`Cursor plugin adapter. ${registry.plugins.length} plugin(s) installed. Models: ${tiers}`];
  for (const item of state.loaded) {
    const t = item.translation;
    lines.push(`- ${item.installed.name} ${item.installed.commit ?? ""}: ${t.skills.length} skills, ${t.agents.length} agents, ${t.commands.length} commands, ${t.rules.length} rules, ${t.mcp.length} MCP, ${t.hooks.length} hooks. Trusted: ${item.installed.trusted}.`);
  }
  for (const skip of state.skipped) lines.push(`SKIPPED ${skip.kind} ${skip.id}: ${skip.reason}`);
  return lines.join("\n");
}

export default Plugin.define({
  id: "cursor-plugins",
  async setup(ctx: Ctx) {
    let registry = await loadRegistry(ctx.storage);
    registry = { ...registry, modelTiers: loadTiers() };
    const state: State = { loaded: [], skipped: [], owned: { skills: new Set(), agents: new Set(), commands: new Set(), mcp: new Set() }, rules: [], report: "" };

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
      const files = walkFiles(workspace).map((file) => relative(workspace, file).replace(/\\/g, "/"));
      const rules = selectRules(
        loaded.map((item) => ({ name: item.installed.name, root: item.installed.root, rules: item.translation.rules })),
        files,
      );
      state.loaded = loaded;
      state.skipped = [...skipped, ...rules.skipped];
      state.rules = rules.active;
      state.report = renderReport(state, registry);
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
      for (const item of state.loaded) {
        const names = new Set([...item.translation.commands.map((command) => command.name), ...entryCommands(item.installed.name)]);
        for (const name of names) {
          const command = item.translation.commands.find((entry) => entry.name === name);
          const template = command?.template ?? `Load the ${name} skill with the skill tool, then follow it for $ARGUMENTS`;
          desired.add(name);
          editor.add({
            name,
            description: command?.description ?? `Run the ${name} pstack skill`,
            execute: async (input: any) => {
              const text = String(input?.prompt?.text ?? "");
              const args = text.replace(new RegExp(`^/${name}\\s*`), "").trim();
              const expanded = template
                .replace(/\$ARGUMENTS/g, args)
                .replace(/\$(\d+)/g, (_, index: string) => args.split(/\s+/)[Number(index) - 1] ?? "");
              await ctx.session.prompt({ ...input.prompt, sessionID: input.sessionID, text: expanded, delivery: input.delivery });
            },
          });
        }
      }
      desired.add("cursor-plugin");
      editor.add({
        name: "cursor-plugin",
        description: "Manage Cursor plugins installed in OpenCode",
        execute: async (input: any) => {
          const args = String(input?.prompt?.text ?? "").replace(/^\/cursor-plugin\s*/, "").trim();
          const [action, ...rest] = args.split(/\s+/);
          try {
            if (action === "add" && rest.length) {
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
            } else if (action === "remove" && rest.length) {
              const name = rest[0]!;
              registry = remove(registry, name);
              clearCache(name);
              await saveRegistry(ctx.storage, registry);
              await rebuild();
            } else if (action === "trust" && rest.length) {
              registry = { version: 1, plugins: registry.plugins.map((plugin) => plugin.name === rest[0] ? { ...plugin, trusted: true } : plugin), modelTiers: registry.modelTiers };
              await saveRegistry(ctx.storage, registry);
              await rebuild();
            } else if (action === "models") {
              state.report = MODEL_TIERS.map((tier) => `${tier}: ${registry.modelTiers[tier]}`).join("\n");
            } else if (action === "model" && rest.length >= 2) {
              const aliases: Record<string, string> = { high: "expert", medium: "daily", low: "cheap" };
              const name = aliases[rest[0]!] ?? rest[0]!;
              if (!isModelTier(name)) throw new Error(`unknown tier ${rest[0]}. Use expert, daily, or cheap.`);
              const ref = rest.slice(1).join(" ");
              parseModelRef(ref);
              registry = { version: 1, plugins: registry.plugins, modelTiers: { ...registry.modelTiers, [name]: ref } };
              saveTiers(registry.modelTiers);
              await saveRegistry(ctx.storage, registry);
              await rebuild();
            } else if (action === "update") {
              const targets = rest.length ? rest : registry.plugins.map((plugin) => plugin.name);
              for (const name of targets) {
                const plugin = registry.plugins.find((item) => item.name === name);
                if (!plugin) continue;
                const resolved = await resolveSource(plugin.source, true);
                const manifest = parseManifest(resolved.root);
                registry = upsert(registry, { ...plugin, root: resolved.root, commit: resolved.commit, manifestHash: manifestFingerprint(manifest, translate(resolved.root, manifest)) });
              }
              await saveRegistry(ctx.storage, registry);
              await rebuild();
            }
            await reloadAll();
            await refreshHooks();
          } catch (error) {
            state.report = `cursor-plugin ${action ?? ""} failed: ${String(error)}`;
          }
          await ctx.session.synthetic({ sessionID: input.sessionID, text: state.report });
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
