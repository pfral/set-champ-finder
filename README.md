# Set Champ Finder

A responsive event finder for Disney Lorcana Set Championships, including Local Qualifier (LQ) Set Championships. The page includes address search, a Filters panel (travel radius of 10–500 miles or 15–800 km, weekends, days to skip, and event type), distance/date sorting, saved events, list and map views, and an interactive Leaflet map using OpenStreetMap tiles.

Live site: https://pfral.github.io/set-champ-finder/

## Run locally

1. Make an event snapshot (needs Node 18 or later, takes about 30 seconds):

   ```
   node scripts/fetch-events.mjs
   ```

   This writes `events.json` in the project folder. It is ignored by git; the deployed site builds its own.

2. Serve the folder over HTTP, for example with VS Code Live Server, and open the local address it gives you. Opening `index.html` directly from disk (a `file://` address) does not work, because browsers block reading `events.json` from a page opened that way.

Address geocoding and map tiles require an internet connection.

## Files

- `index.html`: page structure
- `app.js`: loading the snapshot, filtering, list, map, and controls
- `styles.css`: all styles, including responsive and Leaflet map overrides
- `scripts/fetch-events.mjs`: fetches every upcoming Set Championship from Play Hub into `events.json`
- `.github/workflows/deploy.yml`: refreshes the snapshot and publishes to GitHub Pages
- `art/intro-many-stops.svg` and `art/intro-many-stops-dark.svg`: the intro illustration in light and dark mode; unused alternatives are in `art/alternates/`
- `ROADMAP.md`: planned improvements in priority order, and what's done. It isn't published with the site.

## Event data

Play Hub's API only allows browsers on Ravensburger's own site to read it, so the page can't query it directly. Instead, a GitHub Action runs `scripts/fetch-events.mjs` every 30 minutes (and on every push to `main`); see [Refresh timer](#refresh-timer). The script fetches all upcoming Set Championships worldwide, a few dozen requests per run, and publishes them with the site as `events.json`. The page loads that file once and filters it by distance in the browser.

Listings are typically 30–45 minutes old: runs take a minute or two, and Pages caches files for up to about 10 minutes. Registration counts in particular may lag. Running more often than every 15 minutes gains little for those reasons, and adds load on Play Hub. To refresh immediately, run the "Deploy site" workflow from the repository's Actions tab. If a run can't fetch a complete snapshot, it fails without deploying, and the previous version stays live.

The note above the results shows how old the listings are ("Updated 12 minutes ago"). If they're more than 2 hours old, it turns orange and says they may be out of date, so a stalled refresh is visible on the site.

Events are picked by the template Play Hub makes them from (each event's `event_configuration_template`), never by name, since stores name their events however they like. The script reads the template IDs behind Play Hub's own "Drivable Set Championships" quick filter at run time and fetches every one, plus the two known IDs in case the filter changes: `b6f02bc3-b546-4672-94e3-d1e7d5d075a3` for regular Set Championships and `5cefb083-2816-423d-826a-f1657cc7024a` for Local Qualifier (LQ) Set Championships. If the filter ever lists a new template, the run log says so and its events are listed as regular Set Championships. This uses the undocumented Play Hub events endpoint, so it may need updates if Play Hub changes.

On Dec 11, 2026, a scan of all upcoming Lorcana events found about 30 named like Set Championships on other templates: practice nights, kids' events and store-run events borrowing the name. They aren't in Play Hub's own filter, so the site leaves them out.

LQ events get `"type": "lq"` in `events.json`; regular events leave `type` out. LQs follow the same dates and rules as other Set Championships, with different prizing, at stores selected to run one. This project is not affiliated with or endorsed by Ravensburger.

### Refresh timer

GitHub's own schedule (the `cron` lines in `.github/workflows/deploy.yml`) is best effort: on Dec 10, 2026 it ran once in a whole day. So an external timer at [cron-job.org](https://cron-job.org) starts the workflow every 30 minutes through GitHub's API, and the GitHub schedule stays only as a backup. Runs that overlap wait their turn rather than cancel each other.

The timer sends:

- `POST https://api.github.com/repos/pfral/set-champ-finder/actions/workflows/deploy.yml/dispatches`
- Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`
- Body: `{"ref":"main"}`. GitHub answers `204 No Content` when it works.

The token is a fine-grained personal access token limited to this repository, with only the **Actions: Read and write** permission. It can start and re-run workflows, but can't read or change code. When it expires, the timer's requests fail with `401`, listings stop refreshing (pushes still refresh them) and the orange note appears; make a new token and paste it into the timer's `Authorization` header.

GitHub turns off scheduled workflows in public repositories after 60 days with no commits. To prevent that, a keepalive job in the same workflow re-enables it every Monday, which restarts the 60-day clock. If listings stop updating anyway, re-enable the workflow from the Actions tab. Failed runs are emailed to the account that last changed the schedule, if GitHub Actions notifications are turned on in your GitHub notification settings.

## Filters

The **Filters** button opens a panel with the travel radius, the weekends, and days to skip. A mi / km switch beside the radius sets the unit; it defaults to miles for browsers set to the US or UK and kilometres elsewhere, and is remembered on the device. On computers it opens under the search box; on phones it slides up from the bottom of the screen. Chips under the search box show what's set: tapping one opens or closes the panel, and × removes that filter.

- Set Championships run in a window of a few weeks near the end of each set, on Fridays, Saturdays and Sundays. So dates are filtered by **weekend** (Friday to Sunday) rather than by date range. Players can pick any number of weekends.
- The weekends come from the event data, not a list in the code, so each new set's season appears on its own. A weekend drops off once its last event has started. Events on other days of the week show only under "All dates".
- Each weekend shows how many events it has within the radius, after the other filters, so the number matches what choosing it shows.
- **Skip days** leaves out Fridays, Saturdays or Sundays; at least one day stays on.
- Days are the event's local date, in the venue's time zone.
- **Event type** shows all events, regular Set Championships only, or LQs only, with counts. LQs have a purple label, card edge, date tile and map pin.
- Play Hub marks LQ Set Champs only in the US. When the nearest event is outside the US and no LQs are in range, a purple note above the results says so and links to the **About LQ Set Champs** section above the footer, which explains how the program differs by country (for example the UK, where any Set Championship with more than 10 players registered can count). That section has a "Last checked" date: update it with the text when Ravensburger announces more.

## Shareable links

The page address holds the current search, for example `?loc=Chicago%2C+IL&lat=41.88&lon=-87.63&r=120&sort=distance&wk=2027-01-08,2027-01-22&skip=fri&type=lq`, so refreshing, bookmarking and copying the address keep it. The address is updated in place, so the back button isn't filled with every change. The **Share** button opens the system share menu on phones and copies the link on computers.

- Coordinates in links are rounded to two decimals (about 1 km), so a "Near me" search never shares a precise location. If "Near me" couldn't name the town, the link leaves the label out and shows "Shared location".
- The Saved view isn't included: saved events are stored on each device only.
- Weekends in links are named by their Friday's date (`wk`), and skipped days as `fri`, `sat` or `sun` (`skip`). `type` is `set` or `lq`, and is left out when showing both. Weekends that have passed are dropped when the page loads.
- Values from a link are checked: invalid ones are ignored, and the radius is clamped to 10–500 miles (15–800 km when the link has `unit=km`). A link's unit is used only if the visitor hasn't picked their own. Before a starting point is chosen, with the default 50 miles and soonest first, the address stays clean.

## First visit and the remembered search

- A first-time visitor starts with an empty search box. The list shows a prompt to enter a town or ZIP code (or use "Near me"), and the map shows the continental US with no pins. Choosing a place adds the pins and zooms the map to fit the starting point and every event found (no closer than about town level; the travel radius if nothing is found). The ◎ button on the map does the same.
- The last search (location, radius, sort, weekends and skipped days) is kept in the browser's local storage on that device, so a returning visitor opens to their own area. Nothing is sent anywhere.
- A link with a search in it wins over the remembered search. Opening someone else's link doesn't replace the remembered search until the visitor changes something themselves.
- A "Near me" search is remembered with coordinates rounded to about 1 km, the same as in links.

## Light and dark mode

- All colours are named theme colours at the top of `styles.css`: light values under `:root`, dark values under `:root[data-theme='dark']`. Change a colour there rather than in individual rules.
- A small script in the `<head>` of `index.html` sets `data-theme` before the page draws, so there's no flash: the visitor's choice if they used the header toggle (kept in local storage as `setchamp-theme`), otherwise the device's light/dark setting. `app.js` handles the toggle and follows the device changing while the page is open.
- In dark mode the map keeps its normal colours, dimmed slightly with a CSS filter (`--map-tiles`) so it isn't glaring; inverting the tiles into a dark map looked muddy. The dark version of the intro illustration is shown.

## Location and map services

- US ZIP codes (`02134` or `02134-1234`) are looked up with the free Zippopotam.us API, which covers every ZIP. If it's unreachable, the page falls back to Photon and takes its US result.
- Other place names use the public Photon geocoder. On its own, Photon matches postcodes in every country (for example, `10001` is also a postcode in Spain), which is why ZIPs go to Zippopotam first.
- While you type (3+ characters), the search box suggests towns, counties and states from Photon, limited to those place types so businesses and street addresses don't crowd the list. Lookups wait for a 250 ms pause in typing and cancel when superseded, to keep the load on Photon's free public service light. A complete ZIP suggests its town via Zippopotam.
- "Near me" uses the browser's location (it asks permission first). The position is rounded to about 100 m and sent to Photon only to name the town. The button is hidden where browsers don't allow location (pages not served over HTTPS or localhost).
- The interactive map uses Leaflet and OpenStreetMap tiles, with attribution on the map.
- Radius filtering uses straight-line distance, not route mileage or driving time.
