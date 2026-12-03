import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  USAGE,
  commandNames,
  constrainEcho,
  createEchoQueue,
  deliver,
  echoInstruction,
  modelTierText,
  parseCommandArgs,
  renderReport,
} from "../src/commands.js";
import { DEFAULT_MODEL_TIERS } from "../src/models.js";
import { translate } from "../src/translate.js";
import { parseManifest } from "../src/manifest.js";
import type { InstalledPlugin } from "../src/types.js";

const DEMO = join(import.meta.dir, "fixtures", "demo");

describe("command parsing", () => {
  test("parses args with or without the slash prefix", () => {
    expect(parseCommandArgs("/cursor-plugin list")).toEqual({ action: "list", rest: [] });
    expect(parseCommandArgs("  models  ")).toEqual({ action: "models", rest: [] });
    expect(parseCommandArgs("")).toEqual({ action: undefined, rest: [] });
    expect(parseCommandArgs("/cursor-plugin add git:github:cursor/plugins#main::path:pstack")).toEqual({
      action: "add",
      rest: ["git:github:cursor/plugins#main::path:pstack"],
    });
  });
});

describe("command reporting", () => {
  test("counts entry commands once alongside translated commands", () => {
    const manifest = parseManifest(DEMO);
    const installed: InstalledPlugin = {
      name: "pstack",
      source: { kind: "local", value: DEMO },
      root: DEMO,
      manifestHash: "x",
      trusted: false,
    };
    const status = { installed, translation: translate(DEMO, manifest) };
    expect(commandNames(status)).toEqual(["demo-command", "poteto-mode", "setup-pstack", "poteto-help"]);
    expect(commandNames({ installed: { ...installed, name: "demo" }, translation: status.translation })).toEqual(["demo-command"]);
  });

  test("renders the plugin list without mixing in the model tier format", () => {
    const installed: InstalledPlugin = {
      name: "demo",
      source: { kind: "local", value: DEMO },
      root: DEMO,
      commit: "abc123",
      manifestHash: "x",
      trusted: true,
    };
    const status = { installed, translation: translate(DEMO, parseManifest(DEMO)) };
    const report = renderReport([status], [{ kind: "hook", id: "demo", reason: "untrusted" }], DEFAULT_MODEL_TIERS);
    expect(report).toContain("1 plugin(s) installed");
    expect(report).toContain("- demo abc123: 1 skills, 1 agents, 1 commands, 2 rules, 1 MCP, 1 hooks. Trusted: true.");
    expect(report).toContain("SKIPPED hook demo: untrusted");
    expect(report).toContain("expert=anthropic/claude-opus-5-5#xhigh");
    expect(report).not.toContain("expert: anthropic");
    expect(modelTierText(DEFAULT_MODEL_TIERS)).toContain("expert: anthropic/claude-opus-5-5#xhigh");
    expect(USAGE).toContain("/cursor-plugin <command>");
  });
});

describe("command output delivery", () => {
  test("the echo instruction carries the text and forbids other work", () => {
    const instruction = echoInstruction("line one\nline two");
    expect(instruction).toContain("<cursor-plugin-output>\nline one\nline two\n</cursor-plugin-output>");
    expect(instruction).toContain("Call no tools");
  });

  test("a pending result is handed out once", () => {
    const queue = createEchoQueue();
    expect(queue.take("ses_a")).toBeUndefined();
    queue.queue("ses_a", "report");
    expect(queue.take("ses_a")).toBe("report");
    expect(queue.take("ses_a")).toBeUndefined();
  });

  test("the echo request loses every tool so the turn cannot run work", () => {
    const event = {
      tools: { read: {}, shell: {}, task: {} },
      system: [{ type: "text" as const, text: "base" }],
    };
    constrainEcho(event, "plugin report");
    expect(Object.keys(event.tools)).toEqual([]);
    expect(event.system).toHaveLength(2);
    expect(event.system[1]!.text).toContain("plugin report");
  });

  test("resumes the session with the plain report and queues the echo", async () => {
    const calls: any[] = [];
    const ctx = { session: { synthetic: async (input: any) => (calls.push(input), undefined) } };
    const queue = createEchoQueue();
    await deliver(ctx, { sessionID: "ses_test", delivery: "queue" }, "plugin list", "Installed Cursor plugins", queue);

    expect(calls).toHaveLength(1);
    expect(calls[0].sessionID).toBe("ses_test");
    expect(calls[0].delivery).toBe("queue");
    expect(calls[0].description).toBe("Installed Cursor plugins");
    expect(calls[0].resume).toBe(true);
    expect(calls[0].text).toBe("plugin list");
    expect(queue.take("ses_test")).toBe("plugin list");
  });
});
