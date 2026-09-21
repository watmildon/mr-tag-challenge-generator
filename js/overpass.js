export const DEFAULT_ENDPOINT = 'https://overpass-api.de/api/interpreter';

export class OverpassError extends Error {}

const LEADING_COMMENTS = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

/**
 * The generator needs JSON back from Overpass, so force [out:json] whatever
 * the query asked for.
 */
export function ensureJsonOutput(query) {
  const outSetting = /\[\s*out\s*:\s*([a-z]+)[^\]]*\]/i.exec(query);
  if (outSetting) {
    if (outSetting[1].toLowerCase() === 'json') return query;
    return query.replace(outSetting[0], '[out:json]');
  }

  // No out setting: join an existing settings statement if there is one
  const start = LEADING_COMMENTS.exec(query)[0].length;
  const separator = query[start] === '[' ? '' : ';\n';
  return `${query.slice(0, start)}[out:json]${separator}${query.slice(start)}`;
}

function decodeEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Pulls the human-readable errors out of Overpass's HTML error page */
export function parseErrorPage(body) {
  return [...body.matchAll(/<strong[^>]*>\s*Error\s*<\/strong>\s*:\s*([^<]+)/g)]
    .map((match) => decodeEntities(match[1].trim()));
}

function describeFailure(status, body) {
  const errors = parseErrorPage(body);
  if (errors.length > 0) return errors.join('\n');
  if (status === 429) return 'The Overpass server is rate limiting you (HTTP 429). Wait a bit, or switch to another server.';
  if (status === 504) return 'The Overpass server is too busy right now (HTTP 504). Try again, or switch to another server.';
  return `The Overpass server answered with HTTP ${status}`;
}

/** Runs plain Overpass QL and resolves to the parsed JSON response */
export async function runOverpass(endpoint, query, { fetchFn = globalThis.fetch.bind(globalThis), signal } = {}) {
  let response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new OverpassError('Could not reach the Overpass server. Check the server URL, and that it allows cross-origin requests.');
  }

  const body = await response.text();
  if (!response.ok) throw new OverpassError(describeFailure(response.status, body));

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new OverpassError('The Overpass server did not return JSON.');
  }

  // Timeouts and out-of-memory come back as HTTP 200 with a remark
  if (data.remark && /error/i.test(data.remark)) throw new OverpassError(data.remark);
  return data;
}
