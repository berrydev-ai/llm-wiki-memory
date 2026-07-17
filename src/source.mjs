import { randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  realpath,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

const SOURCE_ROOT_SEGMENTS = ['raw', 'sources', 'claude-code'];

function isContained(parent, candidate) {
  return candidate.startsWith(`${parent}${path.sep}`);
}

function unsafeSourceDirectory() {
  return new Error('Source directory must not traverse symbolic links');
}

function sourceKeySegments(sourceKey) {
  if (typeof sourceKey !== 'string' || !sourceKey) {
    throw new Error('Source key must contain safe path segments');
  }

  const segments = sourceKey.split(/[\\/]/);
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        !/^[a-zA-Z0-9._-]+$/.test(segment),
    )
  ) {
    throw new Error('Source key must contain safe path segments');
  }
  return segments;
}

async function validateDirectoryComponent(directory, createMissing) {
  let metadata;
  try {
    metadata = await lstat(directory);
  } catch (error) {
    if (error.code !== 'ENOENT' || !createMissing) throw error;
    try {
      await mkdir(directory);
    } catch (mkdirError) {
      if (mkdirError.code !== 'EEXIST') throw mkdirError;
    }
    metadata = await lstat(directory);
  }

  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw unsafeSourceDirectory();
  }
}

async function validateRealSourceDirectory(mapping, directory, createMissing) {
  const wikiRoot = path.resolve(mapping.wikiRoot);
  const canonicalWikiRoot = await realpath(wikiRoot);
  const relativeDirectory = path.relative(wikiRoot, directory);
  if (
    !relativeDirectory ||
    relativeDirectory === '..' ||
    relativeDirectory.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeDirectory)
  ) {
    throw unsafeSourceDirectory();
  }

  let current = wikiRoot;
  for (const segment of relativeDirectory.split(path.sep)) {
    current = path.join(current, segment);
    await validateDirectoryComponent(current, createMissing);
    const canonicalCurrent = await realpath(current);
    if (!isContained(canonicalWikiRoot, canonicalCurrent)) {
      throw unsafeSourceDirectory();
    }
  }

  const sourceRoot = path.resolve(wikiRoot, ...SOURCE_ROOT_SEGMENTS);
  const canonicalSourceRoot = await realpath(sourceRoot);
  const canonicalDirectory = await realpath(directory);
  if (
    !isContained(canonicalWikiRoot, canonicalSourceRoot) ||
    !isContained(canonicalSourceRoot, canonicalDirectory)
  ) {
    throw unsafeSourceDirectory();
  }
}

async function sourceFileExists(sourcePath) {
  let metadata;
  try {
    metadata = await lstat(sourcePath);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }

  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error('Source file must be a regular file');
  }
  return true;
}

/**
 * Resolve the date-partitioned directory for a mapped Claude Code source.
 *
 * @param {{wikiRoot: string, sourceKey: string}} mapping Repository source mapping.
 * @param {Date} date Capture time used for the UTC date partition.
 * @returns {string} Absolute source directory beneath the mapped Wiki root.
 */
export function resolveSourceDirectory(mapping, date) {
  const sourceRoot = path.resolve(mapping.wikiRoot, ...SOURCE_ROOT_SEGMENTS);
  const sourceDirectory = path.resolve(
    sourceRoot,
    ...sourceKeySegments(mapping.sourceKey),
  );

  if (!isContained(sourceRoot, sourceDirectory)) {
    throw new Error('Source directory must remain beneath the Claude source root');
  }

  const dateDirectory = path.resolve(
    sourceDirectory,
    date.toISOString().slice(0, 10),
  );
  if (!isContained(sourceDirectory, dateDirectory)) {
    throw new Error('Source directory must remain beneath the mapped source key');
  }

  return dateDirectory;
}

/**
 * Render one immutable transcript delta as a Markdown source document.
 *
 * @param {{repositoryKey: string, sourceKey: string, sessionId: string, hookEvent: string, capturedAt: Date, startByte: number, endByte: number, contentHash: string, conversation: Array<{role: 'user' | 'assistant', text: string}>}} input Capture metadata and retained conversation.
 * @returns {string} Markdown source with YAML frontmatter.
 */
export function renderSourceDocument(input) {
  const frontmatter = [
    '---',
    `repository_key: ${JSON.stringify(input.repositoryKey)}`,
    `source_key: ${JSON.stringify(input.sourceKey)}`,
    `session_id: ${JSON.stringify(input.sessionId)}`,
    `hook_event: ${JSON.stringify(input.hookEvent)}`,
    `captured_at: ${JSON.stringify(input.capturedAt.toISOString())}`,
    `start_byte: ${input.startByte}`,
    `end_byte: ${input.endByte}`,
    `content_hash: ${JSON.stringify(input.contentHash)}`,
    '---',
  ].join('\n');
  const body = input.conversation
    .map(
      ({ role, text }) =>
        `## ${role === 'user' ? 'User' : 'Assistant'}\n\n${text}`,
    )
    .join('\n\n');

  return `${frontmatter}\n\n${body}\n`;
}

/**
 * Persist one Markdown source through a complete temporary file and atomic link.
 *
 * @param {{mapping: {wikiRoot: string, sourceKey: string}, capturedAt: Date, filename: string, document: string}} input Source destination and contents.
 * @returns {Promise<string>} Final immutable Markdown source path.
 */
export async function writeSourceAtomically(input) {
  const directory = resolveSourceDirectory(input.mapping, input.capturedAt);
  const sourcePath = path.resolve(directory, input.filename);
  if (
    typeof input.filename !== 'string' ||
    input.filename === '.md' ||
    !input.filename.endsWith('.md') ||
    input.filename !== path.basename(input.filename) ||
    input.filename !== path.win32.basename(input.filename) ||
    !isContained(directory, sourcePath)
  ) {
    throw new Error('Source file must remain inside the dated source directory');
  }
  await validateRealSourceDirectory(input.mapping, directory, true);
  if (await sourceFileExists(sourcePath)) return sourcePath;

  const temporaryPath = path.join(
    directory,
    `.${input.filename}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, input.document, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    await validateRealSourceDirectory(input.mapping, directory, false);
    try {
      await link(temporaryPath, sourcePath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await sourceFileExists(sourcePath);
    }
    return sourcePath;
  } finally {
    await unlink(temporaryPath).catch(() => {});
  }
}
