import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const hostedRemoteProtocols = new Set(['git:', 'http:', 'https:', 'ssh:']);

function repositoryKey(host, pathname) {
  const path = pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  return host && path ? `${host.toLowerCase()}/${path}` : null;
}

function toSourceKey(key) {
  return key
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .map((segment) => segment.replace(/[^a-zA-Z0-9._-]+/g, '-'))
    .filter(Boolean)
    .join('/');
}

/**
 * Convert a Git remote URL into a clone-independent repository key.
 *
 * @param {string} remote Git remote URL.
 * @returns {string | null} Normalized host/path key, or null for a local path.
 */
export function normalizeRemote(remote) {
  const value = remote.trim();
  if (!value) return null;

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return hostedRemoteProtocols.has(url.protocol)
        ? repositoryKey(url.hostname, url.pathname)
        : null;
    } catch {
      return null;
    }
  }

  if (/^[a-z]:/i.test(value)) return null;

  const scpMatch = value.match(
    /^(?:[^@:/\\\s]+@)?([^@:/\\\s]+):(.+)$/,
  );
  return scpMatch ? repositoryKey(scpMatch[1], scpMatch[2]) : null;
}

/**
 * Resolve a working directory to its stable repository identity.
 *
 * @param {string} cwd Working directory to resolve.
 * @returns {Promise<{ key: string, root: string, sourceKey: string }>} Repository identity.
 */
export async function resolveRepository(cwd) {
  const canonicalCwd = await realpath(cwd);
  let root = canonicalCwd;
  let remote = null;

  try {
    const result = await execFileAsync('git', [
      '-C',
      canonicalCwd,
      'rev-parse',
      '--show-toplevel',
    ]);
    root = await realpath(result.stdout.trim());

    try {
      const origin = await execFileAsync('git', [
        '-C',
        root,
        'config',
        '--get',
        'remote.origin.url',
      ]);
      remote = normalizeRemote(origin.stdout);
    } catch {
      // Repositories without an origin deliberately use their canonical path.
    }
  } catch {
    // Non-Git directories deliberately use their canonical working path.
  }

  const key = remote ?? root;
  return { key, root, sourceKey: toSourceKey(key) };
}
