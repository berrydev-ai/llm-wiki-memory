import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { enableRepository } from '../src/config.mjs';
import { retrieveContext } from '../src/retrieval.mjs';

async function createEnabledRepository(t, apiBase, wikiProjectId = 'project/with spaces') {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'llm-wiki-retrieval-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const cwd = path.join(temporaryRoot, 'repository');
  const dataDir = path.join(temporaryRoot, 'plugin-data');
  const wikiRoot = path.join(temporaryRoot, 'wiki-project');
  await mkdir(cwd, { recursive: true });
  await mkdir(path.join(wikiRoot, 'raw', 'sources'), { recursive: true });
  await enableRepository({
    cwd,
    dataDir,
    wikiRoot,
    ...(wikiProjectId ? { wikiProjectId } : {}),
    apiBase,
  });
  return { cwd, dataDir };
}

async function startSearchServer(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    apiBase: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('retrieves bounded context with the documented repository search request', async (t) => {
  let received;
  const searchServer = await startSearchServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received = {
      authorization: request.headers.authorization,
      method: request.method,
      path: request.url,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      ok: true,
      results: [
        {
          title: 'Repository conventions',
          path: 'wiki/repository-conventions.md',
          snippet: 'Use the stable repository key when saving durable notes.',
        },
        {
          title: 'Long project history',
          path: 'wiki/project-history.md',
          snippet: 'x'.repeat(7_000),
        },
      ],
    }));
  });

  try {
    const repository = await createEnabledRepository(t, searchServer.apiBase);
    const context = await retrieveContext({
      ...repository,
      token: 'local-test-token',
    });

    assert.equal(received.authorization, 'Bearer local-test-token');
    assert.equal(received.method, 'POST');
    assert.equal(received.path, '/api/v1/projects/project%2Fwith%20spaces/search');
    assert.equal(received.body.topK, 5);
    assert.match(received.body.query, new RegExp(repository.cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(context, /Repository conventions/);
    assert.match(context, /wiki\/repository-conventions\.md/);
    assert.ok(context.length <= 6_000);
  } finally {
    await searchServer.close();
  }
});

test('does not contact LLM Wiki without both a token and project ID', async (t) => {
  let requests = 0;
  const searchServer = await startSearchServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, results: [] }));
  });

  try {
    const withoutToken = await createEnabledRepository(t, searchServer.apiBase);
    assert.equal(await retrieveContext(withoutToken), '');

    const withoutProjectId = await createEnabledRepository(t, searchServer.apiBase, null);
    assert.equal(await retrieveContext({
      ...withoutProjectId,
      token: 'local-test-token',
    }), '');
    assert.equal(requests, 0);
  } finally {
    await searchServer.close();
  }
});

test('fails open for authentication and response-shape errors', async (t) => {
  let requests = 0;
  const searchServer = await startSearchServer((_request, response) => {
    requests += 1;
    if (requests === 1) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, results: [{ title: 'Incomplete result' }] }));
  });

  try {
    const repository = await createEnabledRepository(t, searchServer.apiBase);
    const input = { ...repository, token: 'rejected-token' };
    assert.equal(await retrieveContext(input), '');
    assert.equal(await retrieveContext(input), '');
  } finally {
    await searchServer.close();
  }
});
