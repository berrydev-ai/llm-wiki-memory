#!/usr/bin/env node

import { pathToFileURL } from 'node:url';

import { captureSession } from './capture.mjs';
import { retrieveContext } from './retrieval.mjs';

/**
 * Handle one Claude Code capture or SessionStart hook request.
 *
 * @param {'capture' | 'session-start'} mode Hook operation.
 * @param {{cwd: string, session_id: string, transcript_path: string, hook_event_name: string}} input Claude hook input.
 * @param {Record<string, string | undefined>} environment Process environment values.
 * @returns {Promise<{hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: string}} | null>} Claude hook output, if any.
 */
export async function handleHook(mode, input, environment) {
  const dataDir = environment.CLAUDE_PLUGIN_DATA;

  if (mode === 'capture') {
    if (!dataDir) throw new Error('CLAUDE_PLUGIN_DATA is required');
    await captureSession({
      cwd: input.cwd,
      dataDir,
      sessionId: input.session_id,
      transcriptPath: input.transcript_path,
      hookEvent: input.hook_event_name,
    });
    return null;
  }

  if (mode === 'session-start') {
    if (!dataDir) return null;
    try {
      const context = await retrieveContext({
        cwd: input.cwd,
        dataDir,
        token: environment.LLM_WIKI_API_TOKEN,
      });
      if (!context) return null;
      return {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: context,
        },
      };
    } catch {
      return null;
    }
  }

  throw new Error(`Unknown hook mode: ${mode}`);
}

async function main() {
  const mode = process.argv[2];
  if (mode !== 'capture' && mode !== 'session-start') {
    throw new Error('Usage: hook.mjs <capture|session-start>');
  }

  process.stdin.setEncoding('utf8');
  let serializedInput = '';
  for await (const chunk of process.stdin) serializedInput += chunk;
  const input = JSON.parse(serializedInput);
  const output = await handleHook(mode, input, process.env);
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  });
}
