// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Snapshot of every upcoming Set Championship, written by scripts/fetch-events.mjs.
// Play Hub blocks browsers on other sites from calling its API, so the page
// reads this file instead; GitHub Actions refreshes it about every 30 minutes.
const EVENTS_URL = 'events.json';
const PLAY_HUB = 'https://tcg.ravensburgerplay.com';
// Events stay listed this long after they start, in case they're still running.
const STARTED_GRACE_MS = 6 * 60 * 60 * 1000;
const LIST_PAGE_SIZE = 10; // events per page in the list view
const MIN_RADIUS = 10;
const MAX_RADIUS = 500;
const KM_PER_MILE = 1.609344;
// Slider limits in each unit. Kilometres move in steps of 5 so values stay round.
const UNIT_LIMITS = { mi: { min: 10, max: 500, step: 1 }, km: { min: 15, max: 800, step: 5 } };
const UNIT_KEY = 'setchamp-unit';
// Miles where people drive in miles (US, UK, Liberia, Myanmar); kilometres everywhere else.
const MILE_REGIONS = ['US', 'GB', 'LR', 'MM'];

function detectUnit() {
  try {
    const saved = localStorage.getItem(UNIT_KEY);
    if (saved === 'mi' || saved === 'km') return saved;
  } catch {
    // storage blocked: fall back to the browser's region
  }
  const region = (navigator.languages?.[0] || navigator.language || 'en-US').split('-')[1]?.toUpperCase();
  return !region || MILE_REGIONS.includes(region) ? 'mi' : 'km';
}
const SAVED_KEY = 'setchamp-saved';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function readSavedEvents() {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
  } catch {
    return [];
  }
}

const savedEvents = new Set(readSavedEvents());

const state = {
  origin: null, // { lat, lon, label } once the visitor picks a starting point
  radius: 50, // always kept in miles; shown in the chosen unit
  unit: 'mi',
  view: 'list',
  sort: 'date',
  savedOnly: false, // show only events the user has hearted
  weekends: new Set(), // weekend keys (the Friday's date, YYYY-MM-DD) to show; empty means all dates
  skipDays: new Set(), // 'fri', 'sat' or 'sun' to leave out
  eventType: 'all', // 'all', 'set' (regular Set Championships only) or 'lq' (Local Qualifiers only)
  filtersOpen: false,
  fromLink: false, // showing a shared link the visitor hasn't changed yet (not remembered)
  page: 1,
  selected: null,
  loading: true,
  error: null,
  lastUpdated: null,
  nearby: [], // in radius, before the weekend filter (for the weekend counts)
  typeCounts: { set: 0, lq: 0 }, // in radius with every other filter, for the event type counts
  filtered: [],
};

let events = [];
let map;
let eventLayer;
let originMarker;
const eventMarkers = new Map();

const $ = (selector) => document.querySelector(selector);
const addressInput = $('#address-input');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeText(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
}

// Straight-line (great-circle) distance in miles.
function distanceMiles(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// Formats an event date in the event's own time zone.
// A distance in miles, in the chosen unit, rounded for display.
function shownDistance(miles) {
  return Math.round(state.unit === 'km' ? miles * KM_PER_MILE : miles);
}

// The radius in the chosen unit.
function shownRadius() {
  return shownDistance(state.radius);
}

function unitShort() {
  return state.unit === 'km' ? 'km' : 'mi';
}

function unitLong() {
  return state.unit === 'km' ? 'km' : 'miles';
}

function formatDate(iso, timezone) {
  const date = new Date(iso);
  const tz = timezone ? { timeZone: timezone } : {};
  const format = (options) => new Intl.DateTimeFormat('en-US', { ...tz, ...options }).format(date);
  return {
    weekday: format({ weekday: 'short' }).toUpperCase(),
    month: format({ month: 'short' }).toUpperCase(),
    day: format({ day: 'numeric' }),
    full: format({ weekday: 'short', month: 'short', day: 'numeric' }),
    time: format({ hour: 'numeric', minute: '2-digit' }),
  };
}

function formatFee(cents, currency) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(
    (Number(cents) || 0) / 100
  );
}

function zoomForRadius(radius) {
  if (radius <= 10) return 9;
  if (radius <= 25) return 8;
  if (radius <= 50) return 7;
  if (radius <= 100) return 6;
  if (radius <= 250) return 5;
  return 4;
}

// ---------------------------------------------------------------------------
// Event data
// ---------------------------------------------------------------------------

// Set Championships run on Fridays, Saturdays and Sundays, so dates are
// filtered by weekend (Friday to Sunday) and by day of the week.
const EVENT_DAYS = ['fri', 'sat', 'sun'];
const DAY_NAMES = { fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_PLURALS = { fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
const MAX_SKIPPED_DAYS = EVENT_DAYS.length - 1; // always leave at least one day
const WEEKEND_KEY = /^\d{4}-\d{2}-\d{2}$/;

// The event's calendar date and weekday where it takes place, and the weekend it belongs to.
function localDay(iso, timezone) {
  const parts = {};
  try {
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
    })
      .formatToParts(new Date(iso))
      .forEach((part) => (parts[part.type] = part.value));
  } catch {
    return { day: null, weekend: null }; // unknown time zone or bad date
  }
  const day = parts.weekday.slice(0, 3).toLowerCase();
  const offset = EVENT_DAYS.indexOf(day); // days since Friday, or -1 on other days
  if (offset < 0) return { day: day, weekend: null };
  const friday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - offset));
  return { day: day, weekend: friday.toISOString().slice(0, 10) };
}

// "Jan 8–10", or "Apr 30–May 2" across months, from a weekend's Friday.
function weekendLabel(key) {
  const friday = new Date(key + 'T00:00:00Z');
  const sunday = new Date(friday.getTime() + 2 * 24 * 60 * 60 * 1000);
  const month = (date) => date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const end = (month(sunday) === month(friday) ? '' : month(sunday) + ' ') + sunday.getUTCDate();
  return month(friday) + ' ' + friday.getUTCDate() + '–' + end;
}

// Same "12 / 40 spots" wording as before, coloured by how full it is:
// orange when a quarter or fewer of the spots are left (or 3 or fewer), red when full.
function spotsBadge(registered, capacity) {
  if (!capacity) return { text: registered + ' registered', level: '' };
  const left = Math.max(0, capacity - registered);
  const level = left === 0 ? 'full' : left <= Math.max(3, capacity / 4) ? 'low' : '';
  return { text: registered + ' / ' + capacity + ' spots', level };
}

// Adds the display fields the page needs to a snapshot event.
function prepareEvent(event) {
  const registered = event.registered ?? 0;
  const local = localDay(event.date, event.timezone);
  return {
    ...event,
    type: event.type === 'lq' ? 'lq' : 'set', // the snapshot marks only LQs
    day: local.day,
    weekend: local.weekend,
    fee: formatFee(event.costCents, event.currency),
    spots: spotsBadge(registered, event.capacity),
    playHub: PLAY_HUB + '/events/' + event.id,
  };
}

// Loads the worldwide snapshot once; searching and radius changes then filter it locally.
async function loadEvents() {
  state.loading = true;
  state.error = null;
  render();
  try {
    // no-cache: check with the server, so a newer snapshot shows up promptly.
    const response = await fetch(EVENTS_URL, { cache: 'no-cache' });
    if (!response.ok) throw new Error('the event list returned ' + response.status);
    const snapshot = await response.json();
    const cutoff = Date.now() - STARTED_GRACE_MS;
    events = (snapshot.events || [])
      .filter((event) => new Date(event.date).getTime() >= cutoff)
      .map(prepareEvent);
    state.lastUpdated = snapshot.generatedAt ? new Date(snapshot.generatedAt) : null;
    state.loading = false;
    // A link may name weekends that have since passed; drop those.
    const available = new Set(availableWeekends());
    state.weekends.forEach((key) => available.has(key) || state.weekends.delete(key));
    refresh();
    centerOnOrigin(false); // a remembered or linked search: fit the events now that they're here
  } catch (error) {
    state.loading = false;
    state.error = error instanceof Error ? error.message : 'Unable to load events.';
    refresh();
  }
}

// Every weekend with upcoming events anywhere, soonest first. Weekends drop
// off once their last event has started (see STARTED_GRACE_MS).
function availableWeekends() {
  return [...new Set(events.map((event) => event.weekend).filter(Boolean))].sort();
}

// Events within the radius, with saved-only and skipped days applied.
function eventsInRadius() {
  if (!state.origin) return []; // nothing is "nearby" until there's a starting point
  return events
    .map((event) => ({ ...event, distance: distanceMiles(state.origin, event) }))
    .filter((event) => event.distance <= state.radius)
    .filter((event) => !state.savedOnly || savedEvents.has(event.id))
    .filter((event) => !state.skipDays.has(event.day));
}

const inWeekends = (event) => !state.weekends.size || state.weekends.has(event.weekend);
const ofType = (event) => state.eventType === 'all' || event.type === state.eventType;

function hasDateFilters() {
  return state.weekends.size > 0 || state.skipDays.size > 0;
}

// Recomputes distances, applies the radius, saved, date and type filters and sort, then renders.
function refresh() {
  const inRadius = eventsInRadius();
  // Each filter's counts leave out that filter's own choice, so a count matches
  // what tapping that button shows.
  state.nearby = inRadius.filter(ofType);
  // Play Hub marks LQ Set Champs only in the US, so a search outside the US
  // (judged by its nearest event) with no LQs in range gets a note explaining why.
  const nearest = inRadius.reduce((best, event) => (!best || event.distance < best.distance ? event : best), null);
  state.outsideUs = Boolean(nearest) && !nearest.city.endsWith(', US') && !inRadius.some((event) => event.type === 'lq');
  state.typeCounts = { set: 0, lq: 0 };
  inRadius.filter(inWeekends).forEach((event) => state.typeCounts[event.type]++);
  state.filtered = state.nearby
    .filter(inWeekends)
    .sort((a, b) => (state.sort === 'date' ? new Date(a.date) - new Date(b.date) : a.distance - b.distance));
  state.page = Math.min(state.page, Math.max(1, Math.ceil(state.filtered.length / LIST_PAGE_SIZE)));
  if (!state.filtered.some((event) => event.id === state.selected)) state.selected = null;
  syncUrl();
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  renderSummary();
  $('#lq-note').hidden = !state.origin || !state.outsideUs || state.loading;
  renderRadius();
  renderFilters();
  renderStatus();

  const layout = $('#results-layout');
  const empty = $('#empty-state');
  const wasHidden = layout.hidden;
  // Before a starting point is chosen, the list shows a prompt beside the zoomed-out map.
  layout.hidden = Boolean(state.origin) && state.filtered.length === 0;
  // Leaflet measures its container; re-measure after it becomes visible again.
  if (wasHidden && !layout.hidden && map) setTimeout(() => map.invalidateSize(), 0);

  empty.hidden = !state.origin || state.filtered.length !== 0 || state.loading;
  let heading = 'No championships in this radius';
  let message = 'Try widening your travel distance or searching another location.';
  let action = 'Expand to ' + UNIT_LIMITS[state.unit].max + ' ' + unitLong() + ' ';
  if (state.error) {
    heading = 'Could not load event data';
    message = 'Please try again in a moment.';
    action = 'Try again ';
  } else if (state.savedOnly) {
    heading = 'No saved events in this radius';
    message = 'Tap ♡ on an event to save it. Saved events outside your travel radius are not shown.';
    action = 'Show all events ';
  } else if (state.eventType !== 'all' && !hasDateFilters()) {
    heading = 'No ' + (state.eventType === 'lq' ? 'LQ Set Champs' : 'regular Set Champs') + ' in this radius';
    message = state.eventType === 'lq'
      ? 'LQs run only at stores selected to host one. Try a wider travel radius, or show every event type.'
      : 'Try a wider travel radius, or show every event type.';
    action = 'Show all event types ';
  } else if (hasDateFilters()) {
    heading = 'No championships on these dates';
    message = 'Try more weekends, fewer skipped days, or a wider travel radius.';
    action = 'Clear date filters ';
  }
  empty.querySelector('h3').textContent = heading;
  empty.querySelector('p').textContent = message;
  const emptyAction = $('#expand-radius');
  emptyAction.hidden = !state.error && !state.savedOnly && !hasDateFilters() && state.eventType === 'all' && shownRadius() >= UNIT_LIMITS[state.unit].max;
  emptyAction.firstChild.textContent = action;

  renderList();
  updateMap();
}

function renderSummary() {
  const count = state.filtered.length;
  const noun = (state.savedOnly ? 'saved ' : '') + (count === 1 ? 'event' : 'events');
  let summary;
  if (state.loading) summary = 'Loading Set Championships…';
  else if (!state.origin)
    summary = '<strong>' + events.length.toLocaleString('en-US') + ' upcoming Set Championships</strong> listed. Choose a starting point to see those near you.';
  else
    summary = '<strong>' + count + ' ' + noun + '</strong> within ' +
      shownRadius() + ' ' + unitLong() + ' of ' + escapeText(state.origin.label) +
      (state.eventType !== 'all' ? (state.eventType === 'lq' ? ', LQs only' : ', regular Set Champs only') : '') +
      (hasDateFilters() ? ', with date filters' : '');
  $('#results-count').innerHTML = summary;
  renderSavedToggle();
  const mapLocation = $('#map-location');
  mapLocation.hidden = !state.origin;
  if (state.origin) mapLocation.lastElementChild.textContent = state.origin.label;
}

// The count is saved events within the current radius, since those are the ones the toggle can show.
function renderSavedToggle() {
  const toggle = $('#saved-toggle');
  const inRadius = !state.origin ? 0 : events.filter(
    (event) => savedEvents.has(event.id) && distanceMiles(state.origin, event) <= state.radius
  ).length;
  toggle.setAttribute('aria-pressed', String(state.savedOnly));
  toggle.classList.toggle('active', state.savedOnly);
  toggle.querySelector('.saved-heart').textContent = state.savedOnly ? '♥' : '♡';
  $('#saved-count').textContent = inRadius;
  toggle.setAttribute('aria-label', 'Show only saved events (' + inRadius + ' in this radius)');
}

function renderRadius() {
  const range = $('#distance-input');
  const number = $('#distance-number');
  const limits = UNIT_LIMITS[state.unit];
  const value = shownRadius();
  const pct = ((value - limits.min) / (limits.max - limits.min)) * 100;
  for (const input of [range, number]) {
    input.min = limits.min;
    input.max = limits.max;
    input.step = limits.step;
  }
  range.setAttribute('aria-label', 'Maximum travel distance in ' + (state.unit === 'km' ? 'kilometres' : 'miles'));
  number.setAttribute('aria-label', 'Travel radius in ' + (state.unit === 'km' ? 'kilometres' : 'miles'));
  number.value = value;
  range.value = value;
  const middle = state.unit === 'km' ? 400 : 250;
  $('#range-labels').innerHTML = [limits.min, middle, limits.max].map((n) => '<span>' + n + ' ' + unitShort() + '</span>').join('');
  document.querySelectorAll('.unit-button').forEach((button) => {
    const on = button.dataset.unit === state.unit;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  });
  range.style.background =
    'linear-gradient(to right,var(--green) 0%,var(--green) ' + pct + '%,var(--tint) ' + pct + '%,var(--tint) 100%)';
}

// The filter panel's weekend and day buttons, the summary chips under the
// search box, the Filters badge, and whether the panel is open.
function renderFilters() {
  // Rebuilding the buttons would drop keyboard focus; note it to put it back.
  const focusedKey = document.activeElement?.dataset?.focusKey;

  const weekendCounts = new Map();
  state.nearby.forEach((event) => weekendCounts.set(event.weekend, (weekendCounts.get(event.weekend) || 0) + 1));
  $('#weekend-chips').replaceChildren(
    createFilterChip('All dates', 'weekend:all', state.weekends.size === 0, null, () => {
      state.weekends.clear();
      applyFilters();
    }),
    ...availableWeekends().map((key) => {
      const count = weekendCounts.get(key) || 0;
      const label = weekendLabel(key);
      return createFilterChip(label, 'weekend:' + key, state.weekends.has(key), count, () => {
        if (state.weekends.has(key)) state.weekends.delete(key);
        else state.weekends.add(key);
        applyFilters();
      }, label + ', ' + count + (count === 1 ? ' event' : ' events'));
    })
  );

  $('#day-chips').replaceChildren(
    ...EVENT_DAYS.map((day) => {
      const skipped = state.skipDays.has(day);
      const chip = createFilterChip(DAY_NAMES[day], 'day:' + day, skipped, null, () => {
        if (skipped) state.skipDays.delete(day);
        else if (state.skipDays.size < MAX_SKIPPED_DAYS) state.skipDays.add(day);
        else return; // at least one day stays on
        applyFilters();
      }, 'Skip ' + DAY_PLURALS[day]);
      chip.classList.add('skip-chip');
      return chip;
    })
  );

  const typeChoices = [
    ['all', 'All', null, 'All event types'],
    ['set', 'Set Champs', state.typeCounts.set, 'Regular Set Championships only'],
    ['lq', 'LQs only', state.typeCounts.lq, 'Local Qualifier Set Championships only'],
  ];
  $('#type-chips').replaceChildren(
    ...typeChoices.map(([type, label, count, ariaLabel]) => {
      const chip = createFilterChip(label, 'type:' + type, state.eventType === type, count, () => {
        state.eventType = type;
        applyFilters();
      }, ariaLabel + (count === null ? '' : ', ' + count + (count === 1 ? ' event' : ' events')));
      if (type === 'lq') chip.classList.add('lq-chip');
      return chip;
    })
  );

  renderFilterSummary();

  const active = (state.weekends.size ? 1 : 0) + (state.skipDays.size ? 1 : 0) + (state.eventType !== 'all' ? 1 : 0);
  const badge = $('#filters-badge');
  badge.hidden = active === 0;
  badge.textContent = active;
  const filtersButton = $('#filters-button');
  filtersButton.setAttribute('aria-expanded', String(state.filtersOpen));
  filtersButton.setAttribute('aria-label', 'Filters' + (active ? ', ' + active + ' on besides radius' : ''));
  filtersButton.classList.toggle('open', state.filtersOpen);
  $('#filters-panel').hidden = !state.filtersOpen;
  $('#filters-backdrop').hidden = !state.filtersOpen;
  document.body.classList.toggle('filters-open', state.filtersOpen);
  const count = state.filtered.length;
  $('#show-results').textContent = state.loading ? 'Show events' : 'Show ' + count + (count === 1 ? ' event' : ' events');

  if (focusedKey) document.querySelector('[data-focus-key="' + focusedKey + '"]')?.focus();
}

function createFilterChip(label, focusKey, pressed, count, onClick, ariaLabel) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'filter-chip';
  chip.dataset.focusKey = focusKey;
  chip.setAttribute('aria-pressed', String(pressed));
  if (ariaLabel) chip.setAttribute('aria-label', ariaLabel);
  chip.textContent = label;
  if (count !== null) {
    const number = document.createElement('span');
    number.className = 'chip-count';
    number.textContent = '(' + count + ')';
    chip.append(' ', number);
  }
  chip.addEventListener('click', onClick);
  return chip;
}

// Chips under the search box showing what's set. Tapping one opens or closes
// the filter panel; × removes that filter.
function renderFilterSummary() {
  const chips = [summaryChip(shownRadius() + ' ' + unitShort() + ' radius', 'summary:radius')];
  if (state.weekends.size) {
    const keys = [...state.weekends].sort();
    const label = keys.length <= 2 ? keys.map(weekendLabel).join(', ') : keys.length + ' weekends';
    chips.push(summaryChip(label, 'summary:weekends', 'Remove weekend filter', () => state.weekends.clear()));
  }
  if (state.skipDays.size) {
    const label = 'No ' + EVENT_DAYS.filter((day) => state.skipDays.has(day)).map((day) => DAY_NAMES[day]).join(', ');
    chips.push(summaryChip(label, 'summary:days', 'Remove skipped days', () => state.skipDays.clear()));
  }
  if (state.eventType !== 'all') {
    const label = state.eventType === 'lq' ? 'LQs only' : 'Set Champs only';
    chips.push(summaryChip(label, 'summary:type', 'Show all event types', () => (state.eventType = 'all')));
  }
  $('#filter-chips').replaceChildren(...chips);
}

function summaryChip(label, focusKey, removeLabel, onRemove) {
  const chip = document.createElement('span');
  chip.className = 'summary-chip' + (state.filtersOpen ? ' open' : '');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'summary-toggle';
  toggle.dataset.focusKey = focusKey;
  toggle.setAttribute('aria-expanded', String(state.filtersOpen));
  toggle.setAttribute('aria-controls', 'filters-panel');
  toggle.innerHTML =
    escapeText(label) +
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    (state.filtersOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6') + '"></path></svg>';
  toggle.addEventListener('click', () => setFiltersOpen(!state.filtersOpen));
  chip.append(toggle);
  if (onRemove) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'summary-remove';
    remove.setAttribute('aria-label', removeLabel);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      onRemove();
      applyFilters();
      $('#filters-button').focus(); // this chip is gone now
    });
    chip.append(remove);
  }
  return chip;
}

// Listings older than this get a warning instead of the usual "refreshed every 30 minutes" line.
const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

// "12 minutes ago", "7 hours ago", "2 days ago".
function timeAgo(date) {
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes < 1) return 'just now';
  const [value, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
  return value + ' ' + unit + (value === 1 ? '' : 's') + ' ago';
}

function renderStatus() {
  const note = $('#loading-note');
  note.classList.remove('stale');
  if (state.loading) {
    note.textContent = 'Loading Set Championship listings from Ravensburger Play Hub…';
  } else if (state.error) {
    note.textContent = 'Event data is unavailable: ' + state.error;
  } else if (!state.lastUpdated) {
    note.textContent = 'Play Hub listings · Spots may have changed. Verify details on Play Hub.';
  } else {
    const clock = state.lastUpdated.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const age = timeAgo(state.lastUpdated) + ' (' + clock + ')';
    if (Date.now() - state.lastUpdated.getTime() > STALE_AFTER_MS) {
      // The refresh has stalled: say so plainly rather than promise a 30-minute refresh.
      note.classList.add('stale');
      const lead = document.createElement('strong');
      lead.textContent = 'Listings may be out of date.';
      note.replaceChildren(
        lead,
        ' Last updated ' + age + '. Newer events and spot changes may be missing. Check Play Hub for the latest.'
      );
    } else {
      note.textContent =
        'Updated ' + timeAgo(state.lastUpdated) + ' · Spots change often, so verify on Play Hub.';
    }
  }
}

// Keep the age current while the page stays open.
setInterval(() => state.lastUpdated && renderStatus(), 60 * 1000);

function renderList() {
  const list = $('#event-list');
  list.innerHTML = '';
  if (!state.origin) {
    list.append(createStartPrompt());
    return;
  }
  const start = (state.page - 1) * LIST_PAGE_SIZE;
  for (const event of state.filtered.slice(start, start + LIST_PAGE_SIZE)) {
    list.append(createEventCard(event));
  }
  if (state.filtered.length > LIST_PAGE_SIZE) list.append(createPagination(start));
}

// Shown in place of the list until the visitor picks a starting point.
function createStartPrompt() {
  const prompt = document.createElement('div');
  prompt.className = 'start-prompt';
  prompt.innerHTML =
    '<span class="start-prompt-icon" aria-hidden="true">⌖</span>' +
    '<h3>Where are you starting from?</h3>' +
    '<p>Enter a town or ZIP code above' + (locateButton.hidden ? '' : ', or use your current location') +
    ', to see Set Championships within your travel radius.</p>';
  if (!locateButton.hidden) {
    const nearMe = document.createElement('button');
    nearMe.type = 'button';
    nearMe.className = 'start-prompt-button';
    nearMe.textContent = 'Use my location';
    nearMe.addEventListener('click', () => locateButton.click());
    prompt.append(nearMe);
  }
  return prompt;
}

function createEventCard(event) {
  const date = formatDate(event.date, event.timezone);
  const card = document.createElement('article');
  const lq = event.type === 'lq';
  card.className = 'event-card' + (lq ? ' lq' : '') + (state.selected === event.id ? ' selected' : '');
  card.dataset.eventId = event.id;
  card.tabIndex = 0;
  card.setAttribute('aria-label', (lq ? 'Local Qualifier: ' : '') + event.title + ' at ' + event.venue + ', ' + date.full);
  card.innerHTML =
    '<div class="date-tile"><span class="weekday">' + date.weekday + '</span><span class="day">' + date.day + '</span><span class="month">' + date.month + '</span></div>' +
    '<div class="card-main">' +
      '<div class="event-type">' + (lq ? 'Local Qualifier Set Champ' : 'Set Championship') + '</div>' +
      '<h3>' + escapeText(event.title) + '</h3>' +
      '<p class="event-venue"><span>⌖</span>' + escapeText(event.venue) + ' · ' + escapeText(event.city) + '</p>' +
      '<div class="card-bottom">' +
        // Each part keeps its spaces non-breaking, so lines wrap only between parts.
        '<span class="event-detail">' +
          [date.time, event.fee].map((part) => escapeText(part).replace(/ /g, '&nbsp;')).join(' · ') +
          ' <span class="spots-badge ' + event.spots.level + '">' + escapeText(event.spots.text).replace(/ /g, '&nbsp;') + '</span>' +
        '</span>' +
        '<span class="event-distance">' + shownDistance(event.distance) + ' ' + unitShort() + '</span>' +
      '</div>' +
    '</div>' +
    '<a class="card-link" href="' + event.playHub + '" target="_blank" rel="noreferrer" aria-label="View ' + escapeText(event.title) + ' on Play Hub (opens in a new tab)">Play Hub <span aria-hidden="true">↗</span></a>' +
    '<div class="card-actions">' +
      '<button class="save-button" type="button" aria-label="Save ' + escapeText(event.title) + '" aria-pressed="false">♡</button>' +
    '</div>';

  const save = card.querySelector('.save-button');
  setSavedButton(save, savedEvents.has(event.id));

  // Open the link without also selecting the card.
  card.querySelector('.card-link').addEventListener('click', (clickEvent) => clickEvent.stopPropagation());
  card.querySelector('.card-link').addEventListener('keydown', (keyEvent) => keyEvent.stopPropagation());

  card.addEventListener('click', () => selectEvent(event.id));
  card.addEventListener('keydown', (keyEvent) => {
    if (keyEvent.key === 'Enter' || keyEvent.key === ' ') {
      keyEvent.preventDefault();
      selectEvent(event.id);
    }
  });
  save.addEventListener('click', (clickEvent) => {
    clickEvent.stopPropagation();
    const saved = !save.classList.contains('saved');
    setSavedButton(save, saved);
    if (saved) savedEvents.add(event.id);
    else savedEvents.delete(event.id);
    localStorage.setItem(SAVED_KEY, JSON.stringify([...savedEvents]));
    // In saved-only view, an unsaved event drops out of the list.
    if (state.savedOnly && !saved) refresh();
    else renderSavedToggle();
  });
  return card;
}

function setSavedButton(button, saved) {
  button.classList.toggle('saved', saved);
  button.textContent = saved ? '♥' : '♡';
  button.setAttribute('aria-pressed', String(saved));
}

function createPagination(start) {
  const total = state.filtered.length;
  const pageCount = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const first = start + 1;
  const last = Math.min(start + LIST_PAGE_SIZE, total);

  const pagination = document.createElement('nav');
  pagination.className = 'list-pagination';
  pagination.setAttribute('aria-label', 'Event list pages');

  const summary = document.createElement('span');
  summary.className = 'pagination-summary';
  summary.textContent = 'Showing ' + first + '–' + last + ' of ' + total;

  const actions = document.createElement('div');
  actions.className = 'pagination-actions';

  const previous = createPageButton('Previous', 'Previous 10 events', state.page === 1, () => {
    state.page--;
    render();
  });
  const current = document.createElement('span');
  current.className = 'pagination-page';
  current.textContent = state.page + ' / ' + pageCount;
  const next = createPageButton('Next', 'Next 10 events', state.page === pageCount, () => {
    state.page++;
    render();
  });

  actions.append(previous, current, next);
  pagination.append(summary, actions);
  return pagination;
}

function createPageButton(label, ariaLabel, disabled, onClick) {
  const button = document.createElement('button');
  button.className = 'pagination-button';
  button.type = 'button';
  button.setAttribute('aria-label', ariaLabel);
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

function initializeMap() {
  if (!window.L) {
    $('#map-canvas').innerHTML = '<div class="map-unavailable">Map tiles could not load. Check your internet connection.</div>';
    return;
  }
  map = L.map('map-canvas', { zoomControl: false, scrollWheelZoom: true });
  centerOnOrigin(false);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
  }).addTo(map);
  eventLayer = L.layerGroup().addTo(map);
  // Added to the map once there's a starting point (see updateMap).
  originMarker = L.circleMarker([0, 0], {
    radius: 7,
    color: '#fffefa',
    weight: 3,
    fillColor: '#6386bc',
    fillOpacity: 1,
  }).bindTooltip('Your starting location');
}

function updateMap() {
  if (!map) return;
  eventLayer.clearLayers();
  eventMarkers.clear();
  state.filtered.forEach((event, index) => {
    const icon = L.divIcon({
      className: 'custom-event-marker' + (event.type === 'lq' ? ' lq' : '') + (state.selected === event.id ? ' selected' : ''),
      html: '<span><b>' + (index + 1) + '</b></span>',
      iconSize: [30, 38],
      iconAnchor: [15, 30],
    });
    const marker = L.marker([event.lat, event.lon], { icon: icon }).addTo(eventLayer);
    const date = formatDate(event.date, event.timezone);
    marker.bindPopup(
      (event.type === 'lq' ? '<span class="popup-type">Local Qualifier</span>' : '') +
      '<strong>' + escapeText(event.title) + '</strong><br>' +
      escapeText(event.venue) + ' · ' + escapeText(event.city) + '<br>' +
      date.full + ' · ' + date.time + ' · ' + shownDistance(event.distance) + ' ' + unitShort() + ' away' +
      '<a href="' + event.playHub + '" target="_blank" rel="noreferrer">Check event details on Play Hub ↗</a>',
      { maxWidth: 250 } // narrow enough to fit a phone-width map
    );
    marker.on('click', () => selectEvent(event.id));
    eventMarkers.set(event.id, marker);
  });
  if (state.origin) originMarker.setLatLng([state.origin.lat, state.origin.lon]).addTo(map);
  else originMarker.remove();
}

// Before a search the map shows the continental US, where most events are.
const OVERVIEW = { center: [39.5, -98.35], zoom: 4, phoneZoom: 3 };

// Closest the map zooms when fitting a search, so one nearby event doesn't
// zoom down to street level.
const FIT_MAX_ZOOM = 11;

// Shows the search area: zoomed to fit the starting point and the events found,
// or the travel radius if none were found.
function centerOnOrigin(animate = true) {
  if (!map) return;
  if (state.origin) {
    const origin = L.latLng(state.origin.lat, state.origin.lon);
    map.invalidateSize({ pan: false }); // the results area may have just been shown or resized
    const size = map.getSize();
    if (!size.x || !size.y) {
      // The map is hidden, so it can't measure what fits; use a zoom for the radius.
      map.setView(origin, zoomForRadius(state.radius), { animate: false });
      return;
    }
    const bounds = state.filtered.length
      ? L.latLngBounds([origin, ...state.filtered.map((event) => [event.lat, event.lon])])
      : origin.toBounds(state.radius * 1609.34 * 2); // a square as wide as the radius circle
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: FIT_MAX_ZOOM, animate: animate });
  } else {
    const phone = window.matchMedia('(max-width: 620px)').matches;
    map.setView(OVERVIEW.center, phone ? OVERVIEW.phoneZoom : OVERVIEW.zoom, { animate: animate });
  }
}

// Highlights an event in the list and on the map, switching list pages if needed.
function selectEvent(id) {
  state.selected = id;
  const selectedIndex = state.filtered.findIndex((event) => String(event.id) === String(id));
  const selectedPage = Math.floor(selectedIndex / LIST_PAGE_SIZE) + 1;
  const pageChanged = selectedIndex >= 0 && selectedPage !== state.page;

  if (pageChanged) {
    state.page = selectedPage;
    render();
    Array.from(document.querySelectorAll('.event-card'))
      .find((card) => String(card.dataset.eventId) === String(id))
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } else {
    document.querySelectorAll('.event-card').forEach((card) =>
      card.classList.toggle('selected', String(card.dataset.eventId) === String(id))
    );
    eventMarkers.forEach((marker, eventId) =>
      marker.getElement()?.classList.toggle('selected', String(eventId) === String(id))
    );
  }

  const marker = eventMarkers.get(id);
  if (marker) {
    map.panTo(marker.getLatLng(), { animate: true });
    marker.openPopup();
  }
}

// ---------------------------------------------------------------------------
// Location search
// ---------------------------------------------------------------------------

const PHOTON = 'https://photon.komoot.io';
const US_ZIP = /^(\d{5})(?:-\d{4})?$/; // 02134 or 02134-1234

// Looks up a US ZIP code with Zippopotam, which covers every ZIP.
// Returns null if the ZIP doesn't exist; throws if the service can't be reached.
async function geocodeZip(zip) {
  const response = await fetch('https://api.zippopotam.us/us/' + zip);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('ZIP lookup returned ' + response.status);
  const place = (await response.json()).places?.[0];
  if (!place) return null;
  return {
    lat: Number(place.latitude),
    lon: Number(place.longitude),
    label: place['place name'] + ', ' + place['state abbreviation'] + ' ' + zip,
  };
}

// Turns a typed location into coordinates and a short label.
async function geocode(query) {
  const zip = query.match(US_ZIP)?.[1];
  if (zip) {
    let result;
    try {
      result = await geocodeZip(zip);
    } catch {
      result = undefined; // ZIP service unavailable: fall back to Photon below.
    }
    if (result) return result;
    if (result === null) throw new Error('We couldn’t find ZIP code ' + zip + '. Check the number, or try a city and state.');
  }

  // Photon matches postcodes in every country (10001 is also in Spain),
  // so for a ZIP ask for several results and take the US one.
  const url = PHOTON + '/api/?q=' + encodeURIComponent(zip || query) + '&limit=' + (zip ? 10 : 1);
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Location search is temporarily unavailable.');
  const features = (await response.json()).features || [];
  const feature = zip ? features.find((item) => item.properties.countrycode === 'US') : features[0];
  if (!feature) throw new Error('We could not find that location. Try a city, state, or ZIP code.');

  const [lon, lat] = feature.geometry.coordinates;
  const place = feature.properties;
  // Builds a short label like "Cambridge, Massachusetts", skipping duplicates.
  const label =
    [place.name, place.city || place.locality, place.state]
      .filter((part, index, parts) => part && parts.indexOf(part) === index)
      .slice(-2)
      .join(', ') || query;
  return { lat: lat, lon: lon, label: label };
}

// Place types to suggest while typing: towns and regions, not businesses or street addresses.
const SUGGEST_LAYERS = ['city', 'district', 'county', 'state'];
const SUGGEST_MIN_CHARS = 3;
const SUGGEST_DELAY_MS = 250; // wait for a pause in typing before asking

// Returns up to 6 suggestions for partly typed text: { title, detail, origin }.
async function fetchSuggestions(query, signal) {
  const zip = query.match(US_ZIP)?.[1];
  if (zip) {
    const result = await geocodeZip(zip).catch(() => null);
    return result ? [{ title: result.label, detail: 'ZIP code', origin: result }] : [];
  }
  // Partial ZIPs and very short text don't make useful suggestions.
  if (/^[\d-]+$/.test(query) || query.length < SUGGEST_MIN_CHARS) return [];

  const layers = SUGGEST_LAYERS.map((layer) => '&layer=' + layer).join('');
  const response = await fetch(PHOTON + '/api/?q=' + encodeURIComponent(query) + '&limit=10' + layers, {
    headers: { Accept: 'application/json' },
    signal: signal,
  });
  if (!response.ok) return [];
  const seen = new Set();
  const suggestions = [];
  for (const feature of (await response.json()).features || []) {
    const place = feature.properties;
    if (!place.name) continue;
    const isUS = place.countrycode === 'US';
    const detail = [place.name === place.state ? null : place.state, isUS ? null : place.country]
      .filter(Boolean)
      .join(', ');
    const key = place.name + '|' + detail;
    if (seen.has(key)) continue; // Photon often returns a town twice (point and boundary)
    seen.add(key);
    const [lon, lat] = feature.geometry.coordinates;
    const label = [place.name, place.state || place.country]
      .filter((part, index, parts) => part && parts.indexOf(part) === index)
      .join(', ');
    suggestions.push({ title: place.name, detail: detail, origin: { lat: lat, lon: lon, label: label } });
    if (suggestions.length === 6) break;
  }
  return suggestions;
}

// Names the town at a point, like "Boston, MA". Returns null if it can't.
async function reverseGeocode(lat, lon) {
  try {
    const response = await fetch(PHOTON + '/reverse?lat=' + lat + '&lon=' + lon + '&limit=1', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const place = (await response.json()).features?.[0]?.properties;
    if (!place) return null;
    const town = place.city || place.town || place.village || place.locality || place.district || place.county;
    return [town, place.state].filter(Boolean).join(', ') || null;
  } catch {
    return null;
  }
}

// Asks the browser for the device's position. Rejects with a message to show the user.
function getDevicePosition() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, (error) => {
      const messages = {
        1: 'Location access is blocked. Allow it for this site in your browser settings, or type a city or ZIP code.',
        2: 'Your device couldn’t find its location. Try again, or type a city or ZIP code.',
        3: 'Finding your location took too long. Try again, or type a city or ZIP code.',
      };
      reject(new Error(messages[error.code] || 'Couldn’t get your location. Type a city or ZIP code instead.'));
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 });
  });
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

// Sets the radius from a value in the chosen unit.
function setRadius(value) {
  const parsed = Number(value);
  const limits = UNIT_LIMITS[state.unit];
  if (String(value).trim() !== '' && Number.isFinite(parsed)) {
    const shown = Math.max(limits.min, Math.min(limits.max, Math.round(parsed)));
    state.radius = state.unit === 'km' ? shown / KM_PER_MILE : shown;
  }
  state.fromLink = false;
  state.page = 1;
  refresh();
}

// Switches miles/kilometres, snapping the radius to a round number in the new unit.
function setUnit(unit) {
  if (unit === state.unit) return;
  state.unit = unit;
  try {
    localStorage.setItem(UNIT_KEY, unit);
  } catch {
    // storage blocked: the choice lasts until the page closes
  }
  const limits = UNIT_LIMITS[unit];
  const converted = unit === 'km' ? state.radius * KM_PER_MILE : state.radius;
  setRadius(Math.round(converted / limits.step) * limits.step);
}

document.querySelectorAll('.unit-button').forEach((button) =>
  button.addEventListener('click', () => setUnit(button.dataset.unit))
);

function showSearchError(message) {
  const error = $('#search-error');
  error.textContent = message;
  error.hidden = !message;
  addressInput.setAttribute('aria-invalid', String(Boolean(message)));
}

// Disables the search controls and shows what's happening on the button.
function setSearchBusy(busyLabel) {
  const button = $('.search-button');
  const locate = $('#locate-button');
  button.disabled = Boolean(busyLabel);
  button.querySelector('span').textContent = busyLabel || 'Find events';
  locate.disabled = Boolean(busyLabel);
  locate.classList.toggle('locating', busyLabel === 'Locating…');
}

// Moves the search to a new starting point and shows the events around it.
async function applyOrigin(origin) {
  state.fromLink = false;
  state.origin = origin;
  state.page = 1;
  state.selected = null;
  // Events are already loaded for everywhere; only retry if the first load failed.
  if (state.error) await loadEvents();
  else refresh();
  centerOnOrigin(); // after refresh, so the map can fit the events found
}

// --- Suggestions while typing (an ARIA combobox: the input owns a listbox) ---

const suggestionList = $('#address-suggestions');
const suggest = { items: [], active: -1, timer: null, controller: null };

function closeSuggestions() {
  clearTimeout(suggest.timer);
  suggest.controller?.abort();
  suggest.items = [];
  suggest.active = -1;
  renderSuggestions();
}

function renderSuggestions() {
  suggestionList.replaceChildren(
    ...suggest.items.map((item, index) => {
      const option = document.createElement('li');
      option.id = 'address-suggestion-' + index;
      option.className = 'suggestion' + (index === suggest.active ? ' active' : '');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === suggest.active));
      const title = document.createElement('span');
      title.className = 'suggestion-title';
      title.textContent = item.title;
      const detail = document.createElement('span');
      detail.className = 'suggestion-detail';
      detail.textContent = item.detail;
      option.append(title, detail);
      // mousedown, not click: keeps focus in the input so its blur doesn't close the list first.
      option.addEventListener('mousedown', (event) => {
        event.preventDefault();
        chooseSuggestion(index);
      });
      return option;
    })
  );
  const open = suggest.items.length > 0;
  suggestionList.hidden = !open;
  addressInput.setAttribute('aria-expanded', String(open));
  if (suggest.active >= 0) addressInput.setAttribute('aria-activedescendant', 'address-suggestion-' + suggest.active);
  else addressInput.removeAttribute('aria-activedescendant');
}

async function chooseSuggestion(index) {
  const item = suggest.items[index];
  if (!item) return;
  addressInput.value = item.origin.label;
  closeSuggestions();
  showSearchError('');
  await applyOrigin(item.origin);
}

async function updateSuggestions() {
  const query = addressInput.value.trim();
  suggest.controller?.abort();
  const controller = new AbortController();
  suggest.controller = controller;
  try {
    const items = await fetchSuggestions(query, controller.signal);
    // Ignore answers to older text, or arriving after the user moved on.
    if (controller.signal.aborted || addressInput.value.trim() !== query || document.activeElement !== addressInput) return;
    suggest.items = items;
    suggest.active = -1;
    renderSuggestions();
  } catch {
    // Aborted or offline: leave the list as it is; pressing Find events still works.
  }
}

addressInput.addEventListener('input', () => {
  showSearchError('');
  clearTimeout(suggest.timer);
  suggest.timer = setTimeout(updateSuggestions, SUGGEST_DELAY_MS);
});

addressInput.addEventListener('keydown', (event) => {
  const count = suggest.items.length;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!count) return;
    event.preventDefault();
    // Cycles none → first … last → none; -1 means nothing highlighted (typed text stays as is).
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const positions = count + 1;
    suggest.active = ((suggest.active + 1 + step + positions) % positions) - 1;
    renderSuggestions();
  } else if (event.key === 'Enter' && suggest.active >= 0) {
    event.preventDefault(); // pick the highlighted place instead of submitting the text
    chooseSuggestion(suggest.active);
  } else if (event.key === 'Escape' && count) {
    event.preventDefault();
    closeSuggestions();
  }
});

addressInput.addEventListener('blur', closeSuggestions);

$('#search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  closeSuggestions();
  const query = addressInput.value.trim();
  if (!query) {
    showSearchError('Enter a city, state, or ZIP code.');
    addressInput.focus();
    return;
  }
  showSearchError('');
  // Searching means "show me the results", so the filter panel gets out of the way.
  // The Filters badge and the chips under the search box still show what is set.
  if (state.filtersOpen) {
    state.filtersOpen = false;
    render();
  }
  setSearchBusy('Searching…');
  try {
    await applyOrigin(await geocode(query));
  } catch (error) {
    showSearchError(error.message);
  } finally {
    setSearchBusy(null);
  }
});

// "Use my location": only offered where the browser allows it (HTTPS or localhost).
const locateButton = $('#locate-button');
if (!('geolocation' in navigator) || !window.isSecureContext) {
  locateButton.hidden = true;
}
locateButton.addEventListener('click', async () => {
  showSearchError('');
  setSearchBusy('Locating…');
  try {
    const position = await getDevicePosition();
    // About 100 m precision is plenty for a radius search, and shares less with the lookup service.
    const lat = Math.round(position.coords.latitude * 1000) / 1000;
    const lon = Math.round(position.coords.longitude * 1000) / 1000;
    const label = (await reverseGeocode(lat, lon)) || DEVICE_LABEL;
    addressInput.value = label;
    await applyOrigin({ lat: lat, lon: lon, label: label });
  } catch (error) {
    showSearchError(error.message);
  } finally {
    setSearchBusy(null);
  }
});

$('#clear-address').addEventListener('click', () => {
  addressInput.value = '';
  closeSuggestions();
  showSearchError('');
  addressInput.focus();
});

$('#distance-input').addEventListener('input', (event) => setRadius(event.target.value));

// Typing in the number box applies valid values immediately;
// anything else is corrected when the box loses focus.
$('#distance-number').addEventListener('input', (event) => {
  const value = event.target.value.trim();
  const radius = Number(value);
  const limits = UNIT_LIMITS[state.unit];
  if (value !== '' && Number.isFinite(radius) && radius >= limits.min && radius <= limits.max) setRadius(radius);
});
$('#distance-number').addEventListener('change', (event) => setRadius(event.target.value));

function setSavedOnly(savedOnly) {
  state.savedOnly = savedOnly;
  state.page = 1;
  refresh();
}

$('#saved-toggle').addEventListener('click', () => setSavedOnly(!state.savedOnly));

// --- Filter panel ---
// On computers it opens under the search box; on phones (see styles.css) it
// slides up from the bottom of the screen over the results.

const phoneLayout = window.matchMedia('(max-width: 620px)');

function applyFilters() {
  state.fromLink = false;
  state.page = 1;
  refresh();
}

function setFiltersOpen(open) {
  if (state.filtersOpen === open) return;
  state.filtersOpen = open;
  render();
  if (!phoneLayout.matches) return;
  // On phones the sheet covers the page: move focus into it, and back out after.
  if (open) $('#filters-title').focus();
  else $('#filters-button').focus();
}

$('#filters-button').addEventListener('click', () => setFiltersOpen(!state.filtersOpen));
$('#filters-backdrop').addEventListener('click', () => setFiltersOpen(false));
$('#show-results').addEventListener('click', () => {
  setFiltersOpen(false);
  $('#events').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.filtersOpen && phoneLayout.matches && !suggest.items.length) setFiltersOpen(false);
});

$('#reset-filters').addEventListener('click', () => {
  state.weekends.clear();
  state.skipDays.clear();
  state.eventType = 'all';
  state.radius = DEFAULT_SEARCH.radius;
  applyFilters();
});

$('#sort-select').addEventListener('change', (event) => {
  state.sort = event.target.value;
  state.fromLink = false;
  state.page = 1;
  refresh();
});

document.querySelectorAll('.view-button').forEach((button) =>
  button.addEventListener('click', () => {
    state.view = button.dataset.view;
    document.querySelectorAll('.view-button').forEach((item) => {
      item.classList.toggle('active', item === button);
      item.setAttribute('aria-pressed', String(item === button));
    });
    $('#results-layout').classList.toggle('map-only', state.view === 'map');
    if (map) setTimeout(() => map.invalidateSize(), 120);
  })
);

$('#zoom-in').addEventListener('click', () => map?.zoomIn());
$('#zoom-out').addEventListener('click', () => map?.zoomOut());
$('#recenter').addEventListener('click', () => centerOnOrigin());

// Retries after a load error, leaves saved-only view, shows all event types, clears the date filters,
// or widens the search to the maximum radius.
$('#expand-radius').addEventListener('click', () => {
  if (state.error) {
    loadEvents();
    return;
  }
  if (state.savedOnly) {
    setSavedOnly(false);
    return;
  }
  if (state.eventType !== 'all' && !hasDateFilters()) {
    state.eventType = 'all';
    applyFilters();
    return;
  }
  if (hasDateFilters()) {
    state.weekends.clear();
    state.skipDays.clear();
    applyFilters();
    return;
  }
  setRadius(UNIT_LIMITS[state.unit].max);
});

// --- Shareable links and the remembered search ---
// The page address holds the search (location, radius, sort, date filters), so
// refreshing, bookmarking and copying the address all keep it. The saved-only
// view stays out: saved events live on this device only.
//
// The last search is also kept on this device, so a returning visitor opens to
// their own area. A shared link wins over it, and opening someone else's link
// doesn't replace it until the visitor changes the search themselves.

const DEFAULT_SEARCH = { radius: state.radius, sort: state.sort };
const LAST_SEARCH_KEY = 'setchamp-last-search';
const SEARCH_PARAMS = ['loc', 'lat', 'lon', 'r', 'unit', 'sort', 'wk', 'skip', 'type'];
const EVENT_TYPES = ['set', 'lq']; // 'all' is left out of links
const SORTS = ['date', 'distance'];
const DEVICE_LABEL = 'Your location'; // label "Near me" uses when the town can't be named
const SHARED_LABEL = 'Shared location';

// Reads a number from the address, or null if it's missing or not a number.
function numberParam(params, name) {
  const value = params.get(name);
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// Applies a search from a link or the remembered search, ignoring anything invalid.
function readSearch(params) {
  const lat = numberParam(params, 'lat');
  const lon = numberParam(params, 'lon');
  if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    const label = (params.get('loc') || '').trim().slice(0, 80) || SHARED_LABEL;
    state.origin = { lat: lat, lon: lon, label: label };
    addressInput.value = label;
  }
  // A link's unit sets how its radius is read, and is used unless the visitor picked their own.
  const linkUnit = params.get('unit') === 'km' ? 'km' : 'mi';
  let ownUnit = null;
  try {
    ownUnit = localStorage.getItem(UNIT_KEY);
  } catch {
    ownUnit = null;
  }
  if (!ownUnit && params.has('unit')) state.unit = linkUnit;
  const radius = numberParam(params, 'r');
  if (radius !== null) {
    const limits = UNIT_LIMITS[linkUnit];
    const shown = Math.max(limits.min, Math.min(limits.max, Math.round(radius)));
    state.radius = linkUnit === 'km' ? shown / KM_PER_MILE : shown;
  }
  if (SORTS.includes(params.get('sort'))) state.sort = params.get('sort');
  $('#sort-select').value = state.sort;
  // Weekends that have passed are dropped once the events load.
  (params.get('wk') || '')
    .split(',')
    .filter((key) => WEEKEND_KEY.test(key) && !Number.isNaN(Date.parse(key)))
    .forEach((key) => state.weekends.add(key));
  [...new Set((params.get('skip') || '').split(','))]
    .filter((day) => EVENT_DAYS.includes(day))
    .slice(0, MAX_SKIPPED_DAYS)
    .forEach((day) => state.skipDays.add(day));
  if (EVENT_TYPES.includes(params.get('type'))) state.eventType = params.get('type');
}

// Starts from the page address if it holds a search, otherwise from the
// search remembered on this device.
function loadStartingSearch() {
  state.unit = detectUnit();
  const fromAddress = new URLSearchParams(location.search);
  if (SEARCH_PARAMS.some((name) => fromAddress.has(name))) {
    readSearch(fromAddress);
    state.fromLink = Boolean(state.origin);
    return;
  }
  let remembered = null;
  try {
    remembered = localStorage.getItem(LAST_SEARCH_KEY);
  } catch {
    remembered = null; // storage blocked: start blank
  }
  if (remembered) readSearch(new URLSearchParams(remembered));
}

// Keeps the current search on this device for the next visit.
function rememberSearch() {
  if (!state.origin || state.fromLink) return;
  try {
    localStorage.setItem(LAST_SEARCH_KEY, searchParams(true).toString());
  } catch {
    // Storage full or blocked: the page still works, it just won't remember.
  }
}

// The current search as address parameters. Coordinates are rounded to about
// 1 km so a "Near me" search never shares a precise home location; the label
// "Your location" is only kept on this device, never put in a link.
function searchParams(forDevice = false) {
  const params = new URLSearchParams();
  if (state.origin) {
    if (forDevice || state.origin.label !== DEVICE_LABEL) params.set('loc', state.origin.label);
    params.set('lat', state.origin.lat.toFixed(2));
    params.set('lon', state.origin.lon.toFixed(2));
  }
  params.set('r', String(shownRadius()));
  if (state.unit === 'km') params.set('unit', 'km');
  params.set('sort', state.sort);
  if (state.weekends.size) params.set('wk', [...state.weekends].sort().join(','));
  if (state.skipDays.size) params.set('skip', EVENT_DAYS.filter((day) => state.skipDays.has(day)).join(','));
  if (state.eventType !== 'all') params.set('type', state.eventType);
  return params;
}

// The link for the current search.
function searchUrl() {
  const url = new URL(location.href);
  url.hash = '';
  url.search = isDefaultSearch() ? '' : searchParams().toString();
  return url;
}

function isDefaultSearch() {
  return (
    !state.origin &&
    state.radius === DEFAULT_SEARCH.radius &&
    state.sort === DEFAULT_SEARCH.sort &&
    state.eventType === 'all' &&
    !hasDateFilters()
  );
}

// Keeps the address in step with the search. Replaces the history entry rather
// than adding one, so the back button isn't filled with every slider move.
function syncUrl() {
  const url = searchUrl();
  url.hash = location.hash;
  if (url.href !== location.href) history.replaceState(null, '', url);
  rememberSearch();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or clipboard access refused: fall back to a hidden text box.
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.append(box);
    box.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    box.remove();
    return copied;
  }
}

const shareButton = $('#share-button');
let shareResetTimer = null;

// Briefly shows the outcome on the button and announces it to screen readers.
function showShareStatus(message) {
  const label = shareButton.querySelector('.share-label');
  label.textContent = message;
  shareButton.classList.add('show-status');
  $('#share-status').textContent = message;
  clearTimeout(shareResetTimer);
  shareResetTimer = setTimeout(() => {
    label.textContent = 'Share';
    shareButton.classList.remove('show-status');
    $('#share-status').textContent = '';
  }, 2500);
}

// Phones get the system share menu; computers copy the link.
async function shareResults() {
  const url = searchUrl().href;
  let text = 'Find Set Championships near you';
  if (state.origin) {
    const place = state.origin.label === DEVICE_LABEL ? 'a shared location' : state.origin.label;
    text = 'Set Championships within ' + shownRadius() + ' ' + unitLong() + ' of ' + place;
  }
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.share) {
    try {
      await navigator.share({ title: 'Set Champ Finder', text: text, url: url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return; // the user closed the share menu
    }
  }
  const copied = await copyText(url);
  shareButton.focus(); // the copy fallback moves focus to a temporary text box
  showShareStatus(copied ? 'Link copied' : 'Copy failed');
}

shareButton.addEventListener('click', shareResults);

// ---------------------------------------------------------------------------
// Light and dark mode
// ---------------------------------------------------------------------------
// The script in index.html sets the theme before the page draws. The page
// follows the device's setting until the visitor uses the toggle; their choice
// is then kept on this device.

const THEME_KEY = 'setchamp-theme';
const THEME_BACKGROUNDS = { light: '#f6f5f0', dark: '#111a17' }; // browser bar colour on phones
const deviceDark = window.matchMedia('(prefers-color-scheme: dark)');
const themeToggle = $('#theme-toggle');

function chosenTheme() {
  try {
    const theme = localStorage.getItem(THEME_KEY);
    return theme === 'light' || theme === 'dark' ? theme : null;
  } catch {
    return null;
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', THEME_BACKGROUNDS[theme]);
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  themeToggle.setAttribute('aria-label', label);
  themeToggle.title = label;
}

themeToggle.addEventListener('click', () => {
  const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage blocked: the switch still works until the page is closed.
  }
  applyTheme(theme);
});

// Follow the device switching between light and dark, unless the visitor chose.
deviceDark.addEventListener('change', (event) => {
  if (!chosenTheme()) applyTheme(event.matches ? 'dark' : 'light');
});

applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

loadStartingSearch();
initializeMap();
loadEvents();
