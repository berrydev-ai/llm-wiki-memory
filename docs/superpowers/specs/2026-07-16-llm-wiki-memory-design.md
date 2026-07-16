# LLM Wiki Memory Plugin Design

## Goal

Build an installable Claude Code plugin that captures durable session knowledge into an existing LLM Wiki project. The plugin is installed once at user scope, but captures only repositories the user explicitly enables.

## Chosen approach

Use a user-scoped Claude Code plugin with local, per-repository mappings stored in Claude's persistent plugin data directory. The plugin uses `PreCompact` and `SessionEnd` hooks for capture and `SessionStart` for bounded retrieval.

This approach was selected over:

- Copying hooks into every repository, which makes upgrades and settings merges repetitive.
- Adding absolute hook commands to `~/.claude/settings.json`, which makes paths machine-specific and distribution difficult.

## Runtime and packaging

- Runtime: Node.js 20 or newer.
- Module format: native ECMAScript modules.
- Runtime dependencies: none.
- Tests: Node's built-in test runner.
- Plugin manifest: `.claude-plugin/plugin.json`.
- Plugin hooks: `hooks/hooks.json`.
- Marketplace: `.claude-plugin/marketplace.json` in the same repository.
- License: MIT, copyright BerryDev AI.

## Public seams

### Command-line interface

`llm-wiki-memory enable --wiki-root <absolute-path>` enables the current repository. Optional arguments set the source namespace and LLM Wiki project ID.

`llm-wiki-memory disable` removes the current repository mapping.

`llm-wiki-memory status` reports whether the current repository is enabled without exposing secrets or captured text.

All commands accept `--cwd <path>` for deterministic use in hooks and tests.

### Capture hook

The capture command accepts Claude hook JSON on standard input. It:

1. Resolves the current repository identity.
2. Exits successfully if the repository is not enabled.
3. Reads only transcript bytes after the stored per-session cursor.
4. Keeps user and assistant text while dropping tool calls and tool results.
5. Redacts credential-like values.
6. Writes one immutable Markdown source through a temporary file and atomic rename.
7. Advances the cursor even when a transcript segment contains no durable text.

### SessionStart hook

The session-start command searches the mapped LLM Wiki project only when all retrieval settings are present and the local API is reachable. It returns at most 6,000 characters through Claude's `additionalContext` hook field.

If the app, token, project ID, or API is unavailable, the command exits successfully without context.

### Filesystem safety

Every generated source must resolve beneath:

```text
<wiki-root>/raw/sources/claude-code/<source-key>/
```

The plugin rejects relative Wiki roots, missing `raw/sources` directories, traversal segments, and resolved output paths outside the configured source directory.

## Repository identity

Git repositories are keyed by a normalized `remote.origin.url`. GitHub SSH and HTTPS forms normalize to the same key, such as `github.com/berrydev-ai/example`.

This makes linked worktrees and separate clones of the same remote share one mapping. Repositories without a remote fall back to their canonical Git top-level path. Non-Git directories use their canonical working path.

The default source key is the normalized repository key converted to safe path segments.

## Persistent data

`${CLAUDE_PLUGIN_DATA}` contains:

```text
config.json
cursors/<session-hash>.json
```

`config.json` has version `1` and a `repositories` object keyed by repository identity. Each mapping stores:

- `wikiRoot`: absolute LLM Wiki project path.
- `sourceKey`: safe namespace used under `raw/sources/claude-code`.
- `wikiProjectId`: optional project ID for SessionStart retrieval.
- `apiBase`: local API base, defaulting to `http://127.0.0.1:19828`.

API tokens are never stored in project or plugin configuration. Retrieval reads `LLM_WIKI_API_TOKEN` from the process environment. The project does not use `.env` files.

## Transcript source format

Each captured file uses this path shape:

```text
raw/sources/claude-code/<source-key>/<YYYY-MM-DD>/
  <session-id>-<start-byte>-<end-byte>-<content-hash>.md
```

The filename excludes the hook event so concurrent hooks that see the same byte range converge on the same file.

Frontmatter records the repository key, source key, session ID, hook event, capture time, byte range, and content hash. The body groups retained text under `User` and `Assistant` headings.

The plugin never writes directly into `wiki/`.

## Redaction

Before any captured text is written, redact:

- Private-key blocks.
- Authorization bearer values.
- Values assigned to names containing `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, or `CREDENTIAL`.
- Common hosted-service token shapes.
- Passwords embedded in connection URLs.

Tool calls and tool results are excluded before redaction. This avoids persisting routine shell output and file contents.

## Error behavior

- Disabled repository: exit code `0`, no transcript read, no output.
- Missing or invalid enable arguments: exit code `2`, concise error on standard error.
- Invalid Wiki root: exit code `2`, no configuration change.
- Malformed transcript lines: skip the line and continue.
- Partial final JSONL line: do not advance past it; process it on the next hook.
- LLM Wiki API unavailable: SessionStart exits `0` without context.
- Atomic write failure: do not advance the cursor; exit nonzero.

## Testing strategy

Tests exercise public functions and command seams with real temporary directories and Git repositories. They do not inspect private implementation state beyond documented files.

Required behavior coverage:

- SSH and HTTPS remotes produce the same repository identity.
- Worktrees resolve to the same remote-based identity.
- Enable, status, and disable persist the expected mapping.
- Disabled capture does not open the transcript.
- Capture reads only complete new JSONL records.
- Repeated capture of the same byte range creates one source.
- Tool content is excluded and credential-like text is redacted.
- Output path traversal is rejected.
- SessionStart returns bounded context and fails open on connection errors.
- Plugin and marketplace JSON pass Claude's validator when the local CLI supports it.

## Out of scope for the first release

- Calling a second model to pre-summarize transcripts.
- Uploading sources through an LLM Wiki API endpoint.
- Background ingestion when the desktop app is closed.
- Team-shared repository mappings.
- Windows-specific shell wrappers.
- Automatically editing global Claude settings or installing the plugin.

## Acceptance criteria

- One user-scope plugin installation can serve any local repository.
- A repository produces no capture until explicitly enabled.
- `PreCompact` followed by `SessionEnd` produces non-overlapping source segments.
- Captured files remain inside the mapped LLM Wiki source tree.
- Claude sessions continue normally when LLM Wiki is unavailable.
- The full automated test suite and build checks pass without runtime dependencies.
