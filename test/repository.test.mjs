import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { normalizeRemote, resolveRepository } from '../src/repository.mjs';

const execFileAsync = promisify(execFile);
const localRemotes = ['file:///tmp/example.git', 'C:\\tmp\\example.git'];

test('SSH and HTTPS GitHub remotes share one repository key', () => {
  assert.equal(
    normalizeRemote('git@github.com:berrydev-ai/example.git'),
    'github.com/berrydev-ai/example',
  );
  assert.equal(
    normalizeRemote('https://github.com/berrydev-ai/example.git'),
    'github.com/berrydev-ai/example',
  );
});

test('local remote forms do not normalize as hosted remotes', () => {
  assert.deepEqual(localRemotes.map(normalizeRemote), [null, null]);
});

test('repositories with local remotes use their canonical root', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const resolvedRepositories = [];
  for (const [index, remote] of localRemotes.entries()) {
    const repositoryRoot = path.join(temporaryRoot, `repository-${index}`);
    await mkdir(repositoryRoot);
    await execFileAsync('git', ['init', '--quiet', repositoryRoot]);
    await execFileAsync('git', [
      '-C',
      repositoryRoot,
      'remote',
      'add',
      'origin',
      remote,
    ]);

    const canonicalRoot = await realpath(repositoryRoot);
    const repository = await resolveRepository(repositoryRoot);
    resolvedRepositories.push({ canonicalRoot, repository });
  }

  assert.deepEqual(
    resolvedRepositories.map(({ repository }) => repository.key),
    resolvedRepositories.map(({ canonicalRoot }) => canonicalRoot),
  );
  assert.deepEqual(
    resolvedRepositories.map(({ repository }) => repository.root),
    resolvedRepositories.map(({ canonicalRoot }) => canonicalRoot),
  );
});
