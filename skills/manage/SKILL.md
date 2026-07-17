---
name: manage
description: Enable, inspect, or disable LLM Wiki memory capture for the current repository.
argument-hint: "<enable|status|disable> [options]"
allowed-tools: Bash
---

# Manage LLM Wiki memory

Use this skill only to manage the current repository's local mapping. Never
enable a repository unless the user explicitly requests it.

## Commands

- `enable --wiki-root <absolute-path>` requires an existing LLM Wiki project
  whose `raw/sources` directory already exists. It also accepts
  `--source-key <safe-path>`, `--wiki-project-id <id>`, and `--api-base <url>`.
- `status` reports the current mapping without reading captured content or
  exposing an API token.
- `disable` stops future capture. It does not delete sources already written to
  LLM Wiki.

## Execution

1. Parse `$ARGUMENTS`. Accept only the command and options listed above.
2. Keep every user-supplied path or value as one quoted shell argument. Do not
   evaluate shell syntax contained in an argument.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/bin/llm-wiki-memory.mjs"` with the parsed
   arguments and `--cwd "$PWD"`.
4. Return the command's concise output. If it fails, return the error without
   changing any files manually.

The command stores mappings and cursors only under `${CLAUDE_PLUGIN_DATA}`. It
does not read `.env` files, and it never stores `LLM_WIKI_API_TOKEN`.
