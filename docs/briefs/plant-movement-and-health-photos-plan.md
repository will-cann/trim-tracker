# Plant movement planning from history, and photos + mobile on plant health

Written 2026-12-03. Two features planned together because they share the room
map, the health-event log and the phone-in-the-room workflow.

## Where the code stands

- `shared/plantMap/cohorts.ts` `proposeLayout()` fills a room row-major by
  cohort (feed → flower length → stretch) and skips hot cells. Its inputs are
  `strains.feed_profile`, `strains.default_flowering_days` and
  `strains.stretch_trait`: per-strain constants someone typed in, not
  observations.
- `shared/plantMap/movePlanner.ts` `planMoves()` is the reactive planner (rot
  found → cull / isolate / relocate / inspect).
- `plant_health_events` snapshots room + cell + flowering day per observation,
  so disease history per cell survives harvests. It is the only *measured*
  history the planner has.
- There is no height data anywhere. `harvest_plant_weights` is keyed by
  `plant_number`, not plant or cell, so yield never lands on a cell. Actual
  flower length (`flowering_date` → `harvested_date`) is derivable but unused.
- Health events take issue, severity (or rot score), date and a note. Nothing
  in the app stores files; the document readers send images to Claude as
  base64 and discard them.
- `src/components/PlantMap/*` has no responsive classes at all. The grid, the
  cell panel and the planner panels assume a desktop width.

## Feature 1: plant movement planning from historical data

Goal: decide where a cohort goes in a flower room using what the facility has
actually measured (height, feed, flower length, rot, yield), not just strain
defaults.

### Data capture (migration 07x)

- `plant_observations`: `plant_id` / `plant_batch_id`, room + cell snapshot,
  `observed_at`, `flowering_day`, `height_cm`, optional `canopy_note`, `source`
  (`manual` | `sheet` | `ai`). Height is the gap; feed and flower length come
  from existing tables.
- Add `plant_id`, `room_id`, `position_row/col` snapshots to
  `harvest_plant_weights` so yield lands on a cell.
- `rooms.layout_meta.feedZones`: which rows share an irrigation line. Without
  it "feed" is just a label; with it the planner can enforce one feed program
  per zone.
- Capture paths, cheapest first: bench-level height entry on the map ("Row 3
  averages 34 in", applied to every plant in the row); a height row in the
  room-sheet workbook import (`roomSheet.ts`); an AI action `log_measurement`
  ("bench 3 is at 34 inches, bench 4 at 29").

### Derived cultivar profile (nightly, in the `utils/metrics.ts` registry)

- Per strain, and per strain × room: median actual flowering days, height at
  day 21 and at harvest, stretch ratio (harvest height ÷ flip height), yield
  per plant, botrytis incidence per 100 plant-cycles.
- `effectiveTraits(strain)`: observed values once there are ≥ 3 cycles,
  blended toward the typed default below that, with a confidence flag the UI
  shows ("stretch: high, from 4 cycles" vs "default").

### Planner changes (`cohorts.ts`, pure, tested)

- Replace the three trait inputs with `effectiveTraits`; add expected final
  height as a fourth dimension so a bench ends up level under the lights.
- Score placements instead of pure row-major: penalties for mixed feed in one
  zone, mixed finish dates on one bench, height variance within a bench,
  high-susceptibility plants in high-risk cells; low-yield cells get the
  plants with the least to lose. Deterministic, with a one-line reason per
  placement.
- New entry point `planFlip(sourcePlants, targetRoom)` for the veg → flower
  move, which is when placement actually gets decided.

### UI

- "Plan this flip" in `CohortPanel`: choose batch / veg room → target room →
  proposed layout coloured by trait, with reasons, drag to adjust, apply
  through the existing `set-plant-positions` / `plant-actions` placements, or
  create a `place_plants` human task.
- Strain profile card: observed vs default per trait with cycle count.
- AI: read-only `plan_flip`, action `log_measurement`.

### Risks

The feature is only as good as the height data, so the capture UX decides
whether it works; start with bench-level entry, not per-plant. Profiles need a
few cycles before they beat the defaults, so ship with the blended fallback
and make the confidence visible. Metrc sync does not help (no height in
Metrc).

## Feature 2: photos on plant health reports, and a mobile layout

### Storage

- Photo bytes live in Postgres (`plant_health_photo_blobs`, bytea, full +
  thumbnail) behind `netlify/functions/utils/photoStore.ts`, so an object
  store can replace it later without touching callers. The client downscales
  to ≤ 1600 px JPEG before upload so a request stays well under Netlify's
  6 MB body cap; the thumbnail is generated client-side at the same time, so
  no server-side image processing is needed.
- `plant_health_photos` rows hang off events (`event_id`), so one capture
  works for individually tracked plants and for table-room cell scores. A
  photo logged on several plants at once shares one blob.
- `plant-health-photo` serves bytes from a signed, expiring URL
  (`PHOTO_URL_SECRET`), because `<img src>` cannot carry the Bearer token.

### Capture and display

- "Add photos" in `LogHealthEventModal` (`<input type=file accept="image/*"
  capture="environment" multiple>`), thumbnails and a lightbox in
  `HealthEventLog`, thumbnails in the table panel and the table-room
  inspector.
- Later: "Suggest from photo" (Claude vision proposes contaminant + severity,
  grower confirms; never auto-logs), and a photo attached to an AI `log_issue`
  message becomes the event's photo.

### Mobile layout

- Detect narrow viewports (same approach as the picker's `lib/layout.ts`) and
  switch the room view: horizontally scrollable grid with pinch zoom or a
  bench-by-bench list under ~768 px; cell panel and planner become bottom
  sheets (`DialogDrawer` exists); 44 px tap targets; a "Quick log" path of
  tap cell → camera → issue → save in three screens.
- Dashboard cards and tables stack; the schedule view collapses to a day list.
- Verify in Vite + headless Chrome at 390 px like the picker runs.

### Risks

Photo bytes multiply fast with multiple photos per event; cap photos per event
and purge photos on resolved events older than N months in
`cron-compute-metrics`. Serve thumbnails for lists, full images only in the
lightbox. The mobile work is the larger of the two halves.

## Order

1. Photos on health events (storage + modal + log). Self-contained,
   immediately useful to a grower walking a room.
2. Mobile layout for the room view and the quick-log flow, since photos are
   taken on a phone.
3. Height capture (bench-level entry, sheet import, AI action) so data starts
   accumulating.
4. Cultivar profiles and the scored `planFlip`, once a cycle or two of heights
   exist; the planner upgrade can ship earlier with the blended defaults.
