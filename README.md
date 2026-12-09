# Set Champ Finder

A responsive event finder for Disney Lorcana Set Championships. The page includes address search, a 10–500 mile radius filter, distance/date sorting, saved events, list and map views, and an interactive Leaflet map using OpenStreetMap tiles.

## Run locally

Open index.html in a browser or use VS Code Live Server. Event lookup, address geocoding, and map tiles require an internet connection.

## Live Play Hub event data

The page queries the publicly accessible Play Hub event endpoint using the community-mapped “Drivable Set Championships” quick filter. It requests upcoming events by the entered coordinates and radius, follows result pages, and maps the response fields into the event list.

This is an unofficial integration that uses undocumented Play Hub endpoints. It may need updates if the endpoint or filter changes, and is not affiliated with or endorsed by Ravensburger. The filter ID is resolved from the public quick-filter list at runtime, with a fallback to the last known ID.

Event records are normalized in app.js with an event ID, title, venue, address, city, start date/time, timezone, price, capacity/registration count, coordinates, and Play Hub detail link.

## Location and map services

- Address lookup uses the public Photon geocoder.
- The interactive map uses Leaflet and OpenStreetMap tiles, with attribution on the map.
- Radius filtering uses straight-line distance in miles, not route mileage or driving time.
