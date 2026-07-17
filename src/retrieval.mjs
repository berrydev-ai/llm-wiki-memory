import { loadConfig } from './config.mjs';
import { resolveRepository } from './repository.mjs';

const MAX_CONTEXT_CHARACTERS = 6_000;
const SEARCH_RESULT_LIMIT = 5;
const SEARCH_TIMEOUT_MILLISECONDS = 2_000;

function isSearchResult(result) {
  return (
    result &&
    typeof result === 'object' &&
    typeof result.title === 'string' &&
    typeof result.path === 'string' &&
    typeof result.snippet === 'string'
  );
}

function formatSearchResults(results) {
  return results
    .map((result) => [
      `## ${result.title}`,
      `Path: ${result.path}`,
      result.snippet,
    ].join('\n'))
    .join('\n\n')
    .slice(0, MAX_CONTEXT_CHARACTERS);
}

/**
 * Retrieve a small repository-specific context block from LLM Wiki.
 *
 * @param {{cwd: string, dataDir: string, token?: string}} input Retrieval settings.
 * @returns {Promise<string>} Formatted context, or an empty string when retrieval is unavailable.
 */
export async function retrieveContext(input) {
  if (!input.token) return '';

  try {
    const repository = await resolveRepository(input.cwd);
    const config = await loadConfig(input.dataDir);
    const mapping = config.repositories[repository.key];
    if (!mapping?.wikiProjectId) return '';

    const endpoint = new URL(
      `/api/v1/projects/${encodeURIComponent(mapping.wikiProjectId)}/search`,
      mapping.apiBase,
    );
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: `Durable context for repository ${repository.key}`,
        topK: SEARCH_RESULT_LIMIT,
      }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MILLISECONDS),
    });
    if (!response.ok) return '';

    const payload = await response.json();
    if (
      !payload ||
      typeof payload !== 'object' ||
      !Array.isArray(payload.results) ||
      !payload.results.every(isSearchResult)
    ) {
      return '';
    }

    return formatSearchResults(payload.results);
  } catch {
    return '';
  }
}
