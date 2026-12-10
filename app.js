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

// Adds the display fields the page needs to a snapshot event.
function prepareEvent(event) {
  const registered = event.registered ?? 0;
  return {
    ...event,
    fee: formatFee(event.costCents, event.currency),
    spots: event.capacity ? registered + ' / ' + event.capacity + ' spots' : registered + ' registered',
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
    refresh();
  } catch (error) {
    state.loading = false;
    state.error = error instanceof Error ? error.message : 'Unable to load events.';
    refresh();
  }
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
  syncUrl();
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
    note.textContent = 'Loading Set Championship listings from Ravensburger Play Hub…';
  } else if (state.error) {
    note.textContent = 'Event data is unavailable: ' + state.error;
  } else {
    const updated = state.lastUpdated
      ? ' · Updated ' +
        state.lastUpdated.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : '';
    note.textContent =
      'Play Hub listings' + updated + ' · Refreshed about every 30 minutes, so spots may have changed. Verify details on Play Hub.';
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
}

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
  state.origin = origin;
  state.page = 1;
  state.selected = null;
  centerOnOrigin();
  // Events are already loaded for everywhere; only retry if the first load failed.
  if (state.error) await loadEvents();
  else refresh();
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
  setRadius(MAX_RADIUS);
});

// --- Shareable links ---
// The page address holds the search (location, radius, sort), so refreshing,
// bookmarking and copying the address all keep it. The saved-only view stays
// out: saved events live on this device only.

const DEFAULT_SEARCH = { origin: { ...state.origin }, radius: state.radius, sort: state.sort };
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

// Applies a search from the page address, ignoring anything invalid.
function readSearchFromUrl() {
  const params = new URLSearchParams(location.search);
  const lat = numberParam(params, 'lat');
  const lon = numberParam(params, 'lon');
  if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    const label = (params.get('loc') || '').trim().slice(0, 80) || SHARED_LABEL;
    state.origin = { lat: lat, lon: lon, label: label };
    addressInput.value = label;
  }
  const radius = numberParam(params, 'r');
  if (radius !== null) state.radius = Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, Math.round(radius)));
  if (SORTS.includes(params.get('sort'))) state.sort = params.get('sort');
  $('#sort-select').value = state.sort;
}

// The link for the current search. Coordinates are rounded to about 1 km so a
// "Near me" search never shares a precise home location.
function searchUrl() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  const params = url.searchParams;
  if (state.origin.label !== DEVICE_LABEL) params.set('loc', state.origin.label);
  params.set('lat', state.origin.lat.toFixed(2));
  params.set('lon', state.origin.lon.toFixed(2));
  params.set('r', String(state.radius));
  params.set('sort', state.sort);
  return url;
}

function isDefaultSearch() {
  const origin = DEFAULT_SEARCH.origin;
  return (
    state.origin.lat === origin.lat &&
    state.origin.lon === origin.lon &&
    state.origin.label === origin.label &&
    state.radius === DEFAULT_SEARCH.radius &&
    state.sort === DEFAULT_SEARCH.sort
  );
}

// Keeps the address in step with the search. Replaces the history entry rather
// than adding one, so the back button isn't filled with every slider move.
function syncUrl() {
  let url = searchUrl();
  if (isDefaultSearch()) {
    url = new URL(location.href);
    url.search = '';
  }
  if (url.href !== location.href) history.replaceState(null, '', url);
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
  const place = state.origin.label === DEVICE_LABEL ? 'a shared location' : state.origin.label;
  const text = 'Set Championships within ' + state.radius + ' miles of ' + place;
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
// Start
// ---------------------------------------------------------------------------

readSearchFromUrl();
initializeMap();
loadEvents();
