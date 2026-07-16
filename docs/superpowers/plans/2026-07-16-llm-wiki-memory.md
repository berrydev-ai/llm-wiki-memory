# LLM Wiki Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a dependency-free Claude Code plugin that captures explicitly enabled repository sessions into LLM Wiki and retrieves bounded context at session start.

**Architecture:** A Node.js command-line program and hook entrypoint share focused modules for repository identity, persisted mappings, transcript parsing, redaction, source writing, and retrieval. Claude plugin hooks call the entrypoint through `${CLAUDE_PLUGIN_ROOT}`, while cursors and mappings live under `${CLAUDE_PLUGIN_DATA}`.

**Tech Stack:** Node.js 20+, ECMAScript modules, Node test runner, Claude Code plugin and marketplace JSON.

## Global Constraints

- No runtime dependencies.
- Use functional modules instead of classes.
- Add JSDoc to every exported function.
- Write and run one failing behavior test before its implementation.
- Do not read or create `.env` files.
- Do not store LLM Wiki API tokens in configuration.
- Do not write outside `<wiki-root>/raw/sources/claude-code`.
- Do not capture repositories without an explicit persisted mapping.

## File map

- `package.json`: package metadata and test/check scripts.
- `bin/llm-wiki-memory.mjs`: human command-line entrypoint.
- `src/repository.mjs`: repository identity and safe source-key derivation.
- `src/config.mjs`: versioned mapping persistence and enable/disable/status operations.
- `src/transcript.mjs`: cursor-aware JSONL delta reading and user/assistant text extraction.
- `src/redaction.mjs`: deterministic credential redaction.
- `src/source.mjs`: safe source paths, Markdown rendering, and atomic writes.
- `src/capture.mjs`: disabled-first capture orchestration and cursor persistence.
- `src/retrieval.mjs`: bounded LLM Wiki search retrieval.
- `src/hook.mjs`: Claude hook standard-input and standard-output adapter.
- `test/*.test.mjs`: public behavior tests using real temporary files, Git repositories, and an HTTP server.
- `.claude-plugin/plugin.json`: Claude plugin metadata.
- `.claude-plugin/marketplace.json`: one-repository marketplace metadata.
- `hooks/hooks.json`: SessionStart, PreCompact, and SessionEnd registrations.
- `skills/manage/SKILL.md`: agent instructions for explicit enable, disable, and status operations.
- `README.md`: installation, configuration, security, and verification instructions.
- `LICENSE`: MIT license.

---

### Task 1: Repository identity and explicit mapping CLI

**Files:**

- Create: `package.json`
- Create: `src/repository.mjs`
- Create: `src/config.mjs`
- Create: `bin/llm-wiki-memory.mjs`
- Test: `test/repository.test.mjs`
- Test: `test/cli.test.mjs`

**Interfaces:**

- Produces: `normalizeRemote(remote: string): string | null`
- Produces: `resolveRepository(cwd: string): Promise<{ key: string, root: string, sourceKey: string }>`
- Produces: `loadConfig(dataDir: string): Promise<Config>`
- Produces: `enableRepository(options): Promise<RepositoryMapping>`
- Produces: `disableRepository(options): Promise<boolean>`
- Produces: `getRepositoryStatus(options): Promise<RepositoryStatus>`

- [ ] **Step 1: Add package metadata and a failing remote-normalization test**

```js
test('SSH and HTTPS GitHub remotes share one repository key', () => {
  assert.equal(normalizeRemote('git@github.com:berrydev-ai/example.git'), 'github.com/berrydev-ai/example');
  assert.equal(normalizeRemote('https://github.com/berrydev-ai/example.git'), 'github.com/berrydev-ai/example');
});
```

- [ ] **Step 2: Run the focused test and verify the missing-module failure**

Run: `node --test test/repository.test.mjs`

Expected: FAIL because `src/repository.mjs` does not exist.

- [ ] **Step 3: Implement remote normalization and real Git repository resolution**

Use `git -C <cwd> rev-parse --show-toplevel` and `git -C <root> config --get remote.origin.url`. Normalize SCP-style and URL-style remotes; otherwise fall back to the canonical repository path.

- [ ] **Step 4: Run the repository test and verify it passes**

Run: `node --test test/repository.test.mjs`

Expected: PASS with no warnings.

- [ ] **Step 5: Add a failing CLI enable/status/disable test**

The test creates a real temporary Git repository and an existing `<wiki>/raw/sources` directory, runs the public executable with `CLAUDE_PLUGIN_DATA` set to a temporary directory, and asserts exact human-readable status output.

- [ ] **Step 6: Run the CLI test and verify the command is missing**

Run: `node --test test/cli.test.mjs`

Expected: FAIL because the CLI and config module do not exist.

- [ ] **Step 7: Implement versioned atomic config persistence and CLI commands**

Use `node:util` `parseArgs`. Reject non-absolute Wiki roots and roots without `raw/sources`. Persist with a sibling temporary file followed by rename. Resolve the repository before reading or changing mappings.

- [ ] **Step 8: Run both task tests**

Run: `node --test test/repository.test.mjs test/cli.test.mjs`

Expected: all tests PASS.

- [ ] **Step 9: Commit the task**

```bash
git add package.json bin/llm-wiki-memory.mjs src/repository.mjs src/config.mjs test/repository.test.mjs test/cli.test.mjs
git commit -m "feat: add explicit repository mappings"
```

### Task 2: Incremental transcript parsing and secret redaction

**Files:**

- Create: `src/transcript.mjs`
- Create: `src/redaction.mjs`
- Test: `test/transcript.test.mjs`
- Test: `test/redaction.test.mjs`

**Interfaces:**

- Produces: `readTranscriptDelta(path: string, offset: number): Promise<{ lines: string[], nextOffset: number }>`
- Produces: `extractConversation(lines: string[]): Array<{ role: 'user' | 'assistant', text: string }>`
- Produces: `redactSecrets(text: string): string`

- [ ] **Step 1: Add a failing partial-line cursor test**

Write two complete JSONL records and one incomplete record. Assert that only the complete records are returned and `nextOffset` stops at the last newline.

- [ ] **Step 2: Run and verify the transcript test fails for the missing module**

Run: `node --test test/transcript.test.mjs`

Expected: FAIL because `src/transcript.mjs` does not exist.

- [ ] **Step 3: Implement byte-offset delta reading and text-only extraction**

Read from the supplied byte offset, split only on complete newline boundaries, parse JSON defensively, keep `message.role` user/assistant values, keep string content and `type: "text"` blocks, and drop tool blocks.

- [ ] **Step 4: Run and verify the transcript test passes**

Run: `node --test test/transcript.test.mjs`

Expected: PASS.

- [ ] **Step 5: Add failing redaction tests**

Assert that bearer values, private-key bodies, credential assignments, hosted-service token shapes, and URL passwords become `[REDACTED]` while ordinary technical text remains unchanged.

- [ ] **Step 6: Run and verify the redaction tests fail**

Run: `node --test test/redaction.test.mjs`

Expected: FAIL because `src/redaction.mjs` does not exist.

- [ ] **Step 7: Implement ordered deterministic redaction rules**

Apply block patterns before line patterns. Preserve labels such as `Authorization: Bearer` and replace only sensitive values where possible.

- [ ] **Step 8: Run task tests**

Run: `node --test test/transcript.test.mjs test/redaction.test.mjs`

Expected: all tests PASS.

- [ ] **Step 9: Commit the task**

```bash
git add src/transcript.mjs src/redaction.mjs test/transcript.test.mjs test/redaction.test.mjs
git commit -m "feat: parse and redact transcript deltas"
```

### Task 3: Safe immutable capture and cursor deduplication

**Files:**

- Create: `src/source.mjs`
- Create: `src/capture.mjs`
- Test: `test/source.test.mjs`
- Test: `test/capture.test.mjs`

**Interfaces:**

- Consumes: `resolveRepository`, `loadConfig`, `readTranscriptDelta`, `extractConversation`, `redactSecrets`
- Produces: `resolveSourceDirectory(mapping, date): string`
- Produces: `renderSourceDocument(input): string`
- Produces: `writeSourceAtomically(input): Promise<string>`
- Produces: `captureSession(input): Promise<CaptureResult>`

- [ ] **Step 1: Add a failing path-containment test**

Assert that a safe source key resolves inside `raw/sources/claude-code`, while `../outside` and absolute source keys are rejected.

- [ ] **Step 2: Run and verify the source test fails**

Run: `node --test test/source.test.mjs`

Expected: FAIL because `src/source.mjs` does not exist.

- [ ] **Step 3: Implement safe path resolution, Markdown rendering, and atomic rename**

Resolve and compare paths with a trailing separator, create only directories beneath the accepted source base, write `<filename>.tmp`, then rename to the final `.md` name.

- [ ] **Step 4: Run and verify the source test passes**

Run: `node --test test/source.test.mjs`

Expected: PASS.

- [ ] **Step 5: Add failing disabled and repeated-capture tests**

The disabled case passes a nonexistent transcript and asserts success with no read error. The enabled case captures a real transcript twice and asserts one Markdown source, redacted content, excluded tool output, and an unchanged cursor on the second capture.

- [ ] **Step 6: Run and verify the capture tests fail**

Run: `node --test test/capture.test.mjs`

Expected: FAIL because `src/capture.mjs` does not exist.

- [ ] **Step 7: Implement disabled-first orchestration and atomic cursor persistence**

Hash the session ID for the cursor filename. Do not read the transcript until a mapping exists. Build the source filename from session ID, byte range, and SHA-256 content hash. Advance the cursor only after the source write succeeds, or immediately for a tool-only complete delta.

- [ ] **Step 8: Run task tests**

Run: `node --test test/source.test.mjs test/capture.test.mjs`

Expected: all tests PASS.

- [ ] **Step 9: Commit the task**

```bash
git add src/source.mjs src/capture.mjs test/source.test.mjs test/capture.test.mjs
git commit -m "feat: capture immutable llm wiki sources"
```

### Task 4: Bounded retrieval and Claude hook adapter

**Files:**

- Create: `src/retrieval.mjs`
- Create: `src/hook.mjs`
- Test: `test/retrieval.test.mjs`
- Test: `test/hook.test.mjs`

**Interfaces:**

- Consumes: repository mappings and `captureSession`
- Produces: `retrieveContext(input): Promise<string>`
- Produces: `handleHook(mode: 'capture' | 'session-start', input, environment): Promise<object | null>`

- [ ] **Step 1: Add a failing real-server retrieval test**

Start a local Node HTTP server that accepts the documented search request and returns deterministic result snippets. Assert bearer authorization, `topK: 5`, repository-specific query text, and a final result no longer than 6,000 characters.

- [ ] **Step 2: Run and verify the retrieval test fails**

Run: `node --test test/retrieval.test.mjs`

Expected: FAIL because `src/retrieval.mjs` does not exist.

- [ ] **Step 3: Implement retrieval with timeout and fail-open behavior**

Require token and `wikiProjectId`, use `AbortSignal.timeout(2000)`, POST to `/api/v1/projects/{id}/search`, format title/path/snippet results, and return an empty string for network, authentication, or response-shape errors.

- [ ] **Step 4: Run and verify the retrieval test passes**

Run: `node --test test/retrieval.test.mjs`

Expected: PASS.

- [ ] **Step 5: Add failing hook protocol tests**

Assert capture produces no standard-output payload and SessionStart wraps nonempty context in `hookSpecificOutput` with `hookEventName: "SessionStart"`. Assert unavailable retrieval returns no payload and exit code `0`.

- [ ] **Step 6: Run and verify the hook test fails**

Run: `node --test test/hook.test.mjs`

Expected: FAIL because `src/hook.mjs` does not exist.

- [ ] **Step 7: Implement the hook adapter**

Parse one JSON document from standard input, use the supplied `cwd`, `session_id`, `transcript_path`, and `hook_event_name`, and write JSON only for nonempty SessionStart context. Catch retrieval failures; surface capture failures on standard error with a nonzero exit code.

- [ ] **Step 8: Run task tests**

Run: `node --test test/retrieval.test.mjs test/hook.test.mjs`

Expected: all tests PASS.

- [ ] **Step 9: Commit the task**

```bash
git add src/retrieval.mjs src/hook.mjs test/retrieval.test.mjs test/hook.test.mjs
git commit -m "feat: add session retrieval hooks"
```

### Task 5: Plugin package, documentation, and end-to-end validation

**Files:**

- Create: `.claude-plugin/plugin.json`
- Create: `.claude-plugin/marketplace.json`
- Create: `hooks/hooks.json`
- Create: `skills/manage/SKILL.md`
- Create: `README.md`
- Create: `LICENSE`
- Create: `.gitignore`
- Test: `test/package.test.mjs`

**Interfaces:**

- Consumes: the CLI and hook entrypoint from Tasks 1-4.
- Produces: a user-installable Claude plugin marketplace repository.

- [ ] **Step 1: Add a failing package-contract test**

Assert plugin name `llm-wiki-memory`, marketplace name `berrydev-ai`, local source `./`, hook commands using `${CLAUDE_PLUGIN_ROOT}`, and the required three hook events.

- [ ] **Step 2: Run and verify the package test fails**

Run: `node --test test/package.test.mjs`

Expected: FAIL because plugin package files do not exist.

- [ ] **Step 3: Add minimal plugin, marketplace, hooks, skill, README, ignore file, and MIT license**

Document the exact marketplace add, user-scope install, enable, status, disable, and test commands. State that capture is opt-in, tokens are environment-only, source files may be sent to the LLM provider configured in LLM Wiki, and the plugin never reads `.env` files itself.

- [ ] **Step 4: Run the complete automated test suite**

Run: `npm test`

Expected: all tests PASS with zero failures and no warnings.

- [ ] **Step 5: Run static checks and Claude validation**

Run: `npm run check`

Expected: JavaScript syntax checks and JSON parse checks PASS.

Run when available: `claude plugin validate .`

Expected: plugin validation exits `0`. If the installed CLI lacks this command, record the exact unsupported-command output and rely on package-contract tests plus JSON checks.

- [ ] **Step 6: Run an end-to-end capture smoke test**

Create a temporary Git repository and Wiki project, enable the repository through the real CLI, invoke the real capture hook with a real JSONL transcript, and verify one Markdown file under `raw/sources/claude-code` with no unredacted credential value.

- [ ] **Step 7: Review the diff for scope and secret safety**

Run: `git diff --check` and `git status --short`.

Expected: no whitespace errors and only planned project files.

- [ ] **Step 8: Commit the completed package**

```bash
git add .claude-plugin .gitignore LICENSE README.md hooks skills test/package.test.mjs package.json
git commit -m "feat: package llm wiki memory plugin"
```
