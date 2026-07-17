import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const executable = path.resolve('bin/llm-wiki-memory.mjs');

test('enable, report, and disable an explicit repository mapping', async (t) => {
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

  const run = (...args) =>
    execFileAsync(process.execPath, [executable, ...args], {
      env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir },
    });

  const enabled = await run(
    'enable',
    '--cwd',
    repositoryRoot,
    '--wiki-root',
    wikiRoot,
  );
  assert.equal(
    enabled.stdout,
    'Enabled repository: github.com/berrydev-ai/example\n',
  );

  const activeStatus = await run('status', '--cwd', repositoryRoot);
  assert.equal(
    activeStatus.stdout,
    [
      'Repository: github.com/berrydev-ai/example',
      'Status: enabled',
      `Wiki root: ${wikiRoot}`,
      'Source key: github.com/berrydev-ai/example',
      '',
    ].join('\n'),
  );

  const disabled = await run('disable', '--cwd', repositoryRoot);
  assert.equal(
    disabled.stdout,
    'Disabled repository: github.com/berrydev-ai/example\n',
  );

  const inactiveStatus = await run('status', '--cwd', repositoryRoot);
  assert.equal(
    inactiveStatus.stdout,
    [
      'Repository: github.com/berrydev-ai/example',
      'Status: disabled',
      '',
    ].join('\n'),
  );
});

test('enable reports an empty API base without a stack trace', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repositoryRoot = path.join(temporaryRoot, 'repository');
  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  await mkdir(repositoryRoot);
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await execFileAsync('git', ['init', '--quiet', repositoryRoot]);

  await assert.rejects(
    execFileAsync(
      process.execPath,
      [
        executable,
        'enable',
        '--cwd',
        repositoryRoot,
        '--wiki-root',
        wikiRoot,
        '--api-base',
        '',
      ],
      { env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir } },
    ),
    (error) => {
      assert.equal(error.code, 2);
      assert.equal(error.stdout, '');
      assert.equal(
        error.stderr,
        'Error: API base must be a non-empty string\n',
      );
      return true;
    },
  );
});

test('argument parse errors use exit code 2 without stack traces', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const dataDir = path.join(temporaryRoot, 'plugin-data');

  const cases = [
    {
      arguments: ['status', '--unknown-option'],
      stderr: "Error: Unknown option '--unknown-option'\n",
    },
    {
      arguments: ['status', '--cwd'],
      stderr: "Error: Option '--cwd <value>' argument missing\n",
    },
  ];

  for (const scenario of cases) {
    await assert.rejects(
      execFileAsync(process.execPath, [executable, ...scenario.arguments], {
        env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir },
      }),
      (error) => {
        assert.equal(error.code, 2);
        assert.equal(error.stdout, '');
        assert.equal(error.stderr, scenario.stderr);
        assert.doesNotMatch(error.stderr, /\n\s+at /);
        return true;
      },
    );
  }
});
