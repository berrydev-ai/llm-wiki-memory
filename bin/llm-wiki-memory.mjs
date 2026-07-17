#!/usr/bin/env node

import { parseArgs } from 'node:util';

import {
  disableRepository,
  enableRepository,
  getRepositoryStatus,
} from '../src/config.mjs';

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'api-base': { type: 'string' },
      cwd: { type: 'string', default: process.cwd() },
      'source-key': { type: 'string' },
      'wiki-project-id': { type: 'string' },
      'wiki-root': { type: 'string' },
    },
    strict: true,
  });
  const [command, ...extraPositionals] = positionals;
  if (!command || extraPositionals.length > 0) {
    throw new Error('Usage: llm-wiki-memory <enable|disable|status> [options]');
  }

  const dataDir = process.env.CLAUDE_PLUGIN_DATA;
  if (!dataDir) throw new Error('CLAUDE_PLUGIN_DATA is required');

  const commonOptions = { dataDir, cwd: values.cwd };
  if (command === 'enable') {
    if (!values['wiki-root']) {
      throw new Error('enable requires --wiki-root <absolute-path>');
    }
    await enableRepository({
      ...commonOptions,
      wikiRoot: values['wiki-root'],
      sourceKey: values['source-key'],
      wikiProjectId: values['wiki-project-id'],
      apiBase: values['api-base'],
    });
    const status = await getRepositoryStatus(commonOptions);
    process.stdout.write(`Enabled repository: ${status.repository.key}\n`);
    return;
  }

  if (command === 'disable') {
    await disableRepository(commonOptions);
    const status = await getRepositoryStatus(commonOptions);
    process.stdout.write(`Disabled repository: ${status.repository.key}\n`);
    return;
  }

  if (command === 'status') {
    const status = await getRepositoryStatus(commonOptions);
    const lines = [
      `Repository: ${status.repository.key}`,
      `Status: ${status.enabled ? 'enabled' : 'disabled'}`,
    ];
    if (status.mapping) {
      lines.push(`Wiki root: ${status.mapping.wikiRoot}`);
      lines.push(`Source key: ${status.mapping.sourceKey}`);
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/\. To specify a positional argument[\s\S]*$/, '');
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 2;
});
