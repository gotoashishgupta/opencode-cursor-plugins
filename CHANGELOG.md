# Changelog

All notable changes to this project are documented in this file. The format follows Keep a Changelog.

## Unreleased

### Security

- Pin every GitHub Action to a full commit SHA, in both `ci.yml` and `release.yml`. A tag can be moved, so a mutable ref did not pin the code that ran.
- Install dependencies with `--ignore-scripts` in CI and release, so a package lifecycle script cannot run in the build. Verified with a clean install: `bun install --frozen-lockfile --ignore-scripts` installs all 265 packages and the check gate passes.
- Install a pinned npm version instead of `npm@latest`, so the publisher cannot change under the release.
- Resolve `git` and `bash` from fixed absolute paths instead of PATH, so a writable PATH entry cannot choose the binary the plugin runs.
- Run Cursor hooks with a fixed PATH of system directories only.

### Changed

- Read frontmatter keys by scanning for the first colon instead of matching a regular expression. The parser no longer depends on a backtracking pattern, and a value keeps any colons after the first.
- Run the coverage gate with Bun, so it spawns its own interpreter by absolute path.

## 0.1.3 - 2026-12-03

### Added

- Publish every release to GitHub Packages as `@gotoashishgupta/opencode-cursor-plugins` in addition to npm. The repository page lists GitHub Packages only, so a package published to npm alone leaves its Packages section empty. npm stays the install path, because the GitHub Packages mirror needs authentication to install.

## 0.1.2 - 2026-12-03

### Fixed

- `/cursor-plugin` output reaches the user instead of being lost or answered with unrelated work. OpenCode V2 has no UI-only message channel, so the report was posted as a synthetic message that started an agent turn with no task; the model improvised. The command now posts the plain report and its `context` hook makes that one turn a pure printer by removing every tool from the request and instructing the model to reproduce the text. Verified against the real command endpoint: the reply is byte-identical to the report and the turn makes zero tool calls.
- Each action reports its own result. `models` used to write model tiers into the same field `list` printed from, so a later `list` showed tiers instead of plugins, and a failed command poisoned every later reply.
- Unknown or incomplete actions print usage. `add`, `remove`, `trust`, `model`, and `update` reject a missing or unknown plugin name instead of silently doing nothing.
- The plugin list counts registered commands, including entry commands such as `poteto-mode`, instead of always reporting zero.
- Plugin setup no longer walks the whole workspace unless a rule with globs needs the file list. The scan is synchronous, so a home-directory workspace blocked the server for about 75 seconds per setup, which stalled the event stream, made the client restart the service, and interrupted running work. The scan is also capped at 20,000 files.

## 0.1.1 - 2026-12-02

### Added

- Tag-triggered release workflow that runs the check gate, publishes to npm with provenance, and creates a GitHub release.
- npm install instructions in the README.

### Fixed

- Scanning a project no longer fails the whole plugin when it meets a path it cannot read. A dangling symlink such as a skill link whose target was moved, a file deleted mid-scan, or an unreadable directory used to throw `ENOENT` or `EACCES` out of `walkFiles` and abort plugin setup, which disabled every skill, agent, command, rule, and MCP server the plugin provides. The scan now skips those entries.
- Manifest pattern expansion stats each candidate once instead of twice, removing the window where a path removed between the existence check and the directory check aborted plugin setup.

## 0.1.0 - 2026-12-18

### Added

- Install Cursor plugins from a marketplace name, git source, or local directory.
- Register Cursor skills, agents, commands, MCP servers, always-on rules, glob-attached rules, and supported hooks through the OpenCode plugin API.
- Three model tiers, expert, daily, and cheap, with commands to show and set the tier map.
- Trust gate for MCP servers and hooks.
- Commands to add, list, trust, update, and remove installed Cursor plugins.
- Apache 2.0 license, Bun test suite, typecheck, and coverage gate.
