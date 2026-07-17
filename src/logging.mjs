import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const LOG_LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
const DEFAULT_LOG_LEVEL = 'info';

/**
 * Normalize a configured log level, falling back to the default.
 *
 * @param {string | undefined} value Configured level, case-insensitive.
 * @returns {'silent' | 'error' | 'warn' | 'info' | 'debug'} Effective level.
 */
export function resolveLogLevel(value) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : '';
  return Object.hasOwn(LOG_LEVELS, normalized) ? normalized : DEFAULT_LOG_LEVEL;
}

function formatLine(level, message, details) {
  const suffix = details === undefined ? '' : ` ${JSON.stringify(details)}`;
  return `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}${suffix}\n`;
}

/**
 * Create an append-only file logger. Entries above the configured level and
 * write failures are dropped, so logging never breaks a hook.
 *
 * @param {{level?: string, filePath?: string}} options Level and destination; without a file path every method is a no-op.
 * @returns {{error: Function, warn: Function, info: Function, debug: Function, flush: () => Promise<void>}} Logger.
 */
export function createLogger(options) {
  const threshold = LOG_LEVELS[resolveLogLevel(options.level)];
  const filePath = options.filePath;
  let pending = Promise.resolve();
  let directoryReady;

  function write(level, message, details) {
    if (!filePath || LOG_LEVELS[level] > threshold) return;
    const line = formatLine(level, message, details);
    pending = pending
      .then(async () => {
        directoryReady ??= mkdir(path.dirname(filePath), { recursive: true });
        await directoryReady;
        await appendFile(filePath, line, { encoding: 'utf8', mode: 0o600 });
      })
      .catch(() => {});
  }

  return {
    error: (message, details) => write('error', message, details),
    warn: (message, details) => write('warn', message, details),
    info: (message, details) => write('info', message, details),
    debug: (message, details) => write('debug', message, details),
    flush: () => pending,
  };
}

/**
 * Create the hook logger from process environment values.
 *
 * Reads `LLM_WIKI_MEMORY_LOG_LEVEL` (silent, error, warn, info, debug;
 * defaults to info) and writes to `LLM_WIKI_MEMORY_LOG_FILE`, or to
 * `${CLAUDE_PLUGIN_DATA}/logs/hook.log` when unset. Without either path the
 * logger is a no-op.
 *
 * @param {Record<string, string | undefined>} environment Process environment values.
 * @returns {ReturnType<typeof createLogger>} Logger.
 */
export function createHookLogger(environment) {
  const filePath = environment.LLM_WIKI_MEMORY_LOG_FILE
    || (environment.CLAUDE_PLUGIN_DATA
      ? path.join(environment.CLAUDE_PLUGIN_DATA, 'logs', 'hook.log')
      : undefined);
  return createLogger({
    level: environment.LLM_WIKI_MEMORY_LOG_LEVEL,
    filePath,
  });
}
