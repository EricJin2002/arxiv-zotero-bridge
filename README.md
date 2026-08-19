# arXiv ↔ Zotero Bridge

[简体中文](README.zh-CN.md)

A privacy-focused Tampermonkey userscript that connects arXiv abstract pages to your local Zotero library.

It answers one question immediately: **is this paper already in Zotero?** If it is, the script opens the existing local PDF attachment so your annotations, highlights, and reading position remain intact. If it is not, the script can save the metadata and import the PDF into Zotero.

## Features

- Detects canonical arXiv IDs and treats `v1`, `v2`, and later versions as the same paper.
- Searches the local Zotero library by arXiv ID, URL, DOI, and exact title fallback.
- Displays a compact status inside arXiv's **Access Paper** panel.
- Opens the existing Zotero PDF attachment through `zotero://open-pdf`.
- Saves new papers with title, authors, abstract, date, arXiv ID, URL, DOI, and categories.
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

Allow Tampermonkey to connect to `127.0.0.1`, `localhost`, and `arxiv.org` when prompted.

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
```

## Limitations

- Local writes and PDF recovery currently target Zotero 10.
- Automatic `zotero://` launching is subject to browser external-protocol restrictions.
- The script currently targets personal library items, not Zotero group libraries.

## License

[MIT](LICENSE)
