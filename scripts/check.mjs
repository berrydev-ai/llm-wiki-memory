#!/usr/bin/env node

import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const moduleRoots = ['bin', 'scripts', 'src', 'test'];

async function discoverModules(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const modules = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      modules.push(...await discoverModules(entryPath));
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      modules.push(entryPath);
    }
  }
  return modules;
}

async function main() {
  const modules = (
    await Promise.all(
      moduleRoots.map((root) => discoverModules(path.join(projectRoot, root))),
    )
  ).flat().sort();

  for (const modulePath of modules) {
    await execFileAsync(process.execPath, ['--check', modulePath], {
      cwd: projectRoot,
    });
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
