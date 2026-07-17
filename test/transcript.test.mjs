import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  extractConversation,
  readTranscriptDelta,
} from '../src/transcript.mjs';

test('readTranscriptDelta returns complete lines and stops at the final newline', async (t) => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'llm-wiki-memory-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const transcriptPath = path.join(temporaryRoot, 'transcript.jsonl');
  const completeLines = [
    JSON.stringify({ message: { role: 'user', content: '¡Hola!' } }),
    JSON.stringify({ message: { role: 'assistant', content: 'Hello.' } }),
  ];
  const completePrefix = `${completeLines.join('\n')}\n`;
  await writeFile(
    transcriptPath,
    `${completePrefix}{"message":{"role":"user","content":"partial`,
  );

  const result = await readTranscriptDelta(transcriptPath, 0);

  assert.deepEqual(result.lines, completeLines);
  assert.equal(result.nextOffset, Buffer.byteLength(completePrefix));
});

test('extractConversation keeps user and assistant text while dropping other records', () => {
  const lines = [
    JSON.stringify({ message: { role: 'user', content: 'Question' } }),
    JSON.stringify({
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'First answer' },
          { type: 'tool_use', name: 'Read' },
          { type: 'text', text: 'Second answer' },
        ],
      },
    }),
    JSON.stringify({ message: { role: 'system', content: 'Instructions' } }),
    JSON.stringify({ message: { role: 'assistant', content: [{ type: 'tool_result', content: 'secret' }] } }),
    '{not valid JSON',
  ];

  assert.deepEqual(extractConversation(lines), [
    { role: 'user', text: 'Question' },
    { role: 'assistant', text: 'First answer\nSecond answer' },
  ]);
});
