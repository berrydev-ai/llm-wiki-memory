import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rmdir,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { captureSession } from '../src/capture.mjs';
import { enableRepository } from '../src/config.mjs';
import { resolveSourceDirectory } from '../src/source.mjs';

const hookPath = path.resolve('src/hook.mjs');

function sessionHash(sessionId) {
  return createHash('sha256').update(sessionId).digest('hex');
}

function startCaptureHook(input, dataDir) {
  const child = spawn(process.execPath, [hookPath, 'capture'], {
    env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(JSON.stringify(input));

  const completion = new Promise((resolve) => {
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, completion };
}

async function waitForTemporarySource(sourceRoot) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const entries = await readdir(sourceRoot, { recursive: true });
      if (entries.some((entry) => entry.endsWith('.tmp'))) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('Timed out waiting for capture source publication');
}

async function waitForPath(targetPath) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      await stat(targetPath);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`Timed out waiting for ${targetPath}`);
}

test('captureSession returns before opening a disabled repository transcript', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  await mkdir(repositoryRoot);

  const result = await captureSession({
    cwd: repositoryRoot,
    dataDir: path.join(temporaryRoot, 'plugin-data'),
    sessionId: 'disabled-session',
    transcriptPath: path.join(temporaryRoot, 'does-not-exist.jsonl'),
    hookEvent: 'SessionEnd',
    capturedAt: new Date('2026-07-16T12:34:56.000Z'),
  });

  assert.deepEqual(result, { status: 'disabled' });
});

test('captureSession writes one redacted source and leaves the repeated cursor unchanged', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  const mapping = await enableRepository({
    cwd: repositoryRoot,
    dataDir,
    wikiRoot,
    sourceKey: 'github.com/berrydev-ai/example',
  });

  const secretValue = 'temporary-test-credential-value-20260716';
  const toolOutput = 'TOOL_OUTPUT_MUST_NOT_APPEAR';
  const transcript = `${[
    JSON.stringify({
      message: { role: 'user', content: `API_TOKEN=${secretValue}` },
    }),
    JSON.stringify({
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', name: 'Read', input: { path: toolOutput } },
          { type: 'text', text: 'The credential is configured.' },
          { type: 'tool_result', content: toolOutput },
        ],
      },
    }),
  ].join('\n')}\n`;
  await writeFile(transcriptPath, transcript);

  const input = {
    cwd: repositoryRoot,
    dataDir,
    sessionId: 'session-123',
    transcriptPath,
    hookEvent: 'PreCompact',
    capturedAt: new Date('2026-07-16T12:34:56.000Z'),
  };
  const first = await captureSession(input);
  const cursorDirectory = path.join(dataDir, 'cursors');
  const cursorFiles = await readdir(cursorDirectory);
  assert.equal(cursorFiles.length, 1);
  const cursorPath = path.join(cursorDirectory, cursorFiles[0]);
  const cursorBeforeSecond = await readFile(cursorPath, 'utf8');

  const second = await captureSession(input);
  const cursorAfterSecond = await readFile(cursorPath, 'utf8');

  assert.equal(first.status, 'captured');
  assert.equal(first.cursor, Buffer.byteLength(transcript));
  assert.match(
    path.basename(first.sourcePath),
    new RegExp(`^session-123-0-${Buffer.byteLength(transcript)}-[a-f0-9]{64}\\.md$`),
  );
  assert.deepEqual(second, {
    status: 'unchanged',
    cursor: Buffer.byteLength(transcript),
  });
  assert.equal(cursorAfterSecond, cursorBeforeSecond);
  assert.deepEqual(JSON.parse(cursorAfterSecond), {
    offset: Buffer.byteLength(transcript),
  });

  const sourceDirectory = resolveSourceDirectory(mapping, input.capturedAt);
  assert.deepEqual(await readdir(sourceDirectory), [
    path.basename(first.sourcePath),
  ]);
  const source = await readFile(first.sourcePath, 'utf8');
  assert.match(source, /API_TOKEN=\[REDACTED\]/);
  assert.match(source, /The credential is configured\./);
  assert.doesNotMatch(source, new RegExp(secretValue));
  assert.doesNotMatch(source, new RegExp(toolOutput));
});

test('captureSession advances the cursor for a complete tool-only delta', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  const mapping = await enableRepository({
    cwd: repositoryRoot,
    dataDir,
    wikiRoot,
    sourceKey: 'github.com/berrydev-ai/example',
  });

  const transcript = `${JSON.stringify({
    message: {
      role: 'assistant',
      content: [
        { type: 'tool_use', name: 'Read', input: { path: 'README.md' } },
        { type: 'tool_result', content: 'Tool output' },
      ],
    },
  })}\n`;
  await writeFile(transcriptPath, transcript);
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');

  const result = await captureSession({
    cwd: repositoryRoot,
    dataDir,
    sessionId: 'tool-only-session',
    transcriptPath,
    hookEvent: 'SessionEnd',
    capturedAt,
  });

  assert.deepEqual(result, {
    status: 'skipped',
    cursor: Buffer.byteLength(transcript),
  });
  const cursorFiles = await readdir(path.join(dataDir, 'cursors'));
  assert.equal(cursorFiles.length, 1);
  assert.deepEqual(
    JSON.parse(
      await readFile(path.join(dataDir, 'cursors', cursorFiles[0]), 'utf8'),
    ),
    { offset: Buffer.byteLength(transcript) },
  );
  await assert.rejects(
    readdir(resolveSourceDirectory(mapping, capturedAt)),
    { code: 'ENOENT' },
  );
});

test('captureSession does not advance after a source failure and recovers later', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const outsideRoot = path.join(temporaryRoot, 'outside');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await mkdir(outsideRoot);
  await enableRepository({
    cwd: repositoryRoot,
    dataDir,
    wikiRoot,
    sourceKey: 'github.com/berrydev-ai/example',
  });
  await symlink(
    outsideRoot,
    path.join(wikiRoot, 'raw', 'sources', 'claude-code'),
    'dir',
  );

  const transcript = `${JSON.stringify({
    message: { role: 'user', content: 'Remember the recovery rule.' },
  })}\n`;
  await writeFile(transcriptPath, transcript);
  const input = {
    cwd: repositoryRoot,
    dataDir,
    sessionId: 'recovery-session',
    transcriptPath,
    hookEvent: 'SessionEnd',
    capturedAt: new Date('2026-07-16T12:34:56.000Z'),
  };

  await assert.rejects(captureSession(input), /source directory/i);
  await assert.rejects(readdir(path.join(dataDir, 'cursors')), {
    code: 'ENOENT',
  });

  await unlink(path.join(wikiRoot, 'raw', 'sources', 'claude-code'));
  const recovered = await captureSession(input);
  assert.equal(recovered.status, 'captured');
  assert.equal(recovered.cursor, Buffer.byteLength(transcript));
});

test('captureSession waits a bounded time for a live session lock', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sessionId = 'locked-session';
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ message: { role: 'user', content: 'Locked.' } })}\n`,
  );

  const lockPath = path.join(
    dataDir,
    'locks',
    `${sessionHash(sessionId)}.lock`,
  );
  await mkdir(lockPath, { recursive: true });
  await writeFile(
    path.join(lockPath, 'owner.json'),
    `${JSON.stringify({
      pid: process.pid,
      acquiredAt: Date.now(),
      token: 'active-owner',
    })}\n`,
  );

  const startedAt = Date.now();
  await assert.rejects(
    captureSession({
      cwd: repositoryRoot,
      dataDir,
      sessionId,
      transcriptPath,
      hookEvent: 'PreCompact',
      lockWaitMilliseconds: 40,
      lockPollMilliseconds: 5,
    }),
    /timed out.*session lock/i,
  );
  assert.ok(Date.now() - startedAt < 1_000);
  await assert.rejects(readdir(path.join(dataDir, 'cursors')), {
    code: 'ENOENT',
  });
});

test('captureSession fails safe without deleting a stuck transition gate', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sessionId = 'stuck-transition-session';
  const hash = sessionHash(sessionId);
  const lockRoot = path.join(dataDir, 'locks');
  const transitionGatePath = path.join(
    lockRoot,
    `${hash}.transition-gate`,
  );
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ message: { role: 'user', content: 'Blocked.' } })}\n`,
  );
  await mkdir(transitionGatePath, { recursive: true });

  await assert.rejects(
    captureSession({
      cwd: repositoryRoot,
      dataDir,
      sessionId,
      transcriptPath,
      hookEvent: 'SessionEnd',
      lockWaitMilliseconds: 40,
      lockPollMilliseconds: 5,
    }),
    /timed out.*session lock transition/i,
  );
  await stat(transitionGatePath);
  await assert.rejects(stat(path.join(lockRoot, `${hash}.lock`)), {
    code: 'ENOENT',
  });
  await assert.rejects(readdir(path.join(dataDir, 'cursors')), {
    code: 'ENOENT',
  });
});

test('captureSession recovers a stale lock owned by a stopped process', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sessionId = 'stale-lock-session';
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ message: { role: 'user', content: 'Recovered.' } })}\n`,
  );

  const lockPath = path.join(
    dataDir,
    'locks',
    `${sessionHash(sessionId)}.lock`,
  );
  await mkdir(lockPath, { recursive: true });
  await writeFile(
    path.join(lockPath, 'owner.json'),
    `${JSON.stringify({
      pid: 2_147_483_647,
      acquiredAt: Date.now(),
      token: 'stopped-owner',
    })}\n`,
  );

  const result = await captureSession({
    cwd: repositoryRoot,
    dataDir,
    sessionId,
    transcriptPath,
    hookEvent: 'SessionEnd',
    lockPollMilliseconds: 5,
  });
  assert.equal(result.status, 'captured');
  await assert.rejects(readdir(lockPath), { code: 'ENOENT' });
});

test('captureSession ages malformed locks before recovering them', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sessionId = 'malformed-lock-session';
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ message: { role: 'user', content: 'Recovered.' } })}\n`,
  );

  const lockPath = path.join(
    dataDir,
    'locks',
    `${sessionHash(sessionId)}.lock`,
  );
  await mkdir(lockPath, { recursive: true });
  await assert.rejects(
    captureSession({
      cwd: repositoryRoot,
      dataDir,
      sessionId,
      transcriptPath,
      hookEvent: 'SessionEnd',
      lockWaitMilliseconds: 30,
      lockPollMilliseconds: 5,
      staleLockMilliseconds: 60_000,
    }),
    /timed out.*session lock/i,
  );

  const oldTime = new Date(Date.now() - 60_000);
  await utimes(lockPath, oldTime, oldTime);
  const recovered = await captureSession({
    cwd: repositoryRoot,
    dataDir,
    sessionId,
    transcriptPath,
    hookEvent: 'SessionEnd',
    staleLockMilliseconds: 1,
  });
  assert.equal(recovered.status, 'captured');
});

test('concurrent hook processes capture non-overlapping ranges without cursor regression', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sourceRoot = path.join(wikiRoot, 'raw', 'sources', 'claude-code');
  const sessionId = 'concurrent-session';
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });

  const firstRecord = `${JSON.stringify({
    message: { role: 'user', content: 'x'.repeat(32 * 1024 * 1024) },
  })}\n`;
  const secondRecord = `${JSON.stringify({
    message: { role: 'assistant', content: 'Second durable range.' },
  })}\n`;
  await writeFile(transcriptPath, firstRecord);
  const hookInput = {
    cwd: repositoryRoot,
    session_id: sessionId,
    transcript_path: transcriptPath,
    hook_event_name: 'PreCompact',
  };

  const firstProcess = startCaptureHook(hookInput, dataDir);
  await waitForTemporarySource(sourceRoot);
  await stat(
    path.join(dataDir, 'locks', `${sessionHash(sessionId)}.lock`),
  );
  await appendFile(transcriptPath, secondRecord);
  const secondProcess = startCaptureHook(
    { ...hookInput, hook_event_name: 'SessionEnd' },
    dataDir,
  );

  const captures = await Promise.all([
    firstProcess.completion,
    secondProcess.completion,
  ]);
  for (const capture of captures) {
    assert.equal(capture.code, 0, capture.stderr);
    assert.equal(capture.stdout, '');
  }

  const sourceFiles = (await readdir(sourceRoot, { recursive: true }))
    .filter((entry) => entry.endsWith('.md'))
    .map((entry) => path.basename(entry));
  assert.equal(sourceFiles.length, 2);
  const ranges = sourceFiles
    .map((filename) => {
      const match = filename.match(/-(\d+)-(\d+)-[a-f0-9]{64}\.md$/);
      assert.ok(match, filename);
      return [Number(match[1]), Number(match[2])];
    })
    .sort((left, right) => left[0] - right[0]);
  const firstEnd = Buffer.byteLength(firstRecord);
  const finalEnd = firstEnd + Buffer.byteLength(secondRecord);
  assert.deepEqual(ranges, [
    [0, firstEnd],
    [firstEnd, finalEnd],
  ]);

  const cursorPath = path.join(
    dataDir,
    'cursors',
    `${sessionHash(sessionId)}.json`,
  );
  assert.deepEqual(JSON.parse(await readFile(cursorPath, 'utf8')), {
    offset: finalEnd,
  });
});

test('two stale-lock reclaimers wait for the transition gate and preserve adjacent ranges', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sourceRoot = path.join(wikiRoot, 'raw', 'sources', 'claude-code');
  const sessionId = 'recovery-race-session';
  const hash = sessionHash(sessionId);
  const lockRoot = path.join(dataDir, 'locks');
  const lockPath = path.join(lockRoot, `${hash}.lock`);
  const transitionGatePath = path.join(lockRoot, `${hash}.transition-gate`);
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });

  const firstRecord = `${JSON.stringify({
    message: { role: 'user', content: 'First durable range.' },
  })}\n`;
  const secondRecord = `${JSON.stringify({
    message: { role: 'assistant', content: 'Recovered second range.' },
  })}\n`;
  await writeFile(transcriptPath, firstRecord);
  const initialCapture = await captureSession({
    cwd: repositoryRoot,
    dataDir,
    sessionId,
    transcriptPath,
    hookEvent: 'PreCompact',
    capturedAt: new Date('2026-07-16T12:34:56.000Z'),
  });
  assert.equal(initialCapture.status, 'captured');
  await appendFile(transcriptPath, secondRecord);
  await mkdir(lockPath, { recursive: true });
  await writeFile(
    path.join(lockPath, 'owner.json'),
    `${JSON.stringify({
      pid: 2_147_483_647,
      acquiredAt: Date.now(),
      token: 'stale-owner',
    })}\n`,
  );
  await mkdir(transitionGatePath);

  const hookInput = {
    cwd: repositoryRoot,
    session_id: sessionId,
    transcript_path: transcriptPath,
    hook_event_name: 'PreCompact',
  };
  const firstProcess = startCaptureHook(hookInput, dataDir);
  const secondProcess = startCaptureHook(
    { ...hookInput, hook_event_name: 'SessionEnd' },
    dataDir,
  );
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.equal(firstProcess.child.exitCode, null);
  assert.equal(secondProcess.child.exitCode, null);
  await stat(lockPath);
  assert.equal(
    (await readdir(sourceRoot, { recursive: true })).filter((entry) =>
      entry.endsWith('.md'),
    ).length,
    1,
  );
  assert.deepEqual(
    JSON.parse(
      await readFile(
        path.join(dataDir, 'cursors', `${hash}.json`),
        'utf8',
      ),
    ),
    { offset: Buffer.byteLength(firstRecord) },
  );

  await rmdir(transitionGatePath);

  const captures = await Promise.all([
    firstProcess.completion,
    secondProcess.completion,
  ]);
  for (const capture of captures) {
    assert.equal(capture.code, 0, capture.stderr);
    assert.equal(capture.stdout, '');
  }

  const sourceFiles = (await readdir(sourceRoot, { recursive: true }))
    .filter((entry) => entry.endsWith('.md'))
    .map((entry) => path.basename(entry));
  assert.equal(sourceFiles.length, 2);
  const ranges = sourceFiles
    .map((filename) => {
      const match = filename.match(/-(\d+)-(\d+)-[a-f0-9]{64}\.md$/);
      assert.ok(match, filename);
      return [Number(match[1]), Number(match[2])];
    })
    .sort((left, right) => left[0] - right[0]);
  const firstEnd = Buffer.byteLength(firstRecord);
  const finalEnd = firstEnd + Buffer.byteLength(secondRecord);
  assert.deepEqual(ranges, [
    [0, firstEnd],
    [firstEnd, finalEnd],
  ]);
  assert.deepEqual(
    JSON.parse(
      await readFile(
        path.join(dataDir, 'cursors', `${hash}.json`),
        'utf8',
      ),
    ),
    { offset: finalEnd },
  );
});

test('the transition gate prevents owner release and live lock replacement', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const sourceRoot = path.join(wikiRoot, 'raw', 'sources', 'claude-code');
  const sessionId = 'transition-race-session';
  const hash = sessionHash(sessionId);
  const lockRoot = path.join(dataDir, 'locks');
  const lockPath = path.join(lockRoot, `${hash}.lock`);
  const ownerPath = path.join(lockPath, 'owner.json');
  const transitionGatePath = path.join(lockRoot, `${hash}.transition-gate`);
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });

  const firstRecord = `${JSON.stringify({
    message: { role: 'user', content: 'x'.repeat(16 * 1024 * 1024) },
  })}\n`;
  const secondRecord = `${JSON.stringify({
    message: { role: 'assistant', content: 'Contender range.' },
  })}\n`;
  await writeFile(transcriptPath, firstRecord);
  const hookInput = {
    cwd: repositoryRoot,
    session_id: sessionId,
    transcript_path: transcriptPath,
    hook_event_name: 'PreCompact',
  };

  const ownerProcess = startCaptureHook(hookInput, dataDir);
  await waitForPath(ownerPath);
  const originalOwner = JSON.parse(await readFile(ownerPath, 'utf8'));
  await mkdir(transitionGatePath);
  await waitForTemporarySource(sourceRoot);
  await appendFile(transcriptPath, secondRecord);
  const contenderProcess = startCaptureHook(
    { ...hookInput, hook_event_name: 'SessionEnd' },
    dataDir,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));

  assert.equal(ownerProcess.child.exitCode, null);
  assert.equal(contenderProcess.child.exitCode, null);
  assert.deepEqual(JSON.parse(await readFile(ownerPath, 'utf8')), originalOwner);
  assert.equal(
    (await readdir(sourceRoot, { recursive: true })).filter((entry) =>
      entry.endsWith('.md'),
    ).length,
    1,
  );
  assert.deepEqual(
    JSON.parse(
      await readFile(
        path.join(dataDir, 'cursors', `${hash}.json`),
        'utf8',
      ),
    ),
    { offset: Buffer.byteLength(firstRecord) },
  );

  await rmdir(transitionGatePath);
  const captures = await Promise.all([
    ownerProcess.completion,
    contenderProcess.completion,
  ]);
  for (const capture of captures) {
    assert.equal(capture.code, 0, capture.stderr);
    assert.equal(capture.stdout, '');
  }

  const sourceFiles = (await readdir(sourceRoot, { recursive: true }))
    .filter((entry) => entry.endsWith('.md'))
    .map((entry) => path.basename(entry));
  assert.equal(sourceFiles.length, 2);
  const ranges = sourceFiles
    .map((filename) => {
      const match = filename.match(/-(\d+)-(\d+)-[a-f0-9]{64}\.md$/);
      assert.ok(match, filename);
      return [Number(match[1]), Number(match[2])];
    })
    .sort((left, right) => left[0] - right[0]);
  const firstEnd = Buffer.byteLength(firstRecord);
  const finalEnd = firstEnd + Buffer.byteLength(secondRecord);
  assert.deepEqual(ranges, [
    [0, firstEnd],
    [firstEnd, finalEnd],
  ]);
  assert.deepEqual(
    JSON.parse(
      await readFile(
        path.join(dataDir, 'cursors', `${hash}.json`),
        'utf8',
      ),
    ),
    { offset: finalEnd },
  );
});
