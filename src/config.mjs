import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { resolveRepository } from './repository.mjs';

const CONFIG_VERSION = 1;
const DEFAULT_API_BASE = 'http://127.0.0.1:19828';

function emptyConfig() {
  return { version: CONFIG_VERSION, repositories: {} };
}

function assertConfig(config) {
  if (
    !config ||
    config.version !== CONFIG_VERSION ||
    !config.repositories ||
    typeof config.repositories !== 'object' ||
    Array.isArray(config.repositories)
  ) {
    throw new Error(`Unsupported or invalid config; expected version ${CONFIG_VERSION}`);
  }

  for (const [repositoryKey, mapping] of Object.entries(config.repositories)) {
    assertRepositoryMapping(mapping, repositoryKey);
  }
}

function isRepositoryMapping(mapping) {
  if (
    !mapping ||
    typeof mapping !== 'object' ||
    Array.isArray(mapping) ||
    typeof mapping.wikiRoot !== 'string' ||
    !path.isAbsolute(mapping.wikiRoot) ||
    typeof mapping.apiBase !== 'string' ||
    !mapping.apiBase ||
    (mapping.wikiProjectId !== undefined &&
      (typeof mapping.wikiProjectId !== 'string' || !mapping.wikiProjectId))
  ) {
    return false;
  }

  try {
    validateSourceKey(mapping.sourceKey);
    return true;
  } catch {
    return false;
  }
}

function assertRepositoryMapping(mapping, repositoryKey) {
  if (isRepositoryMapping(mapping)) return;
  if (
    mapping &&
    typeof mapping === 'object' &&
    Object.hasOwn(mapping, 'apiBase') &&
    (typeof mapping.apiBase !== 'string' || !mapping.apiBase)
  ) {
    throw new Error('API base must be a non-empty string');
  }
  throw new Error(`Invalid repository mapping for ${repositoryKey}`);
}

async function persistConfig(dataDir, config) {
  await mkdir(dataDir, { recursive: true });
  const configPath = path.join(dataDir, 'config.json');
  const temporaryPath = path.join(
    dataDir,
    `.config.json.${process.pid}.${randomUUID()}.tmp`,
  );

  try {
    await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temporaryPath, configPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

async function validateWikiRoot(wikiRoot) {
  if (!path.isAbsolute(wikiRoot)) {
    throw new Error('Wiki root must be an absolute path');
  }

  try {
    const sources = await stat(path.join(wikiRoot, 'raw', 'sources'));
    if (!sources.isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Error('Wiki root must contain an existing raw/sources directory');
  }

  return wikiRoot;
}

function validateSourceKey(sourceKey) {
  if (
    !sourceKey ||
    path.isAbsolute(sourceKey) ||
    path.win32.isAbsolute(sourceKey)
  ) {
    throw new Error('Source key must be a non-empty relative path');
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
    throw new Error('Source key must contain only safe path segments');
  }

  return segments.join('/');
}

/**
 * Load versioned repository mappings from the plugin data directory.
 *
 * @param {string} dataDir Claude plugin data directory.
 * @returns {Promise<{version: 1, repositories: Record<string, object>}>} Stored config.
 */
export async function loadConfig(dataDir) {
  let contents;
  try {
    contents = await readFile(path.join(dataDir, 'config.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyConfig();
    throw error;
  }

  const config = JSON.parse(contents);
  assertConfig(config);
  return config;
}

/**
 * Enable capture for the repository containing the supplied working directory.
 *
 * @param {{dataDir: string, cwd: string, wikiRoot: string, sourceKey?: string, wikiProjectId?: string, apiBase?: string}} options Mapping options.
 * @returns {Promise<{wikiRoot: string, sourceKey: string, wikiProjectId?: string, apiBase: string}>} Saved mapping.
 */
export async function enableRepository(options) {
  const repository = await resolveRepository(options.cwd);
  const wikiRoot = await validateWikiRoot(options.wikiRoot);
  const config = await loadConfig(options.dataDir);
  const mapping = {
    wikiRoot,
    sourceKey: validateSourceKey(options.sourceKey ?? repository.sourceKey),
    ...(options.wikiProjectId
      ? { wikiProjectId: options.wikiProjectId }
      : {}),
    apiBase: options.apiBase ?? DEFAULT_API_BASE,
  };

  assertRepositoryMapping(mapping, repository.key);
  config.repositories[repository.key] = mapping;
  await persistConfig(options.dataDir, config);
  return mapping;
}

/**
 * Remove the mapping for the repository containing the working directory.
 *
 * @param {{dataDir: string, cwd: string}} options Repository lookup options.
 * @returns {Promise<boolean>} True when a mapping was removed.
 */
export async function disableRepository(options) {
  const repository = await resolveRepository(options.cwd);
  const config = await loadConfig(options.dataDir);
  if (!Object.hasOwn(config.repositories, repository.key)) return false;

  delete config.repositories[repository.key];
  await persistConfig(options.dataDir, config);
  return true;
}

/**
 * Report the mapping state for the repository containing the working directory.
 *
 * @param {{dataDir: string, cwd: string}} options Repository lookup options.
 * @returns {Promise<{repository: {key: string, root: string, sourceKey: string}, enabled: boolean, mapping: object | null}>} Repository status.
 */
export async function getRepositoryStatus(options) {
  const repository = await resolveRepository(options.cwd);
  const config = await loadConfig(options.dataDir);
  const mapping = config.repositories[repository.key] ?? null;
  return { repository, enabled: mapping !== null, mapping };
}
