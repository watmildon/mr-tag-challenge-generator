import { expandQuery, nominatimGeocoder } from './turbo.js';
import { DEFAULT_ENDPOINT, ensureJsonOutput, runOverpass } from './overpass.js';
import { buildChallenge, parseTagRows, serializeTasks } from './challenge.js';

const STORAGE_KEY = 'mr-tag-challenge-generator';
const TABLE_LIMIT = 200;

const EXAMPLE = {
  query: `[out:json][timeout:25];
{{geocodeArea:Washington State, United States}}->.searchArea;
nwr["amenity"="fast_food"][!"drive_through"](area.searchArea);
out geom;`,
  tags: [{ action: 'set', key: 'drive_through', value: 'yes' }],
};

const $ = (id) => document.getElementById(id);
const form = $('generator');
const tagRows = $('tag-rows');
const geocode = nominatimGeocoder();
const numberFormat = new Intl.NumberFormat();

let abortController = null;
let downloadUrl = null;

// --- Saved state -----------------------------------------------------------

function loadState() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
}

function saveState() {
  const state = {
    query: $('query').value,
    endpoint: $('endpoint').value,
    tags: readTagRows(),
    recordSeparator: $('record-separator').checked,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable (private windows); the page works without it
  }
}

// --- Tag rows --------------------------------------------------------------

function addTagRow({ action = 'set', key = '', value = '' } = {}) {
  const row = $('tag-row').content.firstElementChild.cloneNode(true);
  row.querySelector('.tag-action').value = action;
  row.querySelector('.tag-key').value = key;
  row.querySelector('.tag-value').value = value;
  tagRows.append(row);
  syncTagRow(row);
  return row;
}

function syncTagRow(row) {
  const removing = row.querySelector('.tag-action').value === 'remove';
  row.querySelector('.tag-value').hidden = removing;
  row.querySelector('.equals').hidden = removing;
}

function readTagRows() {
  return [...tagRows.children].map((row) => ({
    action: row.querySelector('.tag-action').value,
    key: row.querySelector('.tag-key').value,
    value: row.querySelector('.tag-value').value,
  }));
}

tagRows.addEventListener('change', (event) => {
  if (event.target.matches('.tag-action')) syncTagRow(event.target.closest('.tag-row'));
});

tagRows.addEventListener('click', (event) => {
  if (!event.target.matches('.delete-tag')) return;
  event.target.closest('.tag-row').remove();
  if (tagRows.children.length === 0) addTagRow();
  saveState();
});

$('add-tag').addEventListener('click', () => addTagRow().querySelector('.tag-key').focus());

// --- Status and results ----------------------------------------------------

function clearStatus() {
  $('status').replaceChildren();
}

function addStatus(text, kind = 'info') {
  const item = document.createElement('li');
  item.className = kind;
  item.textContent = text;
  $('status').append(item);
  return item;
}

function count(number, singular, plural = `${singular}s`) {
  return `${numberFormat.format(number)} ${number === 1 ? singular : plural}`;
}

function describeOperations(operations) {
  return operations.map(({ operation, data }) => (operation === 'setTags'
    ? Object.entries(data).map(([key, value]) => `+ ${key}=${value}`)
    : data.map((key) => `− ${key}`))).flat().join(', ');
}

function renderTable(tasks) {
  const rows = tasks.slice(0, TABLE_LIMIT).map((task) => {
    const { properties } = task.features[0];
    const id = properties['@id'];

    const link = document.createElement('a');
    link.href = `https://www.openstreetmap.org/${id}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = id;

    const row = document.createElement('tr');
    const cells = [link, properties.name ?? '', describeOperations(task.cooperativeWork.operations[0].data.operations)];
    for (const content of cells) {
      const cell = document.createElement('td');
      cell.append(content);
      row.append(cell);
    }
    return row;
  });
  $('task-table').replaceChildren(...rows);
  $('table-note').textContent = tasks.length > TABLE_LIMIT ? `(first ${TABLE_LIMIT})` : '';
}

function renderResult({ tasks, unchanged, noGeometry }, sentQuery) {
  const byType = { node: 0, way: 0, relation: 0 };
  for (const task of tasks) byType[task.features[0].properties['@id'].split('/')[0]] += 1;

  $('summary').textContent = `${count(tasks.length, 'task')}: ${count(byType.node, 'node')}, ` +
    `${count(byType.way, 'way')}, ${count(byType.relation, 'relation')}.`;

  const notes = [];
  if (unchanged.length > 0) {
    notes.push(`${count(unchanged.length, 'element')} left out because the tags already match.`);
  }
  if (noGeometry.length > 0) {
    notes.push(`${count(noGeometry.length, 'element')} left out because Overpass sent no geometry. ` +
      'End the query with "out geom;" to include them.');
  }
  $('notes').replaceChildren(...notes.map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));

  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  const file = serializeTasks(tasks, { recordSeparator: $('record-separator').checked });
  downloadUrl = URL.createObjectURL(new Blob([file], { type: 'application/geo+json' }));
  $('download').href = downloadUrl;
  $('download').textContent = `Download challenge file (${count(tasks.length, 'task')})`;

  renderTable(tasks);
  $('sample').textContent = JSON.stringify(tasks[0], null, 2);
  $('sent-query').textContent = sentQuery;
  $('result').hidden = false;
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// --- Generating ------------------------------------------------------------

function setBusy(busy) {
  $('generate').disabled = busy;
  $('cancel').hidden = !busy;
}

async function generate() {
  clearStatus();
  $('result').hidden = true;
  saveState();

  const query = $('query').value.trim();
  if (query === '') throw new Error('Enter an Overpass query first');
  const tagChanges = parseTagRows(readTagRows());
  const endpoint = $('endpoint').value.trim() || DEFAULT_ENDPOINT;

  abortController = new AbortController();
  const { signal } = abortController;

  const expanded = await expandQuery(query, { geocode, signal });
  for (const place of expanded.resolved) {
    addStatus(`“${place.search}” → ${place.displayName} (${place.osmType} ${place.osmId})`, 'done');
  }

  const sentQuery = ensureJsonOutput(expanded.query);
  const running = addStatus('Running the query on Overpass… big areas can take a minute.', 'working');
  const data = await runOverpass(endpoint, sentQuery, { signal });
  running.className = 'done';
  running.textContent = `Overpass returned ${count(data.elements.length, 'element')}.`;

  const challenge = buildChallenge(data, tagChanges, globalThis.osmtogeojson);
  if (challenge.tasks.length === 0) {
    const reason = challenge.unchanged.length > 0 ? 'every element already has these tags'
      : challenge.noGeometry.length > 0 ? 'Overpass sent no geometry. End the query with "out geom;"'
        : 'the query matched nothing';
    throw new Error(`No tasks to create: ${reason}.`);
  }
  renderResult(challenge, sentQuery);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setBusy(true);
  try {
    await generate();
  } catch (error) {
    for (const item of $('status').querySelectorAll('.working')) item.remove();
    addStatus(error.name === 'AbortError' ? 'Cancelled.' : error.message, 'error');
  } finally {
    setBusy(false);
    abortController = null;
  }
});

$('cancel').addEventListener('click', () => abortController?.abort());
form.addEventListener('input', saveState);

// --- Start up --------------------------------------------------------------

const saved = loadState();
$('query').value = saved.query ?? EXAMPLE.query;
$('endpoint').value = saved.endpoint || DEFAULT_ENDPOINT;
$('record-separator').checked = saved.recordSeparator ?? true;
for (const tag of saved.tags?.length ? saved.tags : EXAMPLE.tags) addTagRow(tag);
