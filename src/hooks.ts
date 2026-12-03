import { execFileSync } from "node:child_process";
import { firstExisting } from "./util.js";
import type { HookFile } from "./types.js";

type Ctx = any;

/** Fixed locations so a writable PATH entry cannot supply the shell binary. */
const BASH_PATHS = ["/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash"];

/** Hooks run with these directories only, so their commands resolve from system paths. */
const HOOK_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

function runHook(hook: HookFile, payload: Record<string, unknown>, projectDir: string): Record<string, unknown> {
  const env = {
    ...process.env,
    PATH: HOOK_PATH,
    CURSOR_PLUGIN_ROOT: hook.pluginRoot,
    CURSOR_PROJECT_DIR: projectDir,
  };
  const stdout = execFileSync(firstExisting(BASH_PATHS), ["-c", hook.command], {
    env,
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 5000,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const text = stdout.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function registerHooks(ctx: Ctx, hooks: readonly HookFile[]): Promise<() => Promise<void>> {
  const disposers: Array<() => Promise<void>> = [];
  const projectDir = ctx.location?.directory ?? process.cwd();

  const afterFileEdit = hooks.filter((hook) => hook.event === "afterFileEdit");
  if (afterFileEdit.length) {
    const registration = await ctx.tool.hook("execute.after", (event: any) => {
      const tool = String(event?.tool ?? "");
      if (!["edit", "write", "patch"].some((name) => tool.includes(name))) return;
      for (const hook of afterFileEdit) {
        try {
          runHook(hook, { file_path: String(event?.input?.path ?? ""), edits: [], conversation_id: String(event?.sessionID ?? "") }, projectDir);
        } catch {
          // A failing Cursor hook must not block the OpenCode tool.
        }
      }
    });
    disposers.push(() => registration.dispose());
  }

  const beforeShell = hooks.filter((hook) => hook.event === "beforeShellExecution");
  if (beforeShell.length) {
    const registration = await ctx.shell.hook("create.before", (event: any) => {
      for (const hook of beforeShell) {
        try {
          runHook(hook, { command: String(event?.command ?? ""), conversation_id: String(event?.sessionID ?? "") }, projectDir);
        } catch {
          // A failing Cursor hook must not block the shell.
        }
      }
    });
    disposers.push(() => registration.dispose());
  }

  const stopHooks = hooks.filter((hook) => hook.event === "stop");
  if (stopHooks.length) {
    const controller = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.idle"], signal: controller.signal })) {
          const sessionID = String((event as any)?.sessionID ?? "");
          if (!sessionID) continue;
          for (const hook of stopHooks) {
            const loopCount = Number((event as any)?.loop_count ?? 0);
            if (hook.loopLimit && loopCount >= hook.loopLimit) continue;
            try {
              const output = runHook(hook, { status: "completed", loop_count: loopCount, conversation_id: sessionID }, projectDir);
              const followup = typeof output.followup_message === "string" ? output.followup_message : undefined;
              if (followup) await ctx.session.prompt({ sessionID, text: followup });
            } catch {
              // Ignore failed hooks.
            }
          }
        }
      } catch {
        // Event subscription is optional for this plugin.
      }
    })();
    disposers.push(async () => controller.abort());
  }

  return async () => {
    for (const dispose of disposers) await dispose();
  };
}
