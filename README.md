# Kobo2Zotero

[![Zotero](https://img.shields.io/badge/Zotero-10.0.10-red)](#compatibility)
[![Release](https://img.shields.io/github/v/release/core-hn/kobo2zotero?display_name=tag)](../../releases)
[![License](https://img.shields.io/github/license/core-hn/kobo2zotero)](./LICENSE)

Import highlights and notes from a **Kobo** e-reader, plugged in over USB, into **Zotero**.

## Installation

1. Download the latest `.xpi` from the [Releases](../../releases) page.
2. In Zotero, go to **Tools → Plugins**, click the gear icon, and choose **Install Add-on From File**.

## Usage

1. Plug in the Kobo and tap **Connect** on its screen.
2. In Zotero, select a reference, then **right-click → Importer les surlignages Kobo…** (also in the **Tools** menu).

If the Kobo is not connected yet, a waiting window opens and the import starts on its own as soon as the e-reader is detected.

The first import creates a child note. Later imports append only new or modified highlights at the end of that note: existing content, including your own edits, is never rewritten.

## How it works

- **Read-only on the Kobo:** `.kobo/KoboReader.sqlite` is copied to a temporary folder, read there, then the copy is deleted.
- **Matching:** by ISBN, or by title and author. If there is any doubt, the plugin asks. The link is stored in the **Extra** field (`kobo: <id>`); delete that line to choose another book.
- **Tracking:** already imported highlights are listed in `kobo2zotero.json`, in the Zotero data directory. This file is local to each computer; without it, the plugin compares highlights with the text of the note.
- **Deletions:** a highlight deleted on the Kobo stays in Zotero.

## Limits

- The Kobo is detected automatically on macOS only. Elsewhere, set `extensions.kobo2zotero.dbPath` to the path of `KoboReader.sqlite` in Zotero's config editor.
- Highlights are imported as a note, not as annotations in Zotero's EPUB reader.
- Stylus annotations without text are skipped.

## Compatibility

Tested with Zotero 10.0.10.

## Build

```sh
zip -X -j kobo2zotero.xpi manifest.json bootstrap.js prefs.js kobo.svg
```

## Credits and license

Developed by Axelle Abbadie, with **Claude Opus 5.5**.

Distributed under the **GPL-3.0** license. See [`LICENSE`](./LICENSE) for more information.
