// Expands the Overpass Turbo shortcuts ({{geocodeArea:...}} etc.) that plain
// Overpass servers don't understand.

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

const AREA_ID_OFFSET = { relation: 3600000000, way: 2400000000 };

// Same interval lengths Overpass Turbo uses for {{date:...}}
const DATE_UNIT_SECONDS = {
  second: 1,
  minute: 60,
  hour: 3600,
  day: 86400,
  week: 604800,
  month: 2629800, // 30.4375 days
  year: 31557600, // 365.25 days
};

export class ShortcutError extends Error {}

/**
 * Returns a geocoder that looks a place name up on Nominatim and resolves to
 * the list of raw results.
 */
export function nominatimGeocoder(fetchFn = globalThis.fetch.bind(globalThis)) {
  const cache = new Map();
  return (search, signal) => {
    if (!cache.has(search)) {
      const url = `${NOMINATIM_URL}?format=jsonv2&limit=10&q=${encodeURIComponent(search)}`;
      const request = fetchFn(url, { signal, headers: { Accept: 'application/json' } })
        .then((response) => {
          if (!response.ok) {
            throw new ShortcutError(`Nominatim lookup for "${search}" failed (HTTP ${response.status})`);
          }
          return response.json();
        })
        .catch((error) => {
          cache.delete(search);
          throw error;
        });
      cache.set(search, request);
    }
    return cache.get(search);
  };
}

const formatters = {
  geocodeArea(results, search) {
    const match = results.find((r) => r.osm_type in AREA_ID_OFFSET);
    if (!match) throw new ShortcutError(`No area found for "${search}"`);
    return { match, text: `area(id:${AREA_ID_OFFSET[match.osm_type] + Number(match.osm_id)})` };
  },
  geocodeId(results, search) {
    const match = results[0];
    if (!match) throw new ShortcutError(`Nothing found for "${search}"`);
    return { match, text: `${match.osm_type}(${match.osm_id})` };
  },
  geocodeBbox(results, search) {
    const match = results[0];
    if (!match) throw new ShortcutError(`Nothing found for "${search}"`);
    const [south, north, west, east] = match.boundingbox;
    return { match, text: `${south},${west},${north},${east}` };
  },
  geocodeCoords(results, search) {
    const match = results[0];
    if (!match) throw new ShortcutError(`Nothing found for "${search}"`);
    return { match, text: `${match.lat},${match.lon}` };
  },
};

function expandDate(argument, now) {
  const spec = (argument ?? '').trim();
  if (spec === '') return now.toISOString();
  const parsed = /^(-?\d+(?:\.\d+)?)\s*(second|minute|hour|day|week|month|year)s?$/i.exec(spec);
  if (!parsed) throw new ShortcutError(`Can't understand {{date:${argument}}} - expected something like "{{date:6 months}}"`);
  const seconds = Number(parsed[1]) * DATE_UNIT_SECONDS[parsed[2].toLowerCase()];
  return new Date(now.getTime() - seconds * 1000).toISOString();
}

/**
 * Expands Overpass Turbo shortcuts in `query`. Resolves to the plain Overpass
 * QL along with a description of each geocoded place so the caller can show
 * what a name was resolved to.
 */
export async function expandQuery(query, { geocode = nominatimGeocoder(), now = new Date(), signal } = {}) {
  // {{name=value}} constants
  const constants = new Map();
  let expanded = query.replace(/\{\{\s*([A-Za-z_]\w*)\s*=([^}]*)\}\}/g, (_, name, value) => {
    constants.set(name, value.trim());
    return '';
  });
  expanded = expanded.replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (whole, name) =>
    constants.has(name) ? constants.get(name) : whole);

  // MapCSS and data-source shortcuts only matter to the Turbo map
  expanded = expanded.replace(/\{\{\s*(?:style|data)\s*:[\s\S]*?\}\}/g, '');

  expanded = expanded.replace(/\{\{\s*date\s*(?::([^}]*))?\}\}/g, (_, argument) => expandDate(argument, now));

  if (/\{\{\s*(?:bbox|center)\s*\}\}/.test(expanded)) {
    throw new ShortcutError(
      '{{bbox}} and {{center}} depend on the Overpass Turbo map view, which doesn\'t exist here. ' +
      'Use {{geocodeArea:Some Place}} or {{geocodeBbox:Some Place}} instead.');
  }

  const resolved = [];
  const geocodeShortcut = /\{\{\s*(geocodeArea|geocodeId|geocodeBbox|geocodeCoords)\s*:([^}]*)\}\}/g;
  const replacements = new Map();
  for (const [whole, shortcut, argument] of expanded.matchAll(geocodeShortcut)) {
    if (replacements.has(whole)) continue;
    const search = argument.trim();
    const { match, text } = formatters[shortcut](await geocode(search, signal), search);
    replacements.set(whole, text);
    resolved.push({
      shortcut,
      search,
      text,
      displayName: match.display_name,
      osmType: match.osm_type,
      osmId: match.osm_id,
    });
  }
  expanded = expanded.replace(geocodeShortcut, (whole) => replacements.get(whole));

  const leftover = /\{\{[\s\S]*?\}\}/.exec(expanded);
  if (leftover) throw new ShortcutError(`Unsupported Overpass Turbo shortcut: ${leftover[0]}`);

  return { query: expanded, resolved };
}
