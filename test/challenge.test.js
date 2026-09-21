import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildChallenge, parseTagRows, serializeTasks, TagChangeError } from '../js/challenge.js';

const osmtogeojson = createRequire(import.meta.url)('../vendor/osmtogeojson.js');

const DRIVE_THROUGH = { setTags: { drive_through: 'yes' }, unsetTags: [] };

const square = [
  { lat: 47, lon: -122 }, { lat: 47, lon: -121.9 }, { lat: 47.1, lon: -121.9 },
  { lat: 47.1, lon: -122 }, { lat: 47, lon: -122 },
];

const response = (...elements) => ({ version: 0.6, elements });

test('parseTagRows splits rows into set and unset', () => {
  const rows = [
    { action: 'set', key: ' drive_through ', value: ' yes ' },
    { action: 'remove', key: 'fixme', value: 'ignored' },
    { action: 'set', key: '', value: '' },
  ];
  assert.deepEqual(parseTagRows(rows), { setTags: { drive_through: 'yes' }, unsetTags: ['fixme'] });
});

test('parseTagRows rejects bad input', () => {
  assert.throws(() => parseTagRows([]), TagChangeError);
  assert.throws(() => parseTagRows([{ action: 'set', key: 'a', value: '' }]), /needs a value/);
  assert.throws(() => parseTagRows([{ action: 'set', key: '', value: 'yes' }]), /needs a tag key/);
  assert.throws(() => parseTagRows([
    { action: 'set', key: 'a', value: '1' },
    { action: 'remove', key: 'a', value: '' },
  ]), /more than once/);
});

test('a node becomes a tag fix task in the mr-cli shape', () => {
  const { tasks } = buildChallenge(
    response({ type: 'node', id: 1, lat: 47.5, lon: -122.3, tags: { amenity: 'fast_food', name: 'Dick\'s' } }),
    DRIVE_THROUGH, osmtogeojson);

  assert.deepEqual(tasks, [{
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { amenity: 'fast_food', name: 'Dick\'s', '@id': 'node/1' },
      geometry: { type: 'Point', coordinates: [-122.3, 47.5] },
    }],
    cooperativeWork: {
      meta: { version: 2, type: 1 },
      operations: [{
        operationType: 'modifyElement',
        data: { id: 'node/1', operations: [{ operation: 'setTags', data: { drive_through: 'yes' } }] },
      }],
    },
  }]);
});

test('closed ways from `out geom` become polygons', () => {
  const { tasks } = buildChallenge(
    response({ type: 'way', id: 2, nodes: [1, 2, 3, 4, 1], geometry: square, tags: { amenity: 'fast_food', building: 'yes' } }),
    DRIVE_THROUGH, osmtogeojson);
  assert.equal(tasks[0].features[0].geometry.type, 'Polygon');
  assert.equal(tasks[0].cooperativeWork.operations[0].data.id, 'way/2');
});

test('multipolygon relations get their own task but their member ways do not', () => {
  const { tasks } = buildChallenge(
    response({
      type: 'relation', id: 3,
      members: [{ type: 'way', ref: 30, role: 'outer', geometry: square }],
      tags: { type: 'multipolygon', amenity: 'fast_food' },
    }),
    DRIVE_THROUGH, osmtogeojson);
  assert.deepEqual(tasks.map((task) => task.features[0].properties['@id']), ['relation/3']);
  assert.match(tasks[0].features[0].geometry.type, /Polygon$/);
});

test('relations osmtogeojson has no feature for fall back to their member ways', () => {
  const { tasks } = buildChallenge(
    response({
      type: 'relation', id: 4,
      members: [
        { type: 'way', ref: 40, role: '', geometry: square.slice(0, 3) },
        { type: 'node', ref: 41, role: 'stop', lat: 47, lon: -122 },
      ],
      tags: { type: 'site', site: 'parking' },
    }),
    { setTags: { access: 'customers' }, unsetTags: [] }, osmtogeojson);
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0].features[0].geometry, {
    type: 'MultiLineString',
    coordinates: [[[-122, 47], [-121.9, 47], [-121.9, 47.1]]],
  });
});

test('untagged elements pulled in by recursion are not tasks', () => {
  const { tasks } = buildChallenge(
    response(
      { type: 'way', id: 5, nodes: [51, 52], tags: { highway: 'service' } },
      { type: 'node', id: 51, lat: 47, lon: -122 },
      { type: 'node', id: 52, lat: 47.1, lon: -122 }),
    { setTags: { service: 'drive-through' }, unsetTags: [] }, osmtogeojson);
  assert.deepEqual(tasks.map((task) => task.features[0].properties['@id']), ['way/5']);
  assert.equal(tasks[0].features[0].geometry.type, 'LineString');
});

test('elements that already match are skipped, and only real changes are listed', () => {
  const changes = { setTags: { drive_through: 'yes', takeaway: 'yes' }, unsetTags: ['fixme', 'note'] };
  const { tasks, unchanged } = buildChallenge(
    response(
      { type: 'node', id: 6, lat: 1, lon: 1, tags: { drive_through: 'yes', takeaway: 'yes' } },
      { type: 'node', id: 7, lat: 1, lon: 1, tags: { drive_through: 'yes', takeaway: 'no', fixme: 'check' } }),
    changes, osmtogeojson);

  assert.deepEqual(unchanged, ['node/6']);
  assert.deepEqual(tasks[0].cooperativeWork.operations[0].data.operations, [
    { operation: 'setTags', data: { takeaway: 'yes' } },
    { operation: 'unsetTags', data: ['fixme'] },
  ]);
});

test('elements without geometry are reported', () => {
  const { tasks, noGeometry } = buildChallenge(
    response({ type: 'way', id: 8, tags: { amenity: 'fast_food' } }), DRIVE_THROUGH, osmtogeojson);
  assert.deepEqual(tasks, []);
  assert.deepEqual(noGeometry, ['way/8']);
});

test('serializeTasks writes one record per line', () => {
  const tasks = [{ type: 'FeatureCollection', features: [] }, { type: 'FeatureCollection', features: [] }];
  assert.equal(serializeTasks(tasks),
    '\u001e{"type":"FeatureCollection","features":[]}\n\u001e{"type":"FeatureCollection","features":[]}\n');
  assert.equal(serializeTasks(tasks, { recordSeparator: false }).includes('\u001e'), false);
});
