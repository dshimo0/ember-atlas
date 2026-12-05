# Explorer map and heatmaps

Reference: the owner’s attached FIRMS screenshot and annotations on the local Explorer. Implementation: /?region=pantanal&month=2024-09&series=reference&panel=map#region-picker. Inspected in the Codex browser at desktop size and with a 390 px viewport override.

The reference’s geographic image, outlined extents, red hotspot marks and dark right-hand layer panel appear in the local result. The surrounding Ember Atlas page and study area selector follow the existing app. The official FIRMS capture shows a global rolling period. The implementation plots the selected UTC month and product within the project’s retrieved areas.

Review fixes implemented and rechecked: the world map opens at the start of its section, the active marker reads clearly on the basemap, and the annual grid opens near the selected month on narrow screens. The spatial section remains within the viewport and its annual grid scrolls independently.

Observed in the browser: zoom out and recenter returned from a 300 km scale to the original 100 km scale for the Pantanal rectangle. Choosing September 12 changed the day parameter and retained the 1,324-detection label. All three color legends rendered. The leap-year grid contained 366 dates. Layer switches independently hid hotspots and boundaries. September 2024 SP displayed nine study rectangles and 3,788 occupied cells. August 2024 SP displayed an empty layer and an explicit coverage message. The checked route reported zero console errors.

final result: passed


## Shared navigation and demo release

Reviewed Explore, Demo, Pitch, Methods, Challenge, About, Discover, the observation workspace and Credits locally at 1366 and 390 px. The shared navigation and segmented EN/PT-BR and theme controls are present across the nine routes. Language and theme persist when moving between pages. Explore opens its shared filters inside the map. Escape dismisses the map panel and returns focus to its trigger. Calendar continues to use the same form in its normal page position.

The Demo page plays the 30-second narrated MP4, and Challenge links to the same path. The credit page identifies the source of the world basemap and limits the hotspot layer to the retrieved regional products. The earlier observation workspace remains a separate evidence view. Translation copy still uses the existing catalog.

Local HEAD and GET for /demo.mp4 returned HTTP 200 and video/mp4. Vercel production deployment dpl_9sFERYASVE2WbPyPGzvcbeUDkxVv was verified anonymously on 2026-11-16. The homepage opens the monthly Explorer, Discover and its compatibility path remain accessible, and the rest of the audited routes returned HTTP 200. The public MP4 matched the local SHA-256 and returned HTTP 206 for a range request. The video was copied byte for byte and the file timestamps were recorded by the filesystem.
