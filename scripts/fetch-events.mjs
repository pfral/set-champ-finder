// Fetches every upcoming Disney Lorcana Set Championship, regular and Local
// Qualifier (LQ), from Ravensburger Play Hub and writes a compact snapshot for
// the site to read.
//
// Usage: node scripts/fetch-events.mjs [output path]   (default: events.json)
//
// Play Hub only allows browsers on its own site to call its API, so the public
// site can't fetch it directly. This runs on a schedule in GitHub Actions instead:
// about 27 requests every 30 minutes, however many people visit the site.

import { writeFile } from 'node:fs/promises';

const API_BASE = 'https://api.cloudflare.ravensburgerplay.com/hydraproxy/api/v2';
// Play Hub marks Set Championships by the template each event is made from (an
// event's event_configuration_template), not by its name, which stores choose.
// Template ID for regular Set Championships.
const SET_CHAMP_TEMPLATE_ID = 'b6f02bc3-b546-4672-94e3-d1e7d5d075a3';
// Template ID for Local Qualifier (LQ) Set Championships. LQs follow the same
// dates and rules as other Set Championships, with different prizing, at stores
// selected to run one.
const LQ_TEMPLATE_ID = '5cefb083-2816-423d-826a-f1657cc7024a';
const PAGE_SIZE = 100;
const MAX_PAGES = 200; // safety stop
const DELAY_MS = 300; // pause between requests, to go easy on the API

const output = process.argv[2] || 'events.json';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (response.ok) return response.json();
    if (attempt >= 3 || response.status < 500) {
      throw new Error(`Play Hub returned ${response.status} ${response.statusText} for ${url}`);
    }
    await sleep(2000 * attempt);
  }
}

// Every template ID behind Play Hub's own "Drivable Set Championships" quick
// filter (on Dec 11, 2026: the regular and LQ templates), plus the two known IDs
// in case the filter is missing, renamed or drops one.
async function getChampionshipTemplateIds() {
  const ids = new Set([SET_CHAMP_TEMPLATE_ID, LQ_TEMPLATE_ID]);
  try {
    const filters = await getJson(API_BASE + '/events/quick-filters/?game_slug=disney-lorcana');
    const config = filters.find((item) => item.name === 'Drivable Set Championships')?.filter_config;
    if (!config) console.warn('Quick filter not found; using the known template IDs.');
    const listed = [...(config?.eventConfigurationTemplateIds || []), config?.eventConfigurationTemplateId].filter(Boolean);
    for (const id of listed) {
      if (!ids.has(id)) console.warn(`The quick filter lists a new template, ${id}; fetching it as regular Set Championships.`);
      ids.add(id);
    }
  } catch (error) {
    console.warn('Could not read quick filters; using the known template IDs.', error.message);
  }
  return [...ids];
}

const templateName = (id) =>
  id === LQ_TEMPLATE_ID ? 'LQ Set Championship' : id === SET_CHAMP_TEMPLATE_ID ? 'Set Championship' : 'Template ' + id;

function startOfTodayUtc() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

// Keeps only what the page shows. Returns null for events it can't place on a map.
function normalizeEvent(raw) {
  if (raw.event_is_online || raw.is_test_event || raw.is_template) return null;
  const store = raw.store || {};
  const coordinates = raw.coordinates?.coordinates || [];
  const lat = Number(raw.latitude ?? store.latitude ?? coordinates[1]);
  const lon = Number(raw.longitude ?? store.longitude ?? coordinates[0]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !raw.start_datetime) return null;

  return {
    id: raw.id,
    title: raw.name || 'Set Championship',
    venue: store.name || 'Event venue',
    city: [store.city, store.state, store.country].filter(Boolean).join(', '),
    date: raw.start_datetime,
    timezone: raw.timezone || null,
    costCents: Number(raw.cost_in_cents) || 0,
    currency: raw.currency || 'USD',
    registered: raw.registered_user_count ?? raw.starting_player_count ?? 0,
    capacity: raw.capacity || null,
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    ...(raw.event_configuration_template === LQ_TEMPLATE_ID ? { type: 'lq' } : {}), // regular events leave it out
  };
}

// Every upcoming event made from one template, page by page.
async function fetchTemplate(templateId, name) {
  const params = new URLSearchParams({
    game_slug: 'disney-lorcana',
    display_statuses: 'upcoming',
    start_date_after: startOfTodayUtc(),
    event_configuration_template_id: templateId,
    page_size: String(PAGE_SIZE),
  });

  const raw = [];
  let total = Infinity;
  for (let page = 1; raw.length < total && page <= MAX_PAGES; page++) {
    params.set('page', String(page));
    const data = await getJson(API_BASE + '/events/?' + params);
    const results = data.results || [];
    total = Number(data.total ?? data.count ?? results.length);
    raw.push(...results);
    console.log(`${name} page ${page}: ${raw.length} / ${total}`);
    if (results.length === 0) break;
    await sleep(DELAY_MS);
  }
  // Refuse to publish a badly short snapshot; the last good one stays live.
  if (raw.length < total * 0.9) throw new Error(`Only got ${raw.length} of ${total} ${name} events; not writing a snapshot.`);
  return raw;
}

async function main() {
  const raw = [];
  for (const id of await getChampionshipTemplateIds()) raw.push(...(await fetchTemplate(id, templateName(id))));

  const seen = new Set();
  const events = raw
    .map(normalizeEvent)
    .filter((event) => event && !seen.has(event.id) && seen.add(event.id))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (events.length === 0) throw new Error('Play Hub returned no events; not writing a snapshot.');

  const snapshot = { generatedAt: new Date().toISOString(), source: 'Ravensburger Play Hub', count: events.length, events };
  await writeFile(output, JSON.stringify(snapshot));
  console.log(`Wrote ${events.length} events to ${output}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
