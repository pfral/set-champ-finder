// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const API_BASE = 'https://api.cloudflare.ravensburgerplay.com/hydraproxy/api/v2';
const PLAY_HUB = 'https://tcg.ravensburgerplay.com';
// Last known template ID for the "Drivable Set Championships" quick filter.
const FILTER_ID_FALLBACK = 'b6f02bc3-b546-4672-94e3-d1e7d5d075a3';
const PAGE_SIZE = 100; // events per API request
const LIST_PAGE_SIZE = 10; // events per page in the list view
const MIN_RADIUS = 10;
const MAX_RADIUS = 500;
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
  origin: { lat: 42.3601, lon: -71.0589, label: 'Boston, MA' },
  radius: 50,
  view: 'list',
  sort: 'date',
  savedOnly: false, // show only events the user has hearted
  page: 1,
  selected: null,
  loading: true,
  error: null,
  lastUpdated: null,
  filtered: [],
};

let events = [];
let map;
let eventLayer;
let originMarker;
let loadTimer;
let requestSequence = 0;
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
function formatDate(iso, timezone) {
  const date = new Date(iso);
  const tz = timezone ? { timeZone: timezone } : {};
  const format = (options) => new Intl.DateTimeFormat('en-US', { ...tz, ...options }).format(date);
  return {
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

function startOfTodayUtc() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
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
// Play Hub data
// ---------------------------------------------------------------------------

// Looks up the template ID behind the public "Drivable Set Championships"
// quick filter, falling back to the last known ID.
async function getChampionshipTemplateId() {
  try {
    const response = await fetch(API_BASE + '/events/quick-filters/?game_slug=disney-lorcana');
    if (response.ok) {
      const filters = await response.json();
      const filter = filters.find((item) => item.name === 'Drivable Set Championships');
      const id = filter?.filter_config?.eventConfigurationTemplateIds?.[0];
      if (id) return id;
    }
  } catch {
    // Fall through to the fallback ID.
  }
  return FILTER_ID_FALLBACK;
}

async function fetchEventPage(templateId, page) {
  const url = new URL(API_BASE + '/events/');
  const params = {
    game_slug: 'disney-lorcana',
    latitude: state.origin.lat,
    longitude: state.origin.lon,
    num_miles: state.radius,
    page: page,
    page_size: PAGE_SIZE,
    display_statuses: 'upcoming',
    start_date_after: startOfTodayUtc(),
    event_configuration_template_id: templateId,
  };
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  const response = await fetch(url);
  if (!response.ok) throw new Error('Play Hub returned ' + response.status + ' ' + response.statusText);
  return response.json();
}

// Maps a raw Play Hub event into the shape the page uses.
// Returns null for events without coordinates or a start time.
function normalizeEvent(raw) {
  const store = raw.store || {};
  const coordinates = raw.coordinates?.coordinates || [];
  const lat = Number(raw.latitude ?? store.latitude ?? coordinates[1]);
  const lon = Number(raw.longitude ?? store.longitude ?? coordinates[0]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !raw.start_datetime) return null;

  const city = [store.city, store.state, store.country].filter(Boolean).join(', ');
  const registered = raw.registered_user_count ?? raw.starting_player_count ?? 0;
  return {
    id: raw.id,
    title: raw.name || 'Set Championship',
    venue: store.name || 'Event venue',
    address: raw.event_address_override || raw.full_address || store.full_address || '',
    city: city,
    date: raw.start_datetime,
    timezone: raw.timezone,
    fee: formatFee(raw.cost_in_cents, raw.currency),
    spots: raw.capacity ? registered + ' / ' + raw.capacity + ' spots' : registered + ' registered',
    lat: lat,
    lon: lon,
    playHub: PLAY_HUB + '/events/' + raw.id,
  };
}

// Fetches every page of events for the current origin and radius.
// A newer request makes older in-flight requests discard their results.
async function loadEvents() {
  const sequence = ++requestSequence;
  state.loading = true;
  state.error = null;
  render();
  try {
    const templateId = await getChampionshipTemplateId();
    const firstPage = await fetchEventPage(templateId, 1);
    const results = [...(firstPage.results || [])];
    const total = Number(firstPage.total ?? firstPage.count ?? results.length);
    const pages = Math.ceil(total / PAGE_SIZE);
    for (let page = 2; page <= pages; page++) {
      const next = await fetchEventPage(templateId, page);
      results.push(...(next.results || []));
      if (sequence !== requestSequence) return;
    }
    if (sequence !== requestSequence) return;

    events = results
      .filter((item) => !item.event_is_online && !item.is_test_event && !item.is_template)
      .map(normalizeEvent)
      .filter(Boolean);
    state.lastUpdated = new Date();
    state.loading = false;
    refresh();
  } catch (error) {
    if (sequence !== requestSequence) return;
    state.loading = false;
    state.error = error instanceof Error ? error.message : 'Unable to load Play Hub events.';
    refresh();
  }
}

function scheduleEventLoad() {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(loadEvents, 450);
}

// Recomputes distances, applies the radius and saved filters and sort, then renders.
function refresh() {
  state.filtered = events
    .map((event) => ({ ...event, distance: distanceMiles(state.origin, event) }))
    .filter((event) => event.distance <= state.radius)
    .filter((event) => !state.savedOnly || savedEvents.has(event.id))
    .sort((a, b) => (state.sort === 'date' ? new Date(a.date) - new Date(b.date) : a.distance - b.distance));
  state.page = Math.min(state.page, Math.max(1, Math.ceil(state.filtered.length / LIST_PAGE_SIZE)));
  if (!state.filtered.some((event) => event.id === state.selected)) state.selected = null;
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  renderSummary();
  renderRadius();
  renderStatus();

  const layout = $('#results-layout');
  const empty = $('#empty-state');
  const wasHidden = layout.hidden;
  layout.hidden = state.filtered.length === 0;
  // Leaflet measures its container; re-measure after it becomes visible again.
  if (wasHidden && !layout.hidden && map) setTimeout(() => map.invalidateSize(), 0);

  empty.hidden = state.filtered.length !== 0 || state.loading;
  let heading = 'No championships in this radius';
  let message = 'Try widening your travel distance or searching another location.';
  let action = 'Expand to ' + MAX_RADIUS + ' miles ';
  if (state.error) {
    heading = 'Could not load event data';
    message = 'Please try again in a moment.';
    action = 'Try again ';
  } else if (state.savedOnly) {
    heading = 'No saved events in this radius';
    message = 'Tap ♡ on an event to save it. Saved events outside your travel radius are not shown.';
    action = 'Show all events ';
  }
  empty.querySelector('h3').textContent = heading;
  empty.querySelector('p').textContent = message;
  const emptyAction = $('#expand-radius');
  emptyAction.hidden = !state.error && !state.savedOnly && state.radius >= MAX_RADIUS;
  emptyAction.firstChild.textContent = action;

  renderList();
  updateMap();
}

function renderSummary() {
  const count = state.filtered.length;
  const noun = (state.savedOnly ? 'saved ' : '') + (count === 1 ? 'event' : 'events');
  $('#results-count').innerHTML = state.loading
    ? 'Loading Set Championships…'
    : '<strong>' + count + ' ' + noun + '</strong> within ' +
      state.radius + ' miles of ' + escapeText(state.origin.label);
  renderSavedToggle();
  const mapLocation = $('#map-location')?.lastElementChild;
  if (mapLocation) mapLocation.textContent = state.origin.label;
}

// The count is saved events within the current radius, since those are the ones the toggle can show.
function renderSavedToggle() {
  const toggle = $('#saved-toggle');
  const inRadius = events.filter(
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
  const pct = ((state.radius - MIN_RADIUS) / (MAX_RADIUS - MIN_RADIUS)) * 100;
  $('#distance-number').value = state.radius;
  range.value = state.radius;
  range.style.background =
    'linear-gradient(to right,var(--green) 0%,var(--green) ' + pct + '%,#e0e2d9 ' + pct + '%,#e0e2d9 100%)';
}

function renderStatus() {
  const note = $('#loading-note');
  if (state.loading) {
    note.textContent = 'Loading live Set Championship listings from Ravensburger Play Hub…';
  } else if (state.error) {
    note.textContent = 'Live event data is unavailable: ' + state.error;
  } else {
    const updated = state.lastUpdated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    note.textContent = 'Live Play Hub listings · Updated ' + updated + ' · Verify event details with the organizer.';
  }
}

function renderList() {
  const list = $('#event-list');
  list.innerHTML = '';
  const start = (state.page - 1) * LIST_PAGE_SIZE;
  for (const event of state.filtered.slice(start, start + LIST_PAGE_SIZE)) {
    list.append(createEventCard(event));
  }
  if (state.filtered.length > LIST_PAGE_SIZE) list.append(createPagination(start));
}

function createEventCard(event) {
  const date = formatDate(event.date, event.timezone);
  const card = document.createElement('article');
  card.className = 'event-card' + (state.selected === event.id ? ' selected' : '');
  card.dataset.eventId = event.id;
  card.tabIndex = 0;
  card.setAttribute('aria-label', event.title + ' at ' + event.venue + ', ' + date.full);
  card.innerHTML =
    '<div class="date-tile"><span class="month">' + date.month + '</span><span class="day">' + date.day + '</span></div>' +
    '<div class="card-main">' +
      '<div class="event-type">SET CHAMPIONSHIP</div>' +
      '<h3>' + escapeText(event.title) + '</h3>' +
      '<p class="event-venue"><span>⌖</span>' + escapeText(event.venue) + ' · ' + escapeText(event.city) + '</p>' +
      '<div class="card-bottom">' +
        '<span class="event-detail">' + date.full + ' · ' + date.time + ' · ' + escapeText(event.fee) + ' · ' + escapeText(event.spots) + '</span>' +
        '<span class="event-distance">' + Math.round(event.distance) + ' mi</span>' +
      '</div>' +
    '</div>' +
    '<a class="card-link" href="' + event.playHub + '" target="_blank" rel="noreferrer" aria-label="View ' + escapeText(event.title) + ' on Play Hub (opens in a new tab)">↗</a>' +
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
  map = L.map('map-canvas', { zoomControl: false, scrollWheelZoom: true }).setView(
    [state.origin.lat, state.origin.lon],
    zoomForRadius(state.radius)
  );
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
  }).addTo(map);
  eventLayer = L.layerGroup().addTo(map);
  originMarker = L.circleMarker([state.origin.lat, state.origin.lon], {
    radius: 7,
    color: '#fffefa',
    weight: 3,
    fillColor: '#6386bc',
    fillOpacity: 1,
  })
    .addTo(map)
    .bindTooltip('Your starting location');
}

function updateMap() {
  if (!map) return;
  eventLayer.clearLayers();
  eventMarkers.clear();
  state.filtered.forEach((event, index) => {
    const icon = L.divIcon({
      className: 'custom-event-marker' + (state.selected === event.id ? ' selected' : ''),
      html: '<span><b>' + (index + 1) + '</b></span>',
      iconSize: [30, 38],
      iconAnchor: [15, 30],
    });
    const marker = L.marker([event.lat, event.lon], { icon: icon }).addTo(eventLayer);
    const date = formatDate(event.date, event.timezone);
    marker.bindPopup(
      '<strong>' + escapeText(event.title) + '</strong><br>' +
      escapeText(event.venue) + ' · ' + escapeText(event.city) + '<br>' +
      date.full + ' · ' + date.time + ' · ' + Math.round(event.distance) + ' mi away' +
      '<a href="' + event.playHub + '" target="_blank" rel="noreferrer">Check event details on Play Hub ↗</a>'
    );
    marker.on('click', () => selectEvent(event.id));
    eventMarkers.set(event.id, marker);
  });
  originMarker.setLatLng([state.origin.lat, state.origin.lon]);
}

function centerOnOrigin() {
  if (map) map.setView([state.origin.lat, state.origin.lon], zoomForRadius(state.radius), { animate: true });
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

async function geocode(query) {
  const response = await fetch('https://photon.komoot.io/api/?q=' + encodeURIComponent(query) + '&limit=1', {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Location search is temporarily unavailable.');
  const feature = (await response.json()).features?.[0];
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

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function setRadius(value) {
  const parsed = Number(value);
  let radius = state.radius;
  if (String(value).trim() !== '' && Number.isFinite(parsed)) {
    radius = Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, Math.round(parsed)));
  }
  state.radius = radius;
  state.page = 1;
  $('#distance-input').value = radius;
  $('#distance-number').value = radius;
  refresh();
  scheduleEventLoad();
}

function showSearchError(message) {
  const error = $('#search-error');
  error.textContent = message;
  error.hidden = !message;
  addressInput.setAttribute('aria-invalid', String(Boolean(message)));
}

$('#search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = addressInput.value.trim();
  if (!query) {
    showSearchError('Enter a city, state, or ZIP code.');
    addressInput.focus();
    return;
  }
  showSearchError('');
  const button = $('.search-button');
  button.disabled = true;
  button.querySelector('span').textContent = 'Searching…';
  try {
    state.origin = await geocode(query);
    state.page = 1;
    events = [];
    state.selected = null;
    centerOnOrigin();
    await loadEvents();
  } catch (error) {
    showSearchError(error.message);
  } finally {
    button.disabled = false;
    button.querySelector('span').textContent = 'Find events';
  }
});

addressInput.addEventListener('input', () => showSearchError(''));

$('#clear-address').addEventListener('click', () => {
  addressInput.value = '';
  showSearchError('');
  addressInput.focus();
});

$('#distance-input').addEventListener('input', (event) => setRadius(event.target.value));

// Typing in the number box applies valid values immediately;
// anything else is corrected when the box loses focus.
$('#distance-number').addEventListener('input', (event) => {
  const value = event.target.value.trim();
  const radius = Number(value);
  if (value !== '' && Number.isFinite(radius) && radius >= MIN_RADIUS && radius <= MAX_RADIUS) setRadius(radius);
});
$('#distance-number').addEventListener('change', (event) => setRadius(event.target.value));

function setSavedOnly(savedOnly) {
  state.savedOnly = savedOnly;
  state.page = 1;
  refresh();
}

$('#saved-toggle').addEventListener('click', () => setSavedOnly(!state.savedOnly));

$('#sort-select').addEventListener('change', (event) => {
  state.sort = event.target.value;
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
$('#recenter').addEventListener('click', centerOnOrigin);

// Retries after a load error, leaves saved-only view, or widens the search to the maximum radius.
$('#expand-radius').addEventListener('click', () => {
  if (state.error) {
    loadEvents();
    return;
  }
  if (state.savedOnly) {
    setSavedOnly(false);
    return;
  }
  clearTimeout(loadTimer);
  $('#distance-input').value = String(MAX_RADIUS);
  state.radius = MAX_RADIUS;
  state.page = 1;
  refresh();
  loadEvents();
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

initializeMap();
loadEvents();
