# Photomap

Your local photo library on a world map, with a zoomable timeline that acts as a filter. Everything runs on your machine, and your photos are only changed when you ask: `bun run writeback --apply`, `bun run compress --apply`, writing edits into a file, or deleting a photo (to the Trash).

## Run

```bash
bun install
bun run scan ~/Pictures        # index a folder (incremental on later runs)
bun run dev                    # http://photomap.localhost:4747
```

You can also start the server with an empty index and add folders from the UI (**Library → Add & scan**).

| Command                                                                                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run scan <folder…>`                                                                                         | Register folders and index them; prints library stats. A subfolder of an indexed folder rescans just that part; a parent folder absorbs the indexed folders inside it. Quote paths with spaces (unquoted ones are rejoined when unambiguous)                                                                                                                                                                                                                                                                                                             |
| `bun run scan`                                                                                                   | Rescan every registered folder (only new or changed files are read)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `bun run scan --thumbs`                                                                                          | Also pre-generate every grid thumbnail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `bun run backfill [-v]`                                                                                          | Dry run: estimate locations for photos without GPS from photos taken around them (bursts, same spot before and after, home, nearby)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `bun run backfill --apply=high\|medium\|low`                                                                     | Write those estimates to the index at or above a confidence; files are never touched. `--undo` removes them                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `bun run estimates <file.json> [--min=…]`                                                                        | Apply reviewed estimates (`[{ id, lat, lon, confidence }]`, e.g. worked out series by series from the GPS photos around them) to photos still without a location, at or above a confidence (default medium). Marked `inferred:series`, which `backfill` leaves alone. `--dry-run` previews, `--undo` removes them                                                                                                                                                                                                                                        |
| `bun run geotag <lat, lon> <from> [to]`                                                                          | Tag photos without GPS taken in a time range (local time at that place), e.g. `bun run geotag 48.8584, 2.2945 2019-07-14` or `… "2019-07-14 15:00" "2019-07-14 15:30"`. Coordinates paste straight from Google Maps. `--dry-run` previews, `--clear` removes manual tags. Manual tags survive rescans                                                                                                                                                                                                                                                    |
| `bun run writeback [folder…] [-v]`                                                                               | Dry run: list the files whose hand-set dates and locations (from the app or `geotag`) aren't in the file yet. Inferred ones are never written                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bun run writeback [folder…] --apply`                                                                            | Write them into the files with `exiftool`: EXIF date, offset and GPS for photos, QuickTime date and location for videos. The file's modified time is kept, and so is the original as `<name>_original` unless `--no-backup`. Files that already agree are skipped                                                                                                                                                                                                                                                                                        |
| `bun run compress <folder…> [-v]`                                                                                | Dry run: how many JPEGs of 1 MB or more have not been compressed yet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `bun run compress <folder…> --apply --originals <folder> [--delete-after <days>] [--every <days>] [--limit <n>]` | Re-encode them with MozJPEG at full resolution, aiming at half the picture's size and never below quality 70. All metadata, HDR data and motion clips are kept byte for byte, and compressed files are marked so they are never done twice. Each original is copied to the originals folder first, and deleted only with `--delete-after`, once kept that long and while the compressed photo is whole. `--every` makes it do nothing until that many days after the last complete run, for a daily timer; a stop at any moment leaves every photo whole |
| `bun run start`                                                                                                  | Run the server without watch mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `bun test`                                                                                                       | Run the tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bun run typecheck`                                                                                              | Type check (`bun check`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `bun lint` / `bun lint --fix`                                                                                    | Lint, optionally applying the safe fixes. It's Bun's built-in command; there's no `lint` script because one would shadow it                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `bun run format` / `bun run format:check`                                                                        | Format the codebase (`bun fmt`, Prettier-compatible, configured in `.prettierrc.json`), or only check it                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Environment: `PORT` (default 4747), `HOST` (default 127.0.0.1), `PHOTOMAP_DATA` (default `./data`). Phone sync: `PHOTOMAP_SYNC_DIR` (the default sync folder, `~/Pictures/Photomap Sync`), `PHOTOMAP_SYNC_PORT` (default `PORT` + 1), `PHOTOMAP_SYNC_URL` (the address phones use, when it can't be detected), `PHOTOMAP_SYNC_NAME` (shown in the app).

**Requirements:** `ffmpeg`/`ffprobe` on PATH for video metadata and poster frames, and `exiftool` for `writeback` (`brew install exiftool`). The typecheck, lint and format commands need Bun 1.4.4 or newer (`bun upgrade --canary` until it's released). On macOS, HEIC and RAW files are decoded with the built-in `sips`.

## Docker / OrbStack

With OrbStack running, start Photomap from this project directory:

```bash
docker compose up -d --build --wait
```

Open [photomap.local](http://photomap.local), or [HTTPS](https://photomap.local) through OrbStack's automatic HTTPS proxy. The custom domain and proxy port are configured with [OrbStack container labels](https://docs.orbstack.dev/docker/domains); no hosts-file changes are needed.

If a browser reports `ERR_ADDRESS_UNREACHABLE` while another browser or `curl` can reach the app, check **macOS System Settings → Privacy & Security → Local Network** and allow that browser, then fully quit and reopen it. These [permissions are per application](https://support.apple.com/guide/mac-help/mchla4f49138/mac). Also check any local-network permission prompt in the browser itself.

If both the browser and `curl` time out on `photomap.local` while `docker compose ps` shows a healthy app, try `docker compose restart app` to refresh OrbStack's domain routing, then reload the page. This restarts only Photomap and leaves the local data in place.

The container mounts this project's entire `data/` directory at `/app/data`: the SQLite index, its WAL/SHM files, and thumbnail cache stay on the Mac. Location and date edits update the existing `data/index.sqlite`; stopping, rebuilding, or removing the container does not delete them. The database and photos are excluded from the image.

`~/Pictures/My Photos` is mounted writable at its **same absolute path**, so existing indexed paths keep working without rescanning or rewriting the database. Both CameraRoll and Google Photos remain where they are. To use another library directory, set `PHOTOMAP_PHOTOS` in the shell or a local `.env` file before starting Compose. Its path must match the absolute paths in the index. Additional folders outside that directory need additional bind mounts with matching source and target paths. Missing source directories cause startup to fail rather than creating empty folders.

Use either the Docker server or the native server at a time when editing or scanning the shared index; this keeps background scans, thumbnails, and SQLite locking on one side of the macOS/Linux boundary. Stop the Docker server with `docker compose stop` before switching to `bun run dev`. To back up the data folder, stop the app first and include the complete folder, including any WAL file.

```bash
docker compose logs -f app                 # server logs
docker compose stop                       # stop; all local data stays in place
docker compose up -d --build --wait        # start again, or rebuild after code changes
docker compose exec app bun run scan      # rescan registered folders
docker compose exec app bun run writeback # preview pending metadata writes (add --apply to write them)
```

The library is writable so the viewer can delete photos, write edits into files and save edited copies. Deleted photos go to the Mac's Trash: `~/.Trash` is mounted at the same path and `PHOTOMAP_TRASH_DIR` points at it. macOS won't let the container list the Trash, but moving files into it works. Files deleted from Docker don't get Finder's "Put Back"; drag them out of the Trash instead. Natively, Photomap uses the system Trash and "Put Back" works. A restored file is indexed again as a new photo on the next scan. The image includes ffmpeg, ExifTool, LibRaw (RAW), and heif-convert (HEIC/HEIF). Linux decoding may differ from macOS ImageIO. Revealing files in macOS Finder requires running the app natively.

`HOST=0.0.0.0` is used inside the container, and the only host port published is phone sync's 4748. Since the container can't see the Mac's wifi address, set `PHOTOMAP_SYNC_URL=http://<your Mac's IP>:4748` in `.env` before turning sync on. Phone sync can write anywhere in `PHOTOMAP_SYNC_ROOT` (default `~/Pictures`), which is mounted writable. Photomap refuses any folder outside the shared ones, so files can never end up inside the container. `PHOTOMAP_ALLOWED_HOSTS` explicitly permits `photomap.local` and the service's OrbStack domain; other custom hosts and cross-origin writes are rejected.

## Using it

The header switches between two views, **Map** and **Gallery**; the app reopens in the one you used last.

- **Gallery:** every photo, newest first, grouped by day with the countries visited, in justified rows. Click or drag anywhere on the date rail on the right to jump to that point in time; it shows the month as you scroll.
  - **Selecting:** hover a photo and click its circle, Shift-click to extend a range, or use a day header's circle to select the whole day. Esc clears.
  - **Set location** places all selected photos at once, using the same map picker as single photos. **⋯ → Reset** puts back what the files say. **⋯** also has **Make private**, and **Remove from album** inside an album, when they apply.
- **Map:** photos cluster by location, and each cluster shows its most recent photo and a count. Click a cluster to zoom into it. A cluster that can't be split any further (same spot) opens its photos. **Fit to photos** zooms to whatever the current filter matches.
- **Timeline:**
  - Drag to select a range. It snaps to the bar size you're viewing.
  - Click a bar to select it, and double-click to zoom into it.
  - Scroll or pinch to zoom, and drag the axis to pan. **Esc** clears the selection.
  - Bars are stacked: orange is geotagged, grey has no location.
  - **Map area only** counts just the photos inside the visible map.
- **Sidebar:** photos in the visible map area (newest first), plus a **No location** tab for photos without GPS. Hovering a thumbnail pings its spot on the map and its time on the timeline.
- **Viewer:** ← → to move, **i** for info, **Esc** to close. "Show on map" flies to the photo, and "Show in Finder" reveals the file. **⋯ → Delete** moves the photo to the Trash. The pencils next to the date and location change them, and **Reset** goes back to what the file says. On a phone, swipe sideways to slide between photos and down to close. The info is a panel at the bottom: drag it (or tap its handle) between one line, half the screen and full, or hide it with the info button. It stays the way you left it as you move between photos, and hidden until you bring it back.
- **Editing:** **Edit** (or **e**) in the viewer opens the editor. **Crop** has free and 16:9 / 4:3 / 1:1 crops (click a ratio again for portrait), a straighten dial and 90° turns; **Tweaks** has HDR, brightness, contrast, highlights, shadows, black point, saturation, warmth, tint, pop and vignette. **Save** keeps the edits in the index and leaves the file alone (thumbnails and the viewer show the edited version; **⋯ → Revert to original** undoes it). **Save as copy** writes `<name>-edited.<ext>` next to the original, with its metadata. **⋯ → Write edits into file** replaces the original's pixels for good (JPEG, PNG, WebP and TIFF only; HEIC and RAW edits can be saved as a JPEG copy).
- The map position and time selection live in the URL, so you can bookmark a view.

## Phone sync

The Android app in [`mobile/`](mobile/README.md) sends the photos and videos on your phone to Photomap over wifi, as original files with their GPS intact.

1. In **Library → Phone sync**, tick **Accept paired phones** and choose **Local network** or **Tailscale** above the pairing code.
2. In the app, tap **Scan pairing code** and point it at the screen.
3. Pick how far back to look (7 days to everything) and tap **Sync now**.

Every folder on the phone syncs unless you turn it off under **Phone folders**, Screenshots for example. Folders that appear later sync too. Turning one off keeps what Photomap already has from it.

For Tailscale, connect both devices to the same tailnet and set `PHOTOMAP_SYNC_TAILSCALE_URL` on the server (in `.env` for Docker Compose) to its Tailscale address and sync port, for example `http://100.x.y.z:4748`. If your Docker port mapping binds to specific host addresses, publish the sync port on the Tailscale IP as well. Restart Photomap to apply the setting. The phone saves the address from the QR code. To switch networks, unpair in the phone app and scan the other code. Both addresses use the same sync history. Manual sync can use mobile data over Tailscale, and daily scheduled sync still requires Wi-Fi.

The sync folder is `~/Pictures/Photomap Sync` unless you set `PHOTOMAP_SYNC_DIR`. **Change** next to it picks another one, created if needed. Files received earlier stay where they are and aren't sent again. Files can go into `<year>/<month>` folders or straight into the sync folder, to match a flat camera roll. Photos the library already has are skipped too, matched by file name and capture time (within 14 hours, since the library stores local time), so pointing sync at a camera roll you copied over before doesn't duplicate it.

The phone lists its photos from that date, the server says which ones it doesn't have, and only those are sent, one at a time and streamed straight to disk. Files land in the sync folder as `<year>/<month>/<name>`, and the server starts a library scan as soon as the phone marks its final upload. If the transfer is interrupted or an older app sends no marker, the server scans after eight seconds without a new file. The server remembers each file by name and capture time, so moving or renaming files afterwards doesn't make the phone send them again. A sync that's stopped or interrupted just picks up the rest next time.

Sync runs on its own port (`PHOTOMAP_SYNC_PORT`), listening on the local network. It serves only the sync API, which requires the token from the pairing code; the rest of Photomap stays on localhost. **Unpair all phones** issues a new token. Turning sync off closes the port, and the setting is remembered across restarts.

## People

The **People** tab groups photos by detected faces. Groups start unnamed. Open a group to see its date range, pick a cover, or show its geotagged photos on the map. Use **Merge with…** to combine it with another group. The selected group keeps its name and chosen cover when it has them. A photo can appear in more than one group, and two faces in the same photo count as one photo after a merge.

Use **Hide person** on a group to move it out of the main People grid. Open the **Hidden people** card at the end of the grid and choose **Unhide person** to restore a group. Its photos stay in the library, and face matching continues to update the group.

**Possible matches** at the top of People lists unnamed groups that look like someone you've named but weren't close enough to merge on their own. Answer **Yes** to merge the group into that person, or **No** to leave it unnamed. A **No** is remembered: that person isn't suggested for the group again, and automatic merging never combines them. An unnamed group's own page asks the same question under its title.

To clean up several unnamed groups at once, click **Select** or press and hold an unnamed group in the People grid. Pick the groups you want to change. **Merge…** asks you which group to keep, and **Hide selected** moves the selection to **Hidden people**.

Matching assigns each face to the closest group. After each detection run, unnamed groups that look like the same person are merged into a named group or a larger unnamed one, as long as the two groups don't share a photo. To rebuild the groups from scratch after an update to the matching, run `bun run people:regroup` (in Docker: `docker compose exec app bun run people:regroup`). Named and hidden people keep their faces and absorb the faces that match them. Every other face is grouped again, so merges between unnamed groups may change.

Docker Compose includes the local detection models and enables background matching for new or changed photos as they are indexed. The People data is stored in the existing SQLite index. Set `PHOTOMAP_PEOPLE_AUTO=0` in `.env` to pause automatic detection.

### Isolated preview

Run the experiment against a SQLite backup. Use a fresh trial directory for each snapshot so any earlier People results stay intact. SQLite's backup command includes committed changes from the live WAL.

```sh
umask 077
mkdir -p data/people-trial/models
sqlite3 -readonly data/index.sqlite ".backup data/people-trial/index.sqlite"
python3 -m venv data/people-trial/venv
data/people-trial/venv/bin/pip install opencv-python-headless==5.1.0.95
curl -fL https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx -o data/people-trial/models/yunet.onnx
curl -fL https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx -o data/people-trial/models/sface.onnx

PHOTOMAP_DATA="$PWD/data/people-trial" \
  PHOTOMAP_FACE_PYTHON="$PWD/data/people-trial/venv/bin/python" \
  bun run people:detect

PHOTOMAP_DATA="$PWD/data/people-trial" \
  PHOTOMAP_FACE_PYTHON="$PWD/data/people-trial/venv/bin/python" \
  PHOTOMAP_PEOPLE_PREVIEW=1 PHOTOMAP_PEOPLE_AUTO=1 PORT=4757 bun run start
```

Open [People in the preview](http://127.0.0.1:4757/#view=people). The preview listens on loopback and supports People edits and rescans of its registered folders. Phone sync is disabled. The detector reads indexed photos and RAW images locally, including private photos. The normal visibility filter applies to groups, dates, photo counts, and cover images. Videos and files marked missing are skipped.

With automatic detection enabled, use **Library → Rescan all folders** in the preview to pick up new photos in the registered folders. The preview checks its own index for new or changed files and matches them in the background. Matches use the existing groups, including your merges. Faces that match no group start new groups. The preview has its own index, so changes indexed only by the regular app appear after a preview rescan.

The detector saves progress in batches. You can run `bun run people:detect` again to resume or process pending photos manually. Add `--retry-failed` with the same environment to retry files that failed to process. The copy contains the face embeddings and your People edits.

## How it works

```
scan ──► SQLite index (bun:sqlite) ──► Bun.serve ──► React + MapLibre
          + thumbnail cache             /api/points (binary columns)
                                        /thumb/:size/:id, /original/:id
```

- **Scanner** (`src/scan/`):
  - Walks the folders, skipping hidden folders, `.photoslibrary` and `.lrdata`. Reads EXIF with `exifr` and video tags with `ffprobe`.
  - Unchanged files (same size and mtime) are skipped, and deleted files are marked missing.
  - Countries come from an offline lookup with `country-coder`.
- **Dates** (`src/scan/datetime.ts`): stored as _wall-clock time where the photo was taken_, plus the UTC offset when known. The offset comes from, in order of preference:
  1. EXIF offset tags
  2. the GPS UTC timestamp
  3. the time zone at the GPS position

  Without a capture date, the time comes from, in order:
  1. a full date and time in the camera app's filename (`IMG_20161203_193220`), which also beats the weaker create/modify dates that editors rewrite;
  2. those create/modify dates;
  3. XMP dates;
  4. the GPS clock, or just the GPS date when the time is garbage (some HTC phones);
  5. video creation tags (a GoPro writes its local clock there, though the tag claims UTC);
  6. a date-only filename, or a millisecond timestamp in it (`FB_IMG_1501315576710`);
  7. the file's mtime.

  Picasa's placeholder date (2002-12-08 12:00) is ignored.

  After each scan, photos still without a real date get one from their neighbours (`src/scan/dates.ts`), most precise first:
  1. the unedited original next to an edited copy;
  2. files numbered just before and after it on the same day (`IMAG0169`…`IMAG0171`);
  3. when an editor saved the file. Photoshop's XMP IDs are time-stamped UUIDs, and a photo is taken before it's edited;
  4. numbered neighbours further apart, if consistent with that save time;
  5. the year in a Google Takeout folder name ("Photos from 2012").

  Each photo records which source was used. The viewer flags estimates, and the gallery puts year-only photos under "2012 · Date unknown". When extraction improves, `EXTRACTOR_VERSION` in `scanner.ts` makes the next scan re-read every file once.

- **Client:** the browser downloads one compact binary array (about 30 bytes per photo) and does clustering (`supercluster`, in a Web Worker) and timeline counts locally, so filtering never waits on the server.
- **Thumbnails:** generated by `sharp`, falling back to `sips` and `ffmpeg`. They're cached under `data/thumbs` and generated on demand plus in the background after scans.
- **Edits** (`src/edits/`): stored as JSON on the photo row. One pipeline (`tweaks.ts`) runs in the browser for the live preview and on the server for thumbnails, copies and rewrites. Its local effects read luminance maps made at a fixed size, so a 1600px preview and a full-size original come out the same.
- **Security:** the server binds to localhost, rejects foreign `Host` headers and cross-site writes, and only serves files that are in the index. Phone sync, when on, is a separate listener that only accepts uploads carrying the pairing token.

Map tiles come from [OpenFreeMap](https://openfreemap.org) (OpenStreetMap data). They are the only network requests the app makes.

## Ideas for next steps

- Offline map tiles (Protomaps `.pmtiles` file)
- City-level place names (GeoNames) and place search
- Suggested locations for photos without GPS (from nearby-in-time geotagged ones); GPX import
- Trips: auto-group by time gaps and distance from home
- Heatmap and "route of the day" map modes
- Duplicate detection; local semantic search (CLIP)
