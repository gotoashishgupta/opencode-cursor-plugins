export const GENERIC_ADAPTER = `Cursor plugins use Cursor tool names. In OpenCode, use these names.
Task means the subagent tool with the agent ID that the plugin names.
AskQuestion means question. Ask in plain text when no interactive question client exists.
A todolist means todowrite. Keep the list in the reply when that tool is absent.
Grep and Glob mean grep and glob.
readonly: true means subagent permissions that deny edit, write, and patch.
environment: cloud means a worktree. OpenCode has no cloud agent machine.
run_in_background: true is the normal OpenCode subagent mode.
resume means another subagent call with the sessionID and the earlier report.
Cursor model slugs mean provider/model. Omit the model when no matching provider exists.
.cursor/skills means skills that this plugin registers.
.cursor/rules/*.mdc with alwaysApply true means the always-on instruction that this plugin injects.
Cursor Automations, Bugbot, cloud agent dashboards, Custom Modes, and /loop have no OpenCode equivalent. Skip a step that needs one with this line: Skipped in OpenCode: <step>. <reason>. Then continue.`;

export const ENTRY_COMMANDS: Record<string, readonly string[]> = {
  pstack: ["poteto-mode", "setup-pstack", "poteto-help"],
};

export const PSTACK_ADAPTER = `pstack is built around /poteto-mode. In OpenCode, load a skill with the skill tool and its exact ID. To keep poteto-mode active across turns, ask the user to mention @poteto-mode. OpenCode has no Custom Modes. pstack model role lines live in ~/.config/opencode/pstack-models.md. The three entry commands are registered by the Cursor plugin adapter.`;

export function adapterText(plugins: readonly string[]): string {
  const parts = [GENERIC_ADAPTER];
  for (const name of plugins) {
    if (name === "pstack") parts.push(PSTACK_ADAPTER);
  }
  return parts.join("\n\n");
}

export function entryCommands(name: string): readonly string[] {
  return ENTRY_COMMANDS[name] ?? [];
}
