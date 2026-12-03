# opencode-cursor-plugins

An OpenCode plugin that installs Cursor plugins as first-class OpenCode parts. It reads a Cursor plugin manifest at runtime and registers skills, agents, commands, MCP servers, always-on rules, and supported hooks. It does not copy skill files into your configuration and it does not edit the Cursor plugin repository.

## Install

After a tagged release is published, install the plugin from npm.

```
opencode plugin add opencode-cursor-plugins
```

For a local checkout, add the plugin directory to `~/.config/opencode/opencode.json`.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/Users/ashish/projects/opencode-cursor-plugins"]
}
```

You can install a plugin on first load with options.

```jsonc
{
  "plugins": [
    {
      "package": "/Users/ashish/projects/opencode-cursor-plugins",
      "options": { "sources": ["pstack"] }
    }
  ]
}
```

## Manage plugins

Use the `/cursor-plugin` command in a session.

```
/cursor-plugin add pstack
/cursor-plugin add cursor-team-kit
/cursor-plugin add git:github:cursor/plugins#main::path:pstack
/cursor-plugin add local:/path/to/a/cursor-plugin
/cursor-plugin list
/cursor-plugin update pstack
/cursor-plugin trust pstack
/cursor-plugin remove pstack
```

`add` accepts a marketplace name, a git source, or a local directory. Skills and agents register immediately. MCP servers and hooks run only after `trust`, because they can contact networks or execute shell commands. Registry state lives in plugin storage. Git checkouts live under `~/.local/share/opencode/cursor-plugins`.

Every action prints its result. Unknown actions print usage instead of the plugin list.

OpenCode V2 has no UI-only channel for command output. A synthetic message with `resume: false` stays pending in the inbox and is not shown until the next prompt. The plugin therefore posts results with `resume: true` and makes that turn a pure printer. It records the result, and its `context` hook strips every tool from the request for that one turn and adds a system instruction to reproduce the text and nothing else. Without tools the model cannot read files, run shell commands, or spawn agents, so it cannot turn the report into work.

The result is one short turn per command, and the reply is the report itself.

## Model tiers

Cursor agents carry model slugs such as `claude-opus-5-5-xhigh-fast`. The plugin maps each slug to one of three tiers and uses your OpenCode model for that tier.

```
/cursor-plugin models
/cursor-plugin model expert anthropic/claude-opus-5-5#xhigh
/cursor-plugin model daily anthropic/claude-sonnet-5-5#high
/cursor-plugin model cheap alibaba-token-plan/deepseek-v4-flash-0731
```

The aliases `high`, `medium`, and `low` also work. The defaults are shown above. Slugs with `xhigh`, `opus-5`, `gpt-6`, `o3`, `fable`, or `neon` map to expert. Slugs with `haiku`, `flash`, `mini`, `lite`, or `free` map to cheap. Other slugs map to daily. Change a tier and rerun the session so agents reload with the new model.

## Mapping

Cursor skills become OpenCode skills with the `skill` tool and `@name` mentions. Cursor agents become OpenCode subagents. Cursor commands become slash commands with `$ARGUMENTS` expansion. Cursor `mcp.json` entries become OpenCode MCP servers. Cursor rules with `alwaysApply: true` become an always-on instruction. Cursor rules with `globs` become active when a file in the workspace matches one of those globs. The match is computed when the plugin rebuilds, so a new matching file needs a reload, and the scan stops after 20,000 files. The workspace is not scanned at all when no rule uses globs. Cursor hooks with direct OpenCode equivalents are registered after trust. Cursor-only features such as Automations, Bugbot, cloud agent dashboards, Custom Modes, and `/loop` are reported as skipped.

For pstack, the plugin registers the three entry commands `poteto-mode`, `setup-pstack`, and `poteto-help`, and injects the pstack adapter. Mention `@poteto-mode` on later turns to keep the mode active, because OpenCode has no Custom Modes.

## Limits

Plugin variables are not mapped. Cursor command files have no sample in the Cursor marketplace repository, so that parser handles the common Markdown template form. Hook event fidelity is approximate because OpenCode and Cursor use different hook contracts.

## Release

Push a tag that starts with `v`, such as `v0.1.0`. The release workflow runs the check gate, publishes the package to npm with OIDC trusted publishing, and creates the GitHub release. No npm token is stored in GitHub. The trusted publisher must be configured on npmjs.com for this repository and `release.yml` with direct publish allowed. Publishing from `main` requires a tag, so an ordinary push to `main` only runs CI.

## Development

```
bun install
bun test
bunx tsc --noEmit
```
