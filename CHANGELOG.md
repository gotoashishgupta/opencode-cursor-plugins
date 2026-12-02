# Changelog

All notable changes to this project are documented in this file. The format follows Keep a Changelog.

## Unreleased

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
