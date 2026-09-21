import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureJsonOutput, parseErrorPage, runOverpass, OverpassError } from '../js/overpass.js';

test('ensureJsonOutput leaves json queries alone', () => {
  const query = '[out:json][timeout:25];\nnode(1);out;';
  assert.equal(ensureJsonOutput(query), query);
});

test('ensureJsonOutput replaces other formats', () => {
  assert.equal(ensureJsonOutput('[out:xml][timeout:25];node(1);out;'), '[out:json][timeout:25];node(1);out;');
  assert.equal(ensureJsonOutput('[timeout:25][out:csv(::id, name)];node(1);out;'), '[timeout:25][out:json];node(1);out;');
});

test('ensureJsonOutput adds a missing out setting', () => {
  assert.equal(ensureJsonOutput('node(1);out;'), '[out:json];\nnode(1);out;');
  assert.equal(ensureJsonOutput('[timeout:25];node(1);out;'), '[out:json][timeout:25];node(1);out;');
  assert.equal(
    ensureJsonOutput('// fast food\n/* wa */\n[timeout:25];node(1);out;'),
    '// fast food\n/* wa */\n[out:json][timeout:25];node(1);out;');
});

test('parseErrorPage extracts Overpass errors', () => {
  const page = '<p><strong style="color:#FF0000">Error</strong>: line 1: parse error: Unknown type &quot;nod&quot; </p>';
  assert.deepEqual(parseErrorPage(page), ['line 1: parse error: Unknown type "nod"']);
});

const respondWith = (status, body) => async () => new Response(body, { status });

test('runOverpass posts the query and parses the response', async () => {
  let request;
  const fetchFn = async (url, options) => {
    request = { url, options };
    return new Response('{"elements":[]}');
  };
  const data = await runOverpass('https://example.org/api/interpreter', 'node(1);out;', { fetchFn });

  assert.deepEqual(data, { elements: [] });
  assert.equal(request.url, 'https://example.org/api/interpreter');
  assert.equal(request.options.body.get('data'), 'node(1);out;');
});

test('runOverpass reports syntax errors, rate limits and runtime remarks', async () => {
  const page = '<strong style="color:#FF0000">Error</strong>: line 2: parse error </p>';
  await assert.rejects(runOverpass('u', 'q', { fetchFn: respondWith(400, page) }), /line 2: parse error/);
  await assert.rejects(runOverpass('u', 'q', { fetchFn: respondWith(429, '') }), /rate limiting/);
  await assert.rejects(
    runOverpass('u', 'q', { fetchFn: respondWith(200, '{"elements":[],"remark":"runtime error: Query timed out"}') }),
    (error) => error instanceof OverpassError && /timed out/.test(error.message));
});
