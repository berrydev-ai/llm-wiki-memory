import { open } from 'node:fs/promises';

/**
 * Read complete JSONL records added after a byte offset.
 *
 * @param {string} transcriptPath Transcript file path.
 * @param {number} offset Byte offset at which to start reading.
 * @returns {Promise<{lines: string[], nextOffset: number}>} Complete lines and the next safe byte offset.
 */
export async function readTranscriptDelta(transcriptPath, offset) {
  const handle = await open(transcriptPath, 'r');

  try {
    const { size } = await handle.stat();
    if (offset >= size) return { lines: [], nextOffset: offset };

    const buffer = Buffer.alloc(size - offset);
    let bytesRead = 0;

    while (bytesRead < buffer.length) {
      const result = await handle.read(
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        offset + bytesRead,
      );
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }

    const delta = buffer.subarray(0, bytesRead);
    const finalNewline = delta.lastIndexOf(0x0a);
    if (finalNewline === -1) return { lines: [], nextOffset: offset };

    const lines = delta
      .subarray(0, finalNewline)
      .toString('utf8')
      .split('\n')
      .map((line) => line.replace(/\r$/, ''));

    return {
      lines,
      nextOffset: offset + finalNewline + 1,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Extract user and assistant text from complete transcript JSONL records.
 *
 * @param {string[]} lines Complete JSONL records.
 * @returns {Array<{role: 'user' | 'assistant', text: string}>} Text-only conversation entries.
 */
export function extractConversation(lines) {
  const conversation = [];

  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }

    const message = record?.message;
    if (message?.role !== 'user' && message?.role !== 'assistant') continue;

    if (typeof message.content === 'string') {
      conversation.push({ role: message.role, text: message.content });
      continue;
    }

    if (!Array.isArray(message.content)) continue;
    const text = message.content
      .filter(
        (block) => block?.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text)
      .join('\n');
    if (text) conversation.push({ role: message.role, text });
  }

  return conversation;
}
