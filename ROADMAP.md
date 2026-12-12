# Roadmap

Planned improvements to Set Champ Finder, most important first within each section. Move items between sections to change priorities. When something ships, tick it and move it to **Done** with the date.

## Up next

- [ ] **"Spots open only" filter.** A filter to hide full events. (The coloured spots badges on each card shipped Dec 12.)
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
- [ ] **Better support outside the US.** ZIP lookup is US-only: check that Canadian and UK postcodes (like "M5V 2T6", "SW1A 1AA") find the right place.
- [ ] **Searchable roster for each event.** See who's registered, and search by player name. First check whether Play Hub makes registration lists available, and whether showing players' names on another site is appropriate.
- [ ] **Mark new events** added since the player's last visit.
- [ ] **Driving time instead of straight-line distance.** Needs a routing service; only if players ask for it.

## Done

- [x] **LQ note for players outside the US** — Dec 12, 2026. Play Hub marks LQ Set Champs only in the US (all 235 LQs in the data are US events); in the UK, any Set Championship with more than 10 players registered reportedly counts toward a Local Qualifier invite, and other countries have no details yet. A purple note above the results explains this when the nearest event is outside the US and no LQs are in range, and an "About LQ Set Champs" section above the footer covers each country with a "Last checked" date. Update that section as Ravensburger announces more.
- [x] **Miles or kilometres** — Dec 12, 2026. A mi / km switch beside the travel radius in Filters. The default follows the browser's region (miles in the US and UK, km elsewhere), the choice is remembered on the device, and share links carry it (`&unit=km`) unless the visitor has picked their own. In km the radius runs 15–800 in steps of 5, and the chip, results line, card distances, map popups and share text all follow the unit.
- [x] **Clearer event cards** — Dec 12, 2026. The date tile shows the weekday (SAT 9 JAN). The spots count ("12 / 40 spots") is a coloured badge: green, orange when a quarter or fewer spots are left (or 3 or fewer), red when full. A small "Play Hub ↗" tag replaces the bare arrow, and it and the heart have larger tap areas. Larger card text and a shorter intro on phones, a darker keyboard focus outline, and a shorter freshness note. Find events now closes the filter panel.
- [x] **Reliable refresh and a stale-data warning** — Dec 11, 2026. GitHub's own 30-minute schedule ran once in a day, so listings went 7 hours stale and new events (like an LQ in Nashua, NH) were missing. An external timer at cron-job.org now starts the refresh every 30 minutes, with GitHub's schedule kept as a backup. The note above the results shows how old the listings are and turns orange past 2 hours.
- [x] **Set Champs picked by every template in Play Hub's filter** — Dec 11, 2026. The fetch already picked events by template, not name; it now uses every template ID behind Play Hub's "Drivable Set Championships" filter instead of only the first, with the two known IDs as a fallback. A scan of all upcoming events found no official Set Champs on other templates.
- [x] **LQ Set Championships** — Dec 10, 2026. Local Qualifier Set Champs are fetched alongside regular ones (Play Hub template `5cefb083-2816-423d-826a-f1657cc7024a`, read from each event's `event_configuration_template`). They have a purple label, card edge, date tile and map pin, and an Event type filter (All / Set Champs / LQs only, with counts) that works in links and the remembered search. Possible follow-up: show LQ prize details if Play Hub provides them.
- [x] **Dark mode** — Dec 10, 2026. Kept the Forest colours (after comparing three palettes) and added a dark version. It follows the device's light/dark setting, and a sun/moon button in the header overrides it, remembered on the device. The map keeps its normal colours, dimmed slightly, and the intro illustration has a dark version. All colours now live in named theme colours at the top of `styles.css`.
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
