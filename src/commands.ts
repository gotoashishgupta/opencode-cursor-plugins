import { entryCommands } from "./adapters.js";
import { MODEL_TIERS } from "./models.js";
import type { InstalledPlugin, ModelTierMap, SkippedItem, Translation } from "./types.js";

export const USAGE = [
  "Usage: /cursor-plugin <command>",
  "  list                                     List installed plugins",
  "  add <name|git:...|local:...>             Install a plugin",
  "  remove <name>                            Remove a plugin",
  "  trust <name>                             Enable MCP servers and hooks",
  "  update [name ...]                        Refresh one or all plugins",
  "  models                                   Show model tiers",
  "  model <tier> <provider/model#variant>    Set a model tier",
  "Tiers: expert, daily, cheap (aliases: high, medium, low).",
].join("\n");

const OPEN_TAG = "<cursor-plugin-output>";
const CLOSE_TAG = "</cursor-plugin-output>";

export interface PluginStatus {
  readonly installed: InstalledPlugin;
  readonly translation: Translation;
}

export interface CommandArgs {
  readonly action: string | undefined;
  readonly rest: readonly string[];
}

export function parseCommandArgs(text: string): CommandArgs {
  const args = text.replace(/^\/cursor-plugin\s*/, "").trim();
  const [action, ...rest] = args.split(/\s+/).filter(Boolean);
  return { action, rest };
}

export function commandNames(status: PluginStatus): string[] {
  return [
    ...new Set([
      ...status.translation.commands.map((command) => command.name),
      ...entryCommands(status.installed.name),
    ]),
  ];
}

export function renderReport(plugins: readonly PluginStatus[], skipped: readonly SkippedItem[], tiers: ModelTierMap): string {
  const tierText = MODEL_TIERS.map((tier) => `${tier}=${tiers[tier]}`).join(", ");
  const lines = [`Cursor plugin adapter. ${plugins.length} plugin(s) installed. Models: ${tierText}`];
  for (const item of plugins) {
    const translation = item.translation;
    lines.push(
      `- ${item.installed.name} ${item.installed.commit ?? ""}: ${translation.skills.length} skills, ${translation.agents.length} agents, ${commandNames(item).length} commands, ${translation.rules.length} rules, ${translation.mcp.length} MCP, ${translation.hooks.length} hooks. Trusted: ${item.installed.trusted}.`,
    );
  }
  for (const item of skipped) lines.push(`SKIPPED ${item.kind} ${item.id}: ${item.reason}`);
  return lines.join("\n");
}

export function modelTierText(tiers: ModelTierMap): string {
  return MODEL_TIERS.map((tier) => `${tier}: ${tiers[tier]}`).join("\n");
}

/**
 * OpenCode V2 has no UI-only channel: a synthetic message with resume false stays
 * pending in the inbox and is not shown until the next prompt, so a command result
 * has to go through a real agent turn. The plugin cannot stop that turn, but it can
 * strip its tools and instruct it to reproduce the text, which leaves the model
 * nothing to improvise.
 */
export function echoInstruction(text: string): string {
  return [
    "The most recent session message is output from the /cursor-plugin command.",
    "Your only job is to show it to the user. Call no tools. Add no title, summary, or commentary.",
    `Reply with exactly the text between ${OPEN_TAG} and ${CLOSE_TAG}:`,
    OPEN_TAG,
    text,
    CLOSE_TAG,
  ].join("\n");
}

export interface EchoQueue {
  queue(sessionID: string, text: string): void;
  take(sessionID: string): string | undefined;
}

/** Remembers command output until the model request that has to render it. */
export function createEchoQueue(): EchoQueue {
  const pending = new Map<string, string>();
  return {
    queue(sessionID, text) {
      pending.set(sessionID, text);
    },
    take(sessionID) {
      const text = pending.get(sessionID);
      if (text === undefined) return undefined;
      pending.delete(sessionID);
      return text;
    },
  };
}

export interface EchoRequest {
  readonly tools: Record<string, unknown>;
  readonly system: Array<{ readonly type: "text"; readonly text: string }>;
}

export function constrainEcho(event: EchoRequest, text: string): void {
  for (const name of Object.keys(event.tools)) delete event.tools[name];
  event.system.push({ type: "text", text: echoInstruction(text) });
}

export interface CommandInvocationRef {
  readonly sessionID: string;
  readonly delivery?: "steer" | "queue";
}

export interface EchoMessage {
  readonly sessionID: string;
  readonly delivery?: "steer" | "queue";
  readonly description: string;
  readonly text: string;
  readonly resume: boolean;
}

export interface DeliveryContext {
  readonly session: { synthetic(input: EchoMessage): Promise<unknown> };
}

export async function deliver(
  ctx: DeliveryContext,
  input: CommandInvocationRef,
  text: string,
  description: string,
  queue: EchoQueue,
): Promise<void> {
  queue.queue(input.sessionID, text);
  await ctx.session.synthetic({
    sessionID: input.sessionID,
    delivery: input.delivery,
    description,
    text,
    resume: true,
  });
}

