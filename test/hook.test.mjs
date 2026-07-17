import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { enableRepository } from '../src/config.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hookPath = path.join(projectRoot, 'src', 'hook.mjs');

async function createRepository(t, options = {}) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'llm-wiki-hook-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const cwd = path.join(temporaryRoot, 'repository');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const wikiRoot = path.join(temporaryRoot, 'wiki-project');
  await mkdir(cwd, { recursive: true });
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  if (options.apiBase) {
    await enableRepository({
      cwd,
      dataDir,
      wikiRoot,
      wikiProjectId: 'hook-project',
      apiBase: options.apiBase,
    });
  }
  return { cwd, dataDir, wikiRoot };
}

function runHook(mode, input, environment) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [hookPath, mode],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          LLM_WIKI_MEMORY_LOG_FILE: '',
          LLM_WIKI_MEMORY_LOG_LEVEL: '',
          ...environment,
        },
      },
      (error, stdout, stderr) => {
        resolve({ code: error?.code ?? 0, stdout, stderr });
      },
    );
    child.stdin.end(JSON.stringify(input));
  });
}

async function startSearchServer() {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      ok: true,
      results: [{
        title: 'Session memory',
        path: 'wiki/session-memory.md',
        snippet: 'Prefer explicit repository mappings.',
      }],
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    apiBase: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('capture exits successfully without a standard-output payload when disabled', async (t) => {
  const repository = await createRepository(t);
  const result = await runHook('capture', {
    cwd: repository.cwd,
    session_id: 'disabled-session',
    transcript_path: path.join(repository.cwd, 'does-not-exist.jsonl'),
    hook_event_name: 'SessionEnd',
  }, {
    CLAUDE_PLUGIN_DATA: repository.dataDir,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('SessionStart writes nonempty retrieval as Claude hook context', async (t) => {
  const searchServer = await startSearchServer();
  try {
    const repository = await createRepository(t, { apiBase: searchServer.apiBase });
    const result = await runHook('session-start', {
      cwd: repository.cwd,
      session_id: 'startup-session',
      transcript_path: path.join(repository.cwd, 'unused.jsonl'),
      hook_event_name: 'SessionStart',
    }, {
      CLAUDE_PLUGIN_DATA: repository.dataDir,
      LLM_WIKI_API_TOKEN: 'local-hook-token',
    });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: [
          '## Session memory',
          'Path: wiki/session-memory.md',
          'Prefer explicit repository mappings.',
        ].join('\n'),
      },
    });
  } finally {
    await searchServer.close();
  }
});

test('SessionStart fails open without output when retrieval is unavailable', async (t) => {
  const repository = await createRepository(t, { apiBase: 'http://127.0.0.1:1' });
  const result = await runHook('session-start', {
    cwd: repository.cwd,
    session_id: 'unavailable-session',
    transcript_path: path.join(repository.cwd, 'unused.jsonl'),
    hook_event_name: 'SessionStart',
  }, {
    CLAUDE_PLUGIN_DATA: repository.dataDir,
    LLM_WIKI_API_TOKEN: 'local-hook-token',
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('capture reports a failure on standard error with a nonzero exit code', async (t) => {
  const repository = await createRepository(t, { apiBase: 'http://127.0.0.1:1' });
  const result = await runHook('capture', {
    cwd: repository.cwd,
    session_id: 'failed-session',
    transcript_path: path.join(repository.cwd, 'does-not-exist.jsonl'),
    hook_event_name: 'SessionEnd',
  }, {
    CLAUDE_PLUGIN_DATA: repository.dataDir,
  });

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Error: /);

  const log = await readLog(repository.dataDir);
  assert.match(log, /ERROR hook failed \{"error":/);
});

function readLog(dataDir) {
  return readFile(path.join(dataDir, 'logs', 'hook.log'), 'utf8');
}

test('hook logs request and response summaries at the default info level', async (t) => {
  const searchServer = await startSearchServer();
  try {
    const repository = await createRepository(t, { apiBase: searchServer.apiBase });
    const result = await runHook('session-start', {
      cwd: repository.cwd,
      session_id: 'logged-session',
      transcript_path: path.join(repository.cwd, 'unused.jsonl'),
      hook_event_name: 'SessionStart',
    }, {
      CLAUDE_PLUGIN_DATA: repository.dataDir,
      LLM_WIKI_API_TOKEN: 'local-hook-token',
    });

    assert.equal(result.code, 0, result.stderr);
    const log = await readLog(repository.dataDir);
    assert.match(log, /INFO {2}session-start request \{"hookEvent":"SessionStart","sessionId":"logged-session"/);
    assert.match(log, /INFO {2}session-start response \{"additionalContextCharacters":\d+\}/);
    assert.doesNotMatch(log, /DEBUG/);
    assert.doesNotMatch(log, /Prefer explicit repository mappings/);
  } finally {
    await searchServer.close();
  }
});

test('debug level logs full request and response payloads', async (t) => {
  const searchServer = await startSearchServer();
  try {
    const repository = await createRepository(t, { apiBase: searchServer.apiBase });
    const result = await runHook('session-start', {
      cwd: repository.cwd,
      session_id: 'debug-session',
      transcript_path: path.join(repository.cwd, 'unused.jsonl'),
      hook_event_name: 'SessionStart',
    }, {
      CLAUDE_PLUGIN_DATA: repository.dataDir,
      LLM_WIKI_API_TOKEN: 'local-hook-token',
      LLM_WIKI_MEMORY_LOG_LEVEL: 'debug',
    });

    assert.equal(result.code, 0, result.stderr);
    const log = await readLog(repository.dataDir);
    assert.match(log, /DEBUG session-start request payload \{"input":\{"cwd":/);
    assert.match(log, /DEBUG session-start response payload \{"output":/);
    assert.match(log, /Prefer explicit repository mappings/);
  } finally {
    await searchServer.close();
  }
});

test('error level suppresses request and response logging on success', async (t) => {
  const repository = await createRepository(t);
  const result = await runHook('capture', {
    cwd: repository.cwd,
    session_id: 'quiet-session',
    transcript_path: path.join(repository.cwd, 'does-not-exist.jsonl'),
    hook_event_name: 'SessionEnd',
  }, {
    CLAUDE_PLUGIN_DATA: repository.dataDir,
    LLM_WIKI_MEMORY_LOG_LEVEL: 'error',
  });

  assert.equal(result.code, 0, result.stderr);
  await assert.rejects(stat(path.join(repository.dataDir, 'logs', 'hook.log')), {
    code: 'ENOENT',
  });
});

test('capture logs its request and outcome at info level', async (t) => {
  const repository = await createRepository(t);
  const result = await runHook('capture', {
    cwd: repository.cwd,
    session_id: 'capture-log-session',
    transcript_path: path.join(repository.cwd, 'does-not-exist.jsonl'),
    hook_event_name: 'SessionEnd',
  }, {
    CLAUDE_PLUGIN_DATA: repository.dataDir,
  });

  assert.equal(result.code, 0, result.stderr);
  const log = await readLog(repository.dataDir);
  assert.match(log, /INFO {2}capture request \{"hookEvent":"SessionEnd","sessionId":"capture-log-session"/);
  assert.match(log, /INFO {2}capture response \{"status":"disabled"\}/);
});
