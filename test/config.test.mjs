import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  enableRepository,
  getRepositoryStatus,
  loadConfig,
} from '../src/config.mjs';

const execFileAsync = promisify(execFile);
const repositoryKey = 'github.com/berrydev-ai/example';

async function writeConfig(dataDir, mapping) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(dataDir, 'config.json'),
    JSON.stringify({ version: 1, repositories: { [repositoryKey]: mapping } }),
  );
}

test('loadConfig rejects string repository mappings', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  await writeConfig(dataDir, 'not-a-repository-mapping');

  await assert.rejects(loadConfig(dataDir), /Invalid repository mapping/);
});

test('status rejects partial persisted repository mappings', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await execFileAsync('git', ['init', '--quiet', repositoryRoot]);
  await execFileAsync('git', [
    '-C',
    repositoryRoot,
    'remote',
    'add',
    'origin',
    'git@github.com:berrydev-ai/example.git',
  ]);
  await writeConfig(dataDir, {
    wikiRoot,
    sourceKey: repositoryKey,
  });

  await assert.rejects(
    getRepositoryStatus({ cwd: repositoryRoot, dataDir }),
    /Invalid repository mapping/,
  );
});

test('enable rejects an empty API base without replacing the mapping', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await execFileAsync('git', ['init', '--quiet', repositoryRoot]);
  await execFileAsync('git', [
    '-C',
    repositoryRoot,
    'remote',
    'add',
    'origin',
    'git@github.com:berrydev-ai/example.git',
  ]);

  await enableRepository({ cwd: repositoryRoot, dataDir, wikiRoot });
  const configPath = path.join(dataDir, 'config.json');
  const validConfig = await readFile(configPath, 'utf8');

  await assert.rejects(
    enableRepository({
      cwd: repositoryRoot,
      dataDir,
      wikiRoot,
      sourceKey: 'replacement',
      apiBase: '',
    }),
    /API base must be a non-empty string/,
  );

  assert.equal(await readFile(configPath, 'utf8'), validConfig);
  const status = await getRepositoryStatus({ cwd: repositoryRoot, dataDir });
  assert.deepEqual(status.mapping, {
    wikiRoot,
    sourceKey: repositoryKey,
    apiBase: 'http://127.0.0.1:19828',
  });
});
