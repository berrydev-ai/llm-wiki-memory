import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createHookLogger,
  createLogger,
  resolveLogLevel,
} from '../src/logging.mjs';

async function createLogDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'llm-wiki-logging-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('resolveLogLevel normalizes case and falls back to info', () => {
  assert.equal(resolveLogLevel(undefined), 'info');
  assert.equal(resolveLogLevel(''), 'info');
  assert.equal(resolveLogLevel('not-a-level'), 'info');
  assert.equal(resolveLogLevel('DEBUG'), 'debug');
  assert.equal(resolveLogLevel('silent'), 'silent');
});

test('logger writes only entries at or above the configured level', async (t) => {
  const filePath = path.join(await createLogDirectory(t), 'hook.log');
  const logger = createLogger({ level: 'warn', filePath });
  logger.debug('debug entry');
  logger.info('info entry');
  logger.warn('warn entry', { detail: 1 });
  logger.error('error entry');
  await logger.flush();

  const lines = (await readFile(filePath, 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(
    lines[0],
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z WARN {2}warn entry \{"detail":1\}$/,
  );
  assert.match(lines[1], / ERROR error entry$/);
});

test('silent level suppresses every entry', async (t) => {
  const filePath = path.join(await createLogDirectory(t), 'hook.log');
  const logger = createLogger({ level: 'silent', filePath });
  logger.error('error entry');
  await logger.flush();

  await assert.rejects(stat(filePath), { code: 'ENOENT' });
});

test('logger without a file path is a working no-op', async () => {
  const logger = createLogger({ level: 'debug' });
  logger.info('nowhere to go');
  await logger.flush();
});

test('createHookLogger defaults to the plugin data logs directory', async (t) => {
  const dataDir = await createLogDirectory(t);
  const logger = createHookLogger({ CLAUDE_PLUGIN_DATA: dataDir });
  logger.info('written to the default location');
  await logger.flush();

  const contents = await readFile(path.join(dataDir, 'logs', 'hook.log'), 'utf8');
  assert.match(contents, /INFO {2}written to the default location/);
});

test('createHookLogger prefers an explicit log file override', async (t) => {
  const directory = await createLogDirectory(t);
  const filePath = path.join(directory, 'override.log');
  const logger = createHookLogger({
    CLAUDE_PLUGIN_DATA: path.join(directory, 'unused-data'),
    LLM_WIKI_MEMORY_LOG_FILE: filePath,
    LLM_WIKI_MEMORY_LOG_LEVEL: 'error',
  });
  logger.info('filtered');
  logger.error('kept');
  await logger.flush();

  const contents = await readFile(filePath, 'utf8');
  assert.match(contents, /ERROR kept/);
  assert.doesNotMatch(contents, /filtered/);
  await assert.rejects(stat(path.join(directory, 'unused-data')), {
    code: 'ENOENT',
  });
});
