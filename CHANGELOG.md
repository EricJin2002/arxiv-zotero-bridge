# Changelog

All notable changes to this project are documented here.

## [0.7.5] - 2026-12-23

- Save new arXiv and Scholar Inbox papers directly to the personal library with no collections, independent of the selected Zotero folder or group. Metadata writes now use the same local authorization as PDF imports.
- Use the returned item key for PDF import so the script no longer needs to search for a newly created paper.

## [0.7.4] - 2026-12-11

- Sped up PDF chunk decoding with a preallocated byte array and a direct loop, avoiding a callback for every byte.
- Resume transfers immediately on private storage notifications instead of polling every 50 ms. Transfer-tab closure is also handled by an event; deadline and cleanup protections remain in place.
- Kept the existing 1 MiB chunks, 8 MiB relay threshold, and upload flow. Added regression coverage for acknowledgements and tab closure while timers are suspended.

## [0.7.3] - 2026-12-11

- Fixed large PDF imports hanging at `Writing PDF to Zotero…` when Tampermonkey's serialized request exceeded Chromium's 64 MiB extension-message limit. Uploads of 8 MiB or more now transfer through private, acknowledged 1 MiB chunks to a temporary local Zotero tab, which sends the file directly to the same-origin upload endpoint and closes automatically. Small uploads keep the existing request path.
- Added an independent request watchdog and abort handling so a missing extension callback becomes a retryable error instead of an endless progress indicator.
- Separated transfer progress from the final file-write stage; downloading or transferring 100% no longer implies that Zotero has finished importing the PDF.
- Restricted upload destinations to the configured Zotero origin and upload endpoint, disabled upload redirects, and added transfer cleanup on failure or source-page closure.
- Added dependency-free regression tests for 70 MiB byte-for-byte HTTP transfer, bounded message sizes, timeouts, aborts, corrupt chunk ordering, and destination validation.

## [0.7.2] - 2026-08-27

- Fixed a bug where the Scholar Inbox options bar (Bookmark, arXiv, PDF, …) would collectively lose its labels and show only centered icons. The app hides all menu text when any label overflows its column; the long "Add to Zotero" label triggered that. The Zotero label now uses its own class outside the app's overflow probe, so it can no longer hide the other items' text.
- Shortened the Zotero labels to fit the narrow column: `In Zotero` / `No PDF` / `Add` (green / green / red). The full description is still exposed via `aria-label`.
- Fixed digest navigation: clicking **Previous Digest** / **Next Digest** (or the date picker) now refreshes the Zotero state. The script tracks the digest date shown in the header, re-fetches the paper list with the same `date`/`from`/`to` parameters the app uses, and keys each card's state by the paper (title + URL) — so changed cards are re-checked while papers that appear in multiple digests keep their state.

## [0.7.1] - 2026-08-27

- Redesigned the Scholar Inbox digest button to match the look of the app's own options bar (Bookmark, arXiv, PDF, …). It is now a full menu row — a circular **Z** icon on the left and a status label on the right — cloned from the app's `NavigationItemButton`, so it inherits the same MUI layout, sizing, and hover behavior.
- The icon and label are colored by the Zotero state instead of a small status dot: green for `In Zotero` / `In Zotero · No PDF`, red for `Add to Zotero`, and a neutral color while unknown.
- Labels are now explicit (`Zotero`, `Zotero…`, `In Zotero`, `In Zotero · No PDF`, `Add to Zotero`) so the action is clear without a tooltip.

## [0.7.0] - 2026-08-27

- Added Scholar Inbox support: on `www.scholar-inbox.com/digest`, every card in the **Relevant Papers** list gets a Zotero button in its right-side options bar.
- The digest button checks local Zotero automatically and adapts to the result: open the existing PDF, download a missing PDF, or add the paper (metadata + PDF import).
- arXiv papers on the digest are handled like arXiv pages (canonical ID matching, arXiv metadata, arXiv PDF import); other papers are matched by DOI/exact title and import their Scholar Inbox cached PDF when available.
- arXiv page behavior is unchanged; metadata and PDF import code paths are now shared between the arXiv and digest flows.

## [0.6.0] - 2026-08-20

- Added automatic Zotero launch with a manual fallback and startup wait.
- Added GitHub update metadata.

## [0.5.1] - 2026-08-20

- Unified new-paper and missing-PDF imports into one observable workflow.
- Removed the race caused by Connector's asynchronous attachment downloader.

## [0.5.0] - 2026-08-20

- Added PDF download size and progress bar.

## [0.4.0] - 2026-08-19

- Added missing-PDF recovery for existing Zotero items.
- Added local-only file-upload protection.

## [0.3.0] - 2026-08-19

- Added **Add to Zotero** and arXiv metadata extraction.

## [0.2.0] - 2026-08-19

- Integrated the UI into arXiv's **Access Paper** panel.

## [0.1.0] - 2026-08-19

- Added arXiv matching, Zotero lookup, PDF discovery, and **Open in Zotero**.
