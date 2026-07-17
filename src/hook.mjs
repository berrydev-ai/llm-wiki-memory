#!/usr/bin/env node

import { pathToFileURL } from 'node:url';

import { captureSession } from './capture.mjs';
import { createHookLogger } from './logging.mjs';
import { retrieveContext } from './retrieval.mjs';

/**
 * Handle one Claude Code capture or SessionStart hook request.
 *
 * @param {'capture' | 'session-start'} mode Hook operation.
 * @param {{cwd: string, session_id: string, transcript_path: string, hook_event_name: string}} input Claude hook input.
 * @param {Record<string, string | undefined>} environment Process environment values.
 * @param {ReturnType<typeof createHookLogger>} [logger] Hook logger; defaults to a no-op.
 * @returns {Promise<{hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: string}} | null>} Claude hook output, if any.
 */
export async function handleHook(mode, input, environment, logger = createHookLogger({})) {
  const dataDir = environment.CLAUDE_PLUGIN_DATA;

  if (mode === 'capture') {
    if (!dataDir) throw new Error('CLAUDE_PLUGIN_DATA is required');
    const result = await captureSession({
      cwd: input.cwd,
      dataDir,
      sessionId: input.session_id,
      transcriptPath: input.transcript_path,
      hookEvent: input.hook_event_name,
    });
    logger.info('capture response', result);
    return null;
  }

  if (mode === 'session-start') {
    if (!dataDir) {
      logger.warn('session-start skipped', {
        reason: 'CLAUDE_PLUGIN_DATA is not set',
      });
      return null;
    }
    try {
      const context = await retrieveContext({
        cwd: input.cwd,
        dataDir,
        token: environment.LLM_WIKI_API_TOKEN,
      });
      if (!context) {
        logger.info('session-start response', { additionalContext: null });
        return null;
      }
      const output = {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: context,
        },
      };
      logger.info('session-start response', {
        additionalContextCharacters: context.length,
      });
      logger.debug('session-start response payload', { output });
      return output;
    } catch (error) {
      logger.warn('session-start failed open', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  throw new Error(`Unknown hook mode: ${mode}`);
}

async function main(logger) {
  const mode = process.argv[2];
  if (mode !== 'capture' && mode !== 'session-start') {
    throw new Error('Usage: hook.mjs <capture|session-start>');
  }

  process.stdin.setEncoding('utf8');
  let serializedInput = '';
  for await (const chunk of process.stdin) serializedInput += chunk;
  const input = JSON.parse(serializedInput);
  logger.info(`${mode} request`, {
    hookEvent: input.hook_event_name,
    sessionId: input.session_id,
    cwd: input.cwd,
    transcriptPath: input.transcript_path,
  });
  logger.debug(`${mode} request payload`, { input });
  const output = await handleHook(mode, input, process.env, logger);
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
  await logger.flush();
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  const logger = createHookLogger(process.env);
  main(logger).catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('hook failed', { error: message });
    await logger.flush();
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  });
}
