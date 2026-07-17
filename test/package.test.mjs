import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(projectRoot, relativePath), 'utf8'));
}

test('repository exposes one Claude plugin with the required memory hooks', async () => {
  const plugin = await readJson('.claude-plugin/plugin.json');
  const marketplace = await readJson('.claude-plugin/marketplace.json');
  const hookManifest = await readJson('hooks/hooks.json');
  const packageManifest = await readJson('package.json');

  assert.equal(plugin.name, 'llm-wiki-memory');
  assert.equal(marketplace.name, 'berrydev-ai');
  assert.deepEqual(
    marketplace.plugins.map(({ name, source }) => ({ name, source })),
    [{ name: 'llm-wiki-memory', source: './' }],
  );

  assert.deepEqual(
    Object.keys(hookManifest.hooks).sort(),
    ['PreCompact', 'SessionEnd', 'SessionStart'],
  );

  for (const [eventName, registrations] of Object.entries(hookManifest.hooks)) {
    assert.equal(registrations.length, 1, `${eventName} registration count`);
    assert.equal(registrations[0].hooks.length, 1, `${eventName} hook count`);
    const hook = registrations[0].hooks[0];
    assert.equal(hook.type, 'command');
    assert.equal(hook.command, 'node');
    assert.equal(hook.args[0], '${CLAUDE_PLUGIN_ROOT}/src/hook.mjs');
    assert.equal(
      hook.args[1],
      eventName === 'SessionStart' ? 'session-start' : 'capture',
    );
  }

  assert.equal(
    hookManifest.hooks.SessionStart[0].matcher,
    'startup|resume|clear|compact',
  );
  assert.equal(
    Object.hasOwn(hookManifest.hooks.SessionEnd[0].hooks[0], 'timeout'),
    false,
  );
  assert.match(packageManifest.scripts.check, /node scripts\/check\.mjs/);
  assert.doesNotMatch(packageManifest.scripts.check, /node --check src\//);

  const readme = await readFile(path.join(projectRoot, 'README.md'), 'utf8');
  assert.match(readme, /CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS/);
});
