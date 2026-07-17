import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  renderSourceDocument,
  resolveSourceDirectory,
  writeSourceAtomically,
} from '../src/source.mjs';

test('resolveSourceDirectory keeps safe source keys beneath the Claude source root', () => {
  const wikiRoot = path.join(tmpdir(), 'llm-wiki-memory-wiki');
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');

  assert.equal(
    resolveSourceDirectory(
      {
        wikiRoot,
        sourceKey: 'github.com/berrydev-ai/example',
      },
      capturedAt,
    ),
    path.join(
      wikiRoot,
      'raw',
      'sources',
      'claude-code',
      'github.com',
      'berrydev-ai',
      'example',
      '2026-07-16',
    ),
  );

  assert.throws(
    () =>
      resolveSourceDirectory(
        { wikiRoot, sourceKey: '../outside' },
        capturedAt,
      ),
    /source (?:directory|key)/i,
  );
  assert.throws(
    () =>
      resolveSourceDirectory(
        { wikiRoot, sourceKey: path.join(path.parse(wikiRoot).root, 'outside') },
        capturedAt,
      ),
    /source (?:directory|key)/i,
  );

  for (const sourceKey of [
    '',
    '.',
    '..',
    'github.com//example',
    'github.com/./example',
    'github.com/../example',
  ]) {
    assert.throws(
      () => resolveSourceDirectory({ wikiRoot, sourceKey }, capturedAt),
      /source key/i,
      `source key ${JSON.stringify(sourceKey)}`,
    );
  }
});

test('renderSourceDocument records capture metadata and conversation roles', () => {
  const document = renderSourceDocument({
    repositoryKey: 'github.com/berrydev-ai/example',
    sourceKey: 'github.com/berrydev-ai/example',
    sessionId: 'session-123',
    hookEvent: 'PreCompact',
    capturedAt: new Date('2026-07-16T12:34:56.000Z'),
    startByte: 0,
    endByte: 123,
    contentHash: 'abc123',
    conversation: [
      { role: 'user', text: 'Where is the config?' },
      { role: 'assistant', text: 'It is in plugin data.' },
    ],
  });

  assert.equal(
    document,
    `---
repository_key: "github.com/berrydev-ai/example"
source_key: "github.com/berrydev-ai/example"
session_id: "session-123"
hook_event: "PreCompact"
captured_at: "2026-07-16T12:34:56.000Z"
start_byte: 0
end_byte: 123
content_hash: "abc123"
---

## User

Where is the config?

## Assistant

It is in plugin data.
`,
  );
});

test('writeSourceAtomically creates one immutable Markdown source', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const mapping = { wikiRoot, sourceKey: 'github.com/berrydev-ai/example' };
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');
  const filename = 'session-123-0-123-abc123.md';
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });

  const sourcePath = await writeSourceAtomically({
    mapping,
    capturedAt,
    filename,
    document: 'first source\n',
  });
  await writeSourceAtomically({
    mapping,
    capturedAt,
    filename,
    document: 'replacement source\n',
  });

  const sourceDirectory = resolveSourceDirectory(mapping, capturedAt);
  assert.equal(sourcePath, path.join(sourceDirectory, filename));
  assert.equal(await readFile(sourcePath, 'utf8'), 'first source\n');
  assert.deepEqual(await readdir(sourceDirectory), [filename]);
});

test('writeSourceAtomically rejects filenames outside the source directory', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const mapping = { wikiRoot, sourceKey: 'github.com/berrydev-ai/example' };
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });

  for (const filename of [
    '../outside.md',
    path.join(path.parse(wikiRoot).root, 'outside.md'),
  ]) {
    await assert.rejects(
      writeSourceAtomically({
        mapping,
        capturedAt,
        filename,
        document: 'unsafe source\n',
      }),
      /source file/i,
    );
  }
});

test('writeSourceAtomically rejects symlinks that escape the source tree', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');
  const filename = 'session-123-0-123-abc123.md';

  const cases = [
    {
      name: 'source root',
      prepare: async (wikiRoot, outsideRoot) => {
        await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
        await symlink(
          outsideRoot,
          path.join(wikiRoot, 'raw', 'sources', 'claude-code'),
          'dir',
        );
        return path.join(
          outsideRoot,
          'github.com',
          'berrydev-ai',
          'example',
          '2026-07-16',
          filename,
        );
      },
    },
    {
      name: 'source-key segment',
      prepare: async (wikiRoot, outsideRoot) => {
        const sourceRoot = path.join(
          wikiRoot,
          'raw',
          'sources',
          'claude-code',
        );
        await mkdir(sourceRoot, { recursive: true });
        await symlink(outsideRoot, path.join(sourceRoot, 'github.com'), 'dir');
        return path.join(
          outsideRoot,
          'berrydev-ai',
          'example',
          '2026-07-16',
          filename,
        );
      },
    },
  ];

  for (const [index, scenario] of cases.entries()) {
    const wikiRoot = path.join(temporaryRoot, `wiki-${index}`);
    const outsideRoot = path.join(temporaryRoot, `outside-${index}`);
    await mkdir(outsideRoot);
    const outsideFile = await scenario.prepare(wikiRoot, outsideRoot);

    await assert.rejects(
      writeSourceAtomically({
        mapping: {
          wikiRoot,
          sourceKey: 'github.com/berrydev-ai/example',
        },
        capturedAt,
        filename,
        document: `${scenario.name} must stay contained\n`,
      }),
      /source directory/i,
    );
    await assert.rejects(stat(outsideFile), { code: 'ENOENT' });
  }
});

test('concurrent source writes preserve the first published content', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const mapping = { wikiRoot, sourceKey: 'github.com/berrydev-ai/example' };
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');
  const filename = 'session-123-0-123-abc123.md';
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });

  const [firstPath, secondPath] = await Promise.all([
    writeSourceAtomically({
      mapping,
      capturedAt,
      filename,
      document: 'first published source\n',
    }),
    writeSourceAtomically({
      mapping,
      capturedAt,
      filename,
      document: `${'second source content '.repeat(2 ** 20)}\n`,
    }),
  ]);

  assert.equal(secondPath, firstPath);
  assert.equal(await readFile(firstPath, 'utf8'), 'first published source\n');
  assert.deepEqual(
    (await readdir(path.dirname(firstPath))).filter((entry) =>
      entry.endsWith('.tmp'),
    ),
    [],
  );
});

test('a stale temporary file does not block source publication', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const wikiRoot = path.join(temporaryRoot, 'wiki');
  const mapping = { wikiRoot, sourceKey: 'github.com/berrydev-ai/example' };
  const capturedAt = new Date('2026-07-16T12:34:56.000Z');
  const filename = 'session-123-0-123-abc123.md';
  const sourceDirectory = resolveSourceDirectory(mapping, capturedAt);
  await mkdir(sourceDirectory, { recursive: true });
  await writeFile(path.join(sourceDirectory, `${filename}.tmp`), 'stale\n');

  const sourcePath = await writeSourceAtomically({
    mapping,
    capturedAt,
    filename,
    document: 'fresh source\n',
  });

  assert.equal(await readFile(sourcePath, 'utf8'), 'fresh source\n');
  assert.deepEqual((await readdir(sourceDirectory)).sort(), [
    filename,
    `${filename}.tmp`,
  ]);
});
