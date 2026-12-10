# Roadmap

Planned improvements to Set Champ Finder, most important first within each section. Move items between sections to change priorities. When something ships, tick it and move it to **Done** with the date.

## Up next

- [ ] **High priority, waiting on Play Hub: list LQ Set Championships too.** Once Ravensburger Play Hub (RPH) settles how Local Qualifier (LQ) Set Championships appear there, show them alongside regular Set Championships, clearly labelled, with a way to show one type, the other, or both (in the list, on the map and in shareable links).
  - To check when RPH is ready: whether LQs come through the same "Drivable Set Championships" quick filter that `scripts/fetch-events.mjs` uses, or need a separate filter or event type; and which field tells the two apart.
  - How LQs work: same season window and Friday–Sunday days as regular Set Championships, but different prizing, and only stores Ravensburger selects can run one. So there will be far fewer LQs.
  - Design notes: an event-type control (Regular / LQ / Both) that combines with the date filter. An "LQ" badge on cards and map pins, explaining that it's a Local Qualifier with different prizing (show prize details if Play Hub provides them). When "LQ only" finds nothing nearby, suggest a wider radius.
- [ ] **"Spots open only" filter and spots-left badges.** Show "4 spots left" or "Full" on each card, and a filter to hide full events. Uses the registration and capacity data already in the snapshot.
- [ ] **Add to calendar.** A button on each event that downloads a calendar file (works with Google, Apple and Outlook) with the venue, start time in the event's time zone, and the Play Hub link.
- [ ] **Directions.** A link on each card and map popup that opens the venue in Google or Apple Maps.

## Before promoting the site

- [ ] **Preview card for shared links.** Open Graph title, description and image so links look finished in Discord, iMessage and Facebook, plus a browser tab icon.
- [ ] **Visitor counts.** Free, cookie-free analytics (GoatCounter or similar), to see whether people use the site and which features matter.
- [ ] **Pick the final intro illustration.** The current one was chosen "for now"; alternates are in `art/alternates/`.

## Later

- [ ] **Keep saved events visible outside the radius.** The Saved view currently hides saved events beyond the current travel radius.
- [ ] **Group the list by date.** Headings like "This Saturday, Dec 13" to make the list easier to scan.
- [ ] **Group map pins when zoomed out** (marker clustering), for wide searches around big cities.
- [ ] **Better support outside the US.** A miles/km toggle; ZIP lookup is US-only.
- [ ] **Searchable roster for each event.** See who's registered, and search by player name. First check whether Play Hub makes registration lists available, and whether showing players' names on another site is appropriate.
- [ ] **Mark new events** added since the player's last visit.
- [ ] **Driving time instead of straight-line distance.** Needs a routing service; only if players ask for it.

## Done

- [x] **Dark mode** — Dec 10, 2026. Kept the Forest colours (after comparing three palettes) and added a dark version. It follows the device's light/dark setting, and a sun/moon button in the header overrides it, remembered on the device. The map tiles and intro illustration darken to match. All colours now live in named theme colours at the top of `styles.css`.
- [x] **Larger, clearer text on phones** — Dec 10, 2026. No text below 11px (it went down to 8px), darker grey text throughout, and card titles, venues and details wrap on phones and tablets instead of being cut off. The phone toolbar fits on one line and the map popup fits the screen.
- [x] **No default city, and remember the last search** — Dec 10, 2026. First visits start with an empty search box, a prompt, and a zoomed-out US map with no pins; returning visitors open to their last search, stored only on their device.

- [x] **Filters panel with weekend and skip-day filters** — Dec 10, 2026. One Filters button holds the travel radius, weekend buttons (several can be picked, built from the event data) and Skip days; chips under the search box show what's set and open or close the panel. A bottom sheet on phones. Larger, darker text in the search area.

- [x] **Shareable links and Share button** — Dec 10, 2026
- [x] **Keep the scheduled data refresh from switching itself off** (weekly keepalive) — Dec 9, 2026. Failed-run emails depend on GitHub notification settings.
- [x] **Town suggestions while typing in the location box** — Dec 9, 2026
- [x] **"Near me" location button and ZIP code search fix** — Dec 9, 2026
- [x] **Event list refreshed every 30 minutes**, published as a snapshot so the site can be public — Dec 9, 2026
- [x] **Event times shown in the venue's time zone**
- [x] **Saved events** (♡ and the Saved toggle)
