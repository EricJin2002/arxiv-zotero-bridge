# arXiv ↔ Zotero Bridge

[简体中文](README.zh-CN.md)

A privacy-focused Tampermonkey userscript that connects arXiv abstract pages — and the Scholar Inbox digest — to your local Zotero library.

It answers one question immediately: **is this paper already in Zotero?** If it is, the script opens the existing local PDF attachment so your annotations, highlights, and reading position remain intact. If it is not, the script can save the metadata and import the PDF into Zotero.

## Features

- Detects canonical arXiv IDs and treats `v1`, `v2`, and later versions as the same paper.
- Searches the local Zotero library by arXiv ID, URL, DOI, and exact title fallback.
- Displays a compact status inside arXiv's **Access Paper** panel.
- On the Scholar Inbox **Digest** page, adds a Zotero button to the right-side options bar of every paper card in **Relevant Papers**.
- Opens the existing Zotero PDF attachment through `zotero://open-pdf`.
- Saves new papers from arXiv and Scholar Inbox to **My Library → Unfiled Items**, even when a collection or group library is selected. Existing items keep their collections.
- Preserves the title, authors, abstract, date, arXiv ID, URL, and DOI. arXiv categories are saved as tags.
- Recovers a missing PDF by attaching it to the existing Zotero item instead of creating a duplicate parent item.
- Shows PDF download size and progress.
- Can attempt to launch Zotero when its local API is unavailable.
- Never replaces or deletes an existing PDF.
- No analytics, telemetry, remote database, or third-party data upload.

## Requirements

- Windows 10 or later
- Zotero with Local API write support (tested with Zotero 10)
- Tampermonkey on Edge or Chrome

In Zotero, enable:

`Settings → Advanced → Allow other applications on this computer to communicate with Zotero`

## Installation

### Install from GitHub

Open [arxiv-zotero-bridge.user.js](https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js). Tampermonkey should offer to install it.

### Manual installation

1. Open the Tampermonkey dashboard.
2. Create a new userscript.
3. Replace the editor contents with `arxiv-zotero-bridge.user.js`.
4. Save the script and open an arXiv abstract page.

Allow Tampermonkey to connect to `127.0.0.1`, `localhost`, `arxiv.org`, and `scholar-inbox.com` when prompted.

## Status and actions

| Status | Meaning / action |
| --- | --- |
| `✓ In Zotero` | A matching item and local PDF were found. Click **Open in Zotero**. |
| `✓ In Zotero · No PDF` | The item exists without a local PDF. Click **Download PDF**. |
| `Not in Zotero` | No reliable match was found. Click **Add to Zotero**. |
| `Multiple Zotero matches` | The best match is ambiguous, so nothing is opened automatically. |
| `Zotero local API disabled` | Enable local communication in Zotero settings. |
| `Zotero connection unavailable` | Zotero is not reachable. Click **Start Zotero**. |

The first local write may cause Zotero to request authorization. Choose **Always Allow**, because importing a PDF requires multiple consecutive local write operations.

For PDFs of 8 MiB or more, the script temporarily opens a background tab on Zotero's local `http://127.0.0.1:23119/connector/ping` page (or `localhost`). Keep this tab open until it closes automatically. This lets large files reach Zotero without exceeding Tampermonkey's extension-message limit. After updating from an older version, allow the script to run on these local pages if Tampermonkey asks. If the transfer tab cannot start, the import reports a timeout and can be retried.

## Scholar Inbox Digest support

On `www.scholar-inbox.com/digest`, the script watches the **Relevant Papers** list and adds one extra option to the vertical options bar on the right of every paper card. It is built as a clone of the app's own menu rows (the same layout as **Bookmark**, **arXiv**, **PDF**, …): a circular **Z** icon on the left and a status label on the right. The row checks your local Zotero automatically in the background as each card renders, and both the icon and the label are colored by the result.

| Button state | Label (icon color) | Click action |
| --- | --- | --- |
| Checking | `Zotero…` (dimmed) | Working; safe to ignore. |
| In Zotero · has PDF | `In Zotero` (green) | Open the existing PDF in Zotero. |
| In Zotero · no PDF | `No PDF` (green) | Download the PDF into the existing item. |
| Not in Zotero | `Add` (red) | Add the paper to Zotero (metadata + PDF when possible). |
| Unknown | `Zotero` (neutral) | Click to check Zotero. |

Labels are kept short to fit the narrow options column (the descriptive version is exposed via `aria-label`).

Switching digests works: the script tracks the digest date shown in the header's date button and re-fetches the paper list with the same `date`/`from`/`to` parameters the app itself uses. Each card's Zotero state is keyed by the paper (title + URL), so clicking **Previous Digest** / **Next Digest** re-checks the cards that changed and keeps the state of papers that appear in multiple digests.

Behavior notes:

- Papers with an arXiv ID are handled exactly like arXiv pages: canonical-ID matching, full arXiv metadata, and arXiv PDF import.
- Non-arXiv papers are matched by DOI and then exact title. They are saved as a `journalArticle` (or `preprint` for bioRxiv/medRxiv/ChemRxiv), and their PDF is imported from the Scholar Inbox cached copy when the paper is cached.
- Paper metadata for the digest is read from the page's own same-origin API and card DOM — the script never sends your digest data anywhere else.
- The button only appears on the digest's **Relevant Papers** cards, not on the Trending bar.

## Matching

Matching is intentionally conservative:

1. Exact canonical arXiv ID
2. Exact arXiv abstract/PDF URL
3. DOI
4. Exact normalized title as a fallback

If multiple candidates have the same best score, the script refuses to choose one automatically.

## Privacy and safety

- Zotero remains the source of truth for metadata, attachments, annotations, tags, and collections.
- Existing attachments are always preferred.
- The script never overwrites or deletes PDFs.
- Zotero API credentials are stored only in Tampermonkey's private script storage.
- PDF import is aborted if Zotero returns a non-loopback upload address.
- Large-file transfer chunks and authorization headers use private Tampermonkey storage, are cleared after transfer, and are never exposed in the relay tab's URL or page content. Uploads cannot follow redirects.
- No library data, PDFs, or annotations are sent to analytics or third-party services.

## Starting Zotero in the background

The script can request `zotero://` when Zotero is offline, but browsers may require a user click before opening an external application. For the most reliable setup, start Zotero with Windows and keep it minimized:

1. Press `Win + R` and enter `shell:startup`.
2. Add a shortcut to `C:\Program Files\Zotero\zotero.exe`.
3. In the shortcut properties, set **Run** to **Minimized**.

For system-tray behavior, see [Minimize Zotero To Tray](https://github.com/B3000Kcn/minimize-zotero-to-tray).

## Development

The project is deliberately distributed as one dependency-free userscript. Main responsibilities are separated into arXiv parsing, Zotero reads and writes, PDF attachment import, and UI state management.

```powershell
node --check .\arxiv-zotero-bridge.user.js
node --test .\tests\pdf-upload.test.cjs
```

## Limitations

- Local writes and PDF recovery currently target Zotero 10.
- Automatic `zotero://` launching is subject to browser external-protocol restrictions.
- The script currently targets personal library items, not Zotero group libraries.

## License

[MIT](LICENSE)
