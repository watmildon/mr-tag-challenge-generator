import test from 'node:test';
import assert from 'node:assert/strict';
import { expandQuery, ShortcutError } from '../js/turbo.js';

const WASHINGTON = {
  osm_type: 'relation',
  osm_id: 165479,
  display_name: 'Washington, United States',
  lat: '47.2868352',
  lon: '-120.2126139',
  boundingbox: ['45.5437226', '49.0024392', '-124.8360916', '-116.9174320'],
};
const SOME_NODE = { ...WASHINGTON, osm_type: 'node', osm_id: 42, display_name: 'A node' };

const geocoder = (results) => {
  const calls = [];
  const geocode = async (search) => {
    calls.push(search);
    return results;
  };
  return { geocode, calls };
};

test('geocodeArea becomes an area id, skipping node results', async () => {
  const { geocode, calls } = geocoder([SOME_NODE, WASHINGTON]);
  const { query, resolved } = await expandQuery(
    '{{geocodeArea:Washington State, United States}}->.searchArea;', { geocode });

  assert.equal(query, 'area(id:3600165479)->.searchArea;');
  assert.deepEqual(calls, ['Washington State, United States']);
  assert.equal(resolved[0].displayName, 'Washington, United States');
});

test('way areas use the way offset', async () => {
  const { geocode } = geocoder([{ ...WASHINGTON, osm_type: 'way', osm_id: 5 }]);
  const { query } = await expandQuery('{{geocodeArea:x}}', { geocode });
  assert.equal(query, 'area(id:2400000005)');
});

test('a repeated shortcut is only looked up once', async () => {
  const { geocode, calls } = geocoder([WASHINGTON]);
  const { query } = await expandQuery('{{geocodeArea:WA}};{{geocodeArea:WA}}', { geocode });
  assert.equal(query, 'area(id:3600165479);area(id:3600165479)');
  assert.equal(calls.length, 1);
});

test('geocodeId, geocodeBbox and geocodeCoords', async () => {
  const { geocode } = geocoder([WASHINGTON]);
  const { query } = await expandQuery(
    '{{geocodeId:WA}} ({{geocodeBbox:WA}}) (around:10,{{geocodeCoords:WA}})', { geocode });
  assert.equal(query,
    'relation(165479) (45.5437226,-124.8360916,49.0024392,-116.9174320) (around:10,47.2868352,-120.2126139)');
});

test('no matching area is an error', async () => {
  const { geocode } = geocoder([SOME_NODE]);
  await assert.rejects(expandQuery('{{geocodeArea:Nowhere}}', { geocode }), ShortcutError);
});

test('constants are substituted and style blocks dropped', async () => {
  const { query } = await expandQuery(
    '{{food=fast_food}}nwr[amenity={{food}}];out;{{style: node { color: red; } }}');
  assert.equal(query, 'nwr[amenity=fast_food];out;');
});

test('relative dates', async () => {
  const now = new Date('2026-01-31T00:00:00Z');
  const { query } = await expandQuery('(newer:"{{date:7 days}}") {{date}}', { now });
  assert.equal(query, '(newer:"2026-01-24T00:00:00.000Z") 2026-01-31T00:00:00.000Z');
});

test('bbox and unknown shortcuts are rejected', async () => {
  await assert.rejects(expandQuery('node({{bbox}});'), /map view/);
  await assert.rejects(expandQuery('{{mystery}}'), /Unsupported/);
});
