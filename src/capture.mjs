import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  rmdir,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { loadConfig } from './config.mjs';
import { redactSecrets } from './redaction.mjs';
import { resolveRepository } from './repository.mjs';
import {
  renderSourceDocument,
  writeSourceAtomically,
} from './source.mjs';
import {
  extractConversation,
  readTranscriptDelta,
} from './transcript.mjs';

const DEFAULT_LOCK_WAIT_MILLISECONDS = 750;
const DEFAULT_LOCK_POLL_MILLISECONDS = 25;
const DEFAULT_STALE_LOCK_MILLISECONDS = 30_000;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function resolveCursorPath(dataDir, sessionId) {
  return path.join(dataDir, 'cursors', `${sha256(sessionId)}.json`);
}

function resolveLockPath(dataDir, sessionId) {
  return path.join(dataDir, 'locks', `${sha256(sessionId)}.lock`);
}

function resolveTransitionGatePath(lockPath) {
  return path.join(
    path.dirname(lockPath),
    `${path.basename(lockPath, '.lock')}.transition-gate`,
  );
}

function duration(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number`);
  }
  return value;
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function readLockOwner(lockPath) {
  try {
    const owner = JSON.parse(
      await readFile(path.join(lockPath, 'owner.json'), 'utf8'),
    );
    if (
      !owner ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0 ||
      !Number.isFinite(owner.acquiredAt) ||
      typeof owner.token !== 'string' ||
      !owner.token
    ) {
      return null;
    }
    return owner;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function processState(pid) {
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (error) {
    if (error.code === 'ESRCH') return 'dead';
    if (error.code === 'EPERM') return 'alive';
    return 'unknown';
  }
}

function lockTimeoutError() {
  return new Error('Timed out waiting for the session lock transition');
}

async function acquireTransitionGate(lockPath, deadline, pollMilliseconds) {
  const transitionGatePath = resolveTransitionGatePath(lockPath);
  while (true) {
    try {
      await mkdir(transitionGatePath, { mode: 0o700 });
      return transitionGatePath;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) throw lockTimeoutError();
    await wait(Math.min(Math.max(pollMilliseconds, 1), remaining));
  }
}

async function withTransitionGate(
  lockPath,
  deadline,
  pollMilliseconds,
  operation,
) {
  const transitionGatePath = await acquireTransitionGate(
    lockPath,
    deadline,
    pollMilliseconds,
  );
  try {
    return await operation();
  } finally {
    await rmdir(transitionGatePath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function createSessionLock(lockPath, token) {
  try {
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }

  try {
    await writeFile(
      path.join(lockPath, 'owner.json'),
      `${JSON.stringify({
        pid: process.pid,
        acquiredAt: Date.now(),
        token,
      })}\n`,
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    );
    return true;
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true });
    throw error;
  }
}

async function recoverStaleLock(lockPath, staleMilliseconds) {
  let metadata;
  try {
    metadata = await stat(lockPath);
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }

  const owner = await readLockOwner(lockPath);
  const ownerState = owner ? processState(owner.pid) : 'unknown';
  if (ownerState === 'alive') return false;

  const lockAge = Date.now() - (owner?.acquiredAt ?? metadata.mtimeMs);
  if (ownerState !== 'dead' && lockAge < staleMilliseconds) return false;

  const quarantinePath = path.join(
    path.dirname(lockPath),
    `.${path.basename(lockPath)}.${process.pid}.${randomUUID()}.stale`,
  );
  try {
    await rename(lockPath, quarantinePath);
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
  await rm(quarantinePath, { recursive: true, force: true });
  return true;
}

async function acquireSessionLock(input) {
  const lockPath = resolveLockPath(input.dataDir, input.sessionId);
  const waitMilliseconds = duration(
    input.lockWaitMilliseconds,
    DEFAULT_LOCK_WAIT_MILLISECONDS,
    'Lock wait',
  );
  const pollMilliseconds = duration(
    input.lockPollMilliseconds,
    DEFAULT_LOCK_POLL_MILLISECONDS,
    'Lock poll interval',
  );
  const staleMilliseconds = duration(
    input.staleLockMilliseconds,
    DEFAULT_STALE_LOCK_MILLISECONDS,
    'Stale lock threshold',
  );
  const token = randomUUID();
  const deadline = Date.now() + waitMilliseconds;
  await mkdir(path.dirname(lockPath), { recursive: true });

  while (true) {
    const transition = await withTransitionGate(
      lockPath,
      deadline,
      pollMilliseconds,
      async () => {
        if (await createSessionLock(lockPath, token)) return 'acquired';
        return (await recoverStaleLock(lockPath, staleMilliseconds))
          ? 'recovered'
          : 'busy';
      },
    );
    if (transition === 'acquired') {
      return { lockPath, token, waitMilliseconds, pollMilliseconds };
    }
    if (transition === 'recovered') continue;

    const remaining = deadline - Date.now();
    if (remaining <= 0) throw lockTimeoutError();
    await wait(Math.min(Math.max(pollMilliseconds, 1), remaining));
  }
}

async function releaseSessionLock(lock) {
  const deadline = Date.now() + lock.waitMilliseconds;
  await withTransitionGate(
    lock.lockPath,
    deadline,
    lock.pollMilliseconds,
    async () => {
      const owner = await readLockOwner(lock.lockPath);
      if (owner?.token !== lock.token) return;

      const releasedPath = path.join(
        path.dirname(lock.lockPath),
        `.${path.basename(lock.lockPath)}.${process.pid}.${lock.token}.released`,
      );
      try {
        await rename(lock.lockPath, releasedPath);
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      await rm(releasedPath, { recursive: true, force: true });
    },
  );
}

async function withSessionLock(input, operation) {
  const lock = await acquireSessionLock(input);
  try {
    return await operation();
  } finally {
    await releaseSessionLock(lock);
  }
}

async function readCursor(cursorPath) {
  let contents;
  try {
    contents = await readFile(cursorPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }

  const cursor = JSON.parse(contents);
  if (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
    throw new Error('Invalid session cursor');
  }
  return cursor.offset;
}

async function persistCursor(cursorPath, offset) {
  const cursorDirectory = path.dirname(cursorPath);
  const temporaryPath = path.join(
    cursorDirectory,
    `.${path.basename(cursorPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  await mkdir(cursorDirectory, { recursive: true });

  try {
    await writeFile(temporaryPath, `${JSON.stringify({ offset })}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temporaryPath, cursorPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

function safeSessionFilename(sessionId) {
  const safe = sessionId
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80);
  return safe || sha256(sessionId).slice(0, 16);
}

/**
 * Capture the unread portion of one enabled Claude Code session transcript.
 *
 * @param {{cwd: string, dataDir: string, sessionId: string, transcriptPath: string, hookEvent: string, capturedAt?: Date, lockWaitMilliseconds?: number, lockPollMilliseconds?: number, staleLockMilliseconds?: number}} input Capture request.
 * @returns {Promise<{status: 'disabled'} | {status: 'unchanged' | 'skipped', cursor: number} | {status: 'captured', cursor: number, sourcePath: string}>} Capture outcome.
 */
export async function captureSession(input) {
  const repository = await resolveRepository(input.cwd);
  const config = await loadConfig(input.dataDir);
  const mapping = config.repositories[repository.key];

  if (!mapping) return { status: 'disabled' };

  return withSessionLock(input, async () => {
    const cursorPath = resolveCursorPath(input.dataDir, input.sessionId);
    const startByte = await readCursor(cursorPath);
    const delta = await readTranscriptDelta(input.transcriptPath, startByte);
    if (delta.nextOffset === startByte) {
      return { status: 'unchanged', cursor: startByte };
    }

    const conversation = extractConversation(delta.lines).map((entry) => ({
      ...entry,
      text: redactSecrets(entry.text),
    }));
    if (conversation.length === 0) {
      await persistCursor(cursorPath, delta.nextOffset);
      return { status: 'skipped', cursor: delta.nextOffset };
    }

    const capturedAt = input.capturedAt ?? new Date();
    const contentHash = sha256(JSON.stringify(conversation));
    const filename = [
      safeSessionFilename(input.sessionId),
      startByte,
      delta.nextOffset,
      contentHash,
    ].join('-');
    const document = renderSourceDocument({
      repositoryKey: repository.key,
      sourceKey: mapping.sourceKey,
      sessionId: input.sessionId,
      hookEvent: input.hookEvent,
      capturedAt,
      startByte,
      endByte: delta.nextOffset,
      contentHash,
      conversation,
    });
    const sourcePath = await writeSourceAtomically({
      mapping,
      capturedAt,
      filename: `${filename}.md`,
      document,
    });
    await persistCursor(cursorPath, delta.nextOffset);

    return {
      status: 'captured',
      cursor: delta.nextOffset,
      sourcePath,
    };
  });
}
