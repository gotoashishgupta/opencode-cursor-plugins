# Changelog

All notable changes to this project are documented in this file. The format follows Keep a Changelog.

## Unreleased

### Added

- Tag-triggered release workflow that runs the check gate, publishes to npm with provenance, and creates a GitHub release.
- npm install instructions in the README.

## 0.1.0 - 2026-12-18

### Added

- Install Cursor plugins from a marketplace name, git source, or local directory.
- Register Cursor skills, agents, commands, MCP servers, always-on rules, glob-attached rules, and supported hooks through the OpenCode plugin API.
- Three model tiers, expert, daily, and cheap, with commands to show and set the tier map.
- Trust gate for MCP servers and hooks.
- Commands to add, list, trust, update, and remove installed Cursor plugins.
- Apache 2.0 license, Bun test suite, typecheck, and coverage gate.
