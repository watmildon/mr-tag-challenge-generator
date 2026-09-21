// Builds MapRoulette "tag fix" cooperative tasks, in the same shape that
// `mr cooperative tag` from mr-cli produces.

const COOPERATIVE_TYPE_TAGS = 1;
const RECORD_SEPARATOR = '\u001e';
const MAX_TAG_LENGTH = 255;

export class TagChangeError extends Error {}

/**
 * Validates the rows of the tag editor ({action: 'set'|'remove', key, value})
 * and returns the tag changes as { setTags: {key: value}, unsetTags: [key] }.
 * Completely blank rows are ignored.
 */
export function parseTagRows(rows) {
  const setTags = {};
  const unsetTags = [];
  const seen = new Set();

  for (const row of rows) {
    const key = row.key.trim();
    const value = (row.value ?? '').trim();
    const removing = row.action === 'remove';
    if (key === '' && (removing || value === '')) continue;

    if (key === '') throw new TagChangeError(`The value "${value}" needs a tag key`);
    if (seen.has(key)) throw new TagChangeError(`The key "${key}" appears more than once`);
    if (key.length > MAX_TAG_LENGTH) throw new TagChangeError(`The key "${key}" is longer than ${MAX_TAG_LENGTH} characters`);
    seen.add(key);

    if (removing) {
      unsetTags.push(key);
      continue;
    }
    if (value === '') throw new TagChangeError(`The key "${key}" needs a value`);
    if (value.length > MAX_TAG_LENGTH) throw new TagChangeError(`The value for "${key}" is longer than ${MAX_TAG_LENGTH} characters`);
    setTags[key] = value;
  }

  if (seen.size === 0) throw new TagChangeError('Add at least one tag to set or remove');
  return { setTags, unsetTags };
}

/** The tag operations that would actually change an element with `tags` */
function operationsFor(tags, { setTags, unsetTags }) {
  const operations = [];

  const toSet = Object.fromEntries(
    Object.entries(setTags).filter(([key, value]) => tags[key] !== value));
  if (Object.keys(toSet).length > 0) operations.push({ operation: 'setTags', data: toSet });

  const toUnset = unsetTags.filter((key) => key in tags);
  if (toUnset.length > 0) operations.push({ operation: 'unsetTags', data: toUnset });

  return operations;
}

function boundsCenter({ minlat, minlon, maxlat, maxlon }) {
  return [(minlon + maxlon) / 2, (minlat + maxlat) / 2];
}

/**
 * Geometry for relations that osmtogeojson doesn't turn into a feature of
 * their own (anything but multipolygons and boundaries).
 */
function relationGeometry(element) {
  const lines = (element.members ?? [])
    .filter((member) => member.type === 'way' && member.geometry?.length > 1)
    .map((member) => member.geometry.map(({ lon, lat }) => [lon, lat]));
  if (lines.length > 0) return { type: 'MultiLineString', coordinates: lines };

  if (element.center) return { type: 'Point', coordinates: [element.center.lon, element.center.lat] };
  if (element.bounds) return { type: 'Point', coordinates: boundsCenter(element.bounds) };
  return null;
}

/**
 * Turns an Overpass JSON response into one tag fix task per matched element.
 *
 * Only elements Overpass returned with tags become tasks, so the untagged
 * nodes and member ways pulled in by recursion (`>;`) are left alone.
 */
export function buildChallenge(overpassData, tagChanges, osmtogeojson) {
  const geometries = new Map(
    osmtogeojson(overpassData).features.map((feature) => [feature.id, feature.geometry]));

  const tasks = [];
  const unchanged = [];
  const noGeometry = [];
  const seen = new Set();

  for (const element of overpassData.elements ?? []) {
    if (!element.tags || !['node', 'way', 'relation'].includes(element.type)) continue;
    const id = `${element.type}/${element.id}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const operations = operationsFor(element.tags, tagChanges);
    if (operations.length === 0) {
      unchanged.push(id);
      continue;
    }

    const geometry = geometries.get(id) ?? (element.type === 'relation' ? relationGeometry(element) : null);
    if (!geometry) {
      noGeometry.push(id);
      continue;
    }

    tasks.push({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { ...element.tags, '@id': id },
        geometry,
      }],
      cooperativeWork: {
        meta: { version: 2, type: COOPERATIVE_TYPE_TAGS },
        operations: [{
          operationType: 'modifyElement',
          data: { id, operations },
        }],
      },
    });
  }

  return { tasks, unchanged, noGeometry };
}

/** Line-by-line GeoJSON, by default with RFC 7464 record separators */
export function serializeTasks(tasks, { recordSeparator = true } = {}) {
  const prefix = recordSeparator ? RECORD_SEPARATOR : '';
  return tasks.map((task) => `${prefix}${JSON.stringify(task)}\n`).join('');
}
