# LLM Wiki Memory for Claude Code

Install this Claude Code plugin once at user scope, then opt in only the
repositories whose session memory you want written to LLM Wiki.

## Requirements

- Claude Code with plugin marketplace support.
- Node.js 20 or newer.
- An existing LLM Wiki project with a `raw/sources` directory.
- The LLM Wiki desktop app running only when SessionStart retrieval is wanted.

## Install

After this repository is published at `berrydev-ai/llm-wiki-memory`, run:

```text
claude plugin marketplace add berrydev-ai/llm-wiki-memory
claude plugin install llm-wiki-memory@berrydev-ai --scope user
```

User scope makes the plugin available in every repository. It does not enable
capture in any repository.

## Enable one repository

Open Claude Code in the repository you want to connect. Run this skill command,
replacing the angle-bracketed values with your real LLM Wiki values:

```text
/llm-wiki-memory:manage enable --wiki-root <absolute-llm-wiki-project-path> [--wiki-project-id <project-id>] [--api-base <url>]
```

`--wiki-project-id` is optional and enables SessionStart retrieval. `--api-base`
defaults to `http://127.0.0.1:19828`. `--source-key <safe-path>` is also
optional; by default, the normalized Git remote identifies the source.

Check or remove the current repository mapping with:

```text
/llm-wiki-memory:manage status
/llm-wiki-memory:manage disable
```

Disable stops future capture. It does not delete source files that were already
written to LLM Wiki.

## How it works

- `PreCompact` and `SessionEnd` hooks write only unread user and assistant text
  to immutable Markdown files beneath
  `raw/sources/claude-code/<source-key>/<date>/`.
- Tool calls and tool results are dropped before capture.
- A per-session byte cursor prevents repeated segments.
- `SessionStart` asks the mapped LLM Wiki project for at most 6,000 characters
  of context after startup, resume, clear, or compact. Missing settings, a
  stopped app, or an API error produces no context and does not block Claude
  Code.
- Repository mappings and cursors live in `${CLAUDE_PLUGIN_DATA}`, so upgrades
  do not erase them.
- Captures for one session use a short cross-process lock, so overlapping hooks
  cannot write overlapping byte ranges or move the cursor backward.

`SessionEnd` uses Claude Code's default hook budget, which is about 1.5 seconds.
If unusually large transcripts need more time, set
`CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` to a larger millisecond budget in the
environment that launches Claude Code. A failed write does not advance the
cursor, so the next capture can safely retry the same unread range.

## Hook logging

Every hook run appends its request and response to a log file, so you can watch
what Claude Code sends the plugin and what the plugin answers:

```text
tail -f "${CLAUDE_PLUGIN_DATA}/logs/hook.log"
```

Two environment variables control it, set in the environment that launches
Claude Code:

- `LLM_WIKI_MEMORY_LOG_LEVEL` picks the verbosity: `silent`, `error`, `warn`,
  `info` (default), or `debug`. Each level includes the ones before it.
  - `error`: only failures that make the hook exit nonzero.
  - `warn`: fail-open conditions, such as SessionStart retrieval errors that
    Claude Code never sees.
  - `info`: one request line and one response summary line per hook run.
  - `debug`: adds the full request JSON and the full SessionStart response
    payload, including the retrieved wiki context.
- `LLM_WIKI_MEMORY_LOG_FILE` moves the log somewhere else. Without it, logs go
  to `${CLAUDE_PLUGIN_DATA}/logs/hook.log`.

Captured conversation text is never written to the log at any level; capture
entries record only status, byte cursors, and file paths. A logging failure
never blocks a hook.

## Privacy and tokens

- Capture is off until you explicitly enable the current repository.
- Redaction removes common token, password, credential, connection URL, and
  private-key forms. Redaction is a safety net, not a guarantee; review what is
  captured before sharing the Wiki project.
- LLM Wiki may send captured source content to the model provider configured in
  LLM Wiki during ingestion. That provider's privacy terms apply.
- Retrieval reads `LLM_WIKI_API_TOKEN` only from the hook process environment.
  The token is never written to plugin configuration, project files, or source
  documents.
- This plugin does not read `.env` files. Set the token in the environment that
  launches Claude Code if you want SessionStart retrieval.
- `status` shows mapping metadata only. It never prints a token or captured
  conversation text.

## Local verification

From a source checkout:

```text
npm test
npm run check
claude plugin validate --strict .
```

The project has no runtime dependencies. It does not edit global Claude
settings or install itself.
