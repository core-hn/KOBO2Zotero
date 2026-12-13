/* Kobo2Zotero */

var PLUGIN_NAME = "Kobo2Zotero";
var PREF_DB     = "extensions.kobo2zotero.dbPath"; // vide = détection automatique
var TOOLS_ID    = "kobo2zotero-tools";
var CTX_ID      = "kobo2zotero-ctx";
var WAIT_ID     = "kobo2zotero-wait";
var MENU_LABEL  = "Importer les surlignages Kobo…";
var NOTE_TITLE  = "Surlignages Kobo";
var STATE_FILE  = "kobo2zotero.json";

// ── Lifecycle ─────────────────────────────────────────────────────────────────

async function startup() {
  await Zotero.initializationPromise;
  for (let win of Zotero.getMainWindows()) addToWindow(win);
}

function shutdown() {
  for (let win of Zotero.getMainWindows()) removeFromWindow(win);
}

function install() {}
function uninstall() {}
function onMainWindowLoad({ window }) { addToWindow(window); }
function onMainWindowUnload({ window }) { removeFromWindow(window); }

// ── UI : menu Outils + clic droit ─────────────────────────────────────────────

function addToWindow(win) {
  addMenuItem(win, "menu_ToolsPopup", TOOLS_ID);
  addMenuItem(win, "zotero-itemmenu", CTX_ID);
}

function addMenuItem(win, popupId, id) {
  var doc = win.document;
  var popup = doc.getElementById(popupId);
  if (!popup || doc.getElementById(id)) return;

  var sep = doc.createXULElement("menuseparator");
  sep.id = id + "-sep";
  popup.appendChild(sep);

  var mi = doc.createXULElement("menuitem");
  mi.id = id;
  mi.setAttribute("label", MENU_LABEL);
  mi.addEventListener("command", function() {
    importHighlights(win).catch(function(e) {
      Zotero.logError(e);
      zalert(win, "Erreur : " + (e.message || e));
    });
  });
  popup.appendChild(mi);
}

function removeFromWindow(win) {
  [TOOLS_ID, CTX_ID, WAIT_ID].forEach(function(id) {
    [id, id + "-sep"].forEach(function(i) {
      var el = win.document.getElementById(i);
      if (el) el.remove();
    });
  });
}

// ── Logique principale ────────────────────────────────────────────────────────

async function importHighlights(win) {
  var item = Zotero.getActiveZoteroPane().getSelectedItems()[0];
  if (!item || !item.isRegularItem()) {
    zalert(win, "Sélectionne une référence Zotero avant d'importer.");
    return;
  }
  if (!Zotero.Libraries.get(item.libraryID).editable) {
    zalert(win, "Cette bibliothèque est en lecture seule.");
    return;
  }

  if (!Zotero.isMac && !Zotero.Prefs.get(PREF_DB, true)) {
    zalert(win, "La Kobo n'est détectée automatiquement que sur macOS.\n\n" +
      "Indique le chemin de KoboReader.sqlite dans la préférence " + PREF_DB + ".");
    return;
  }
  var dbPath = await findKoboDB() || await waitForKobo(win);
  if (!dbPath) return; // attente annulée

  var res = await withKoboDB(dbPath, async function(query) {
    var schema = await readSchema(query);
    var books = await readBooks(query, schema);
    if (!books.length) return { empty: true };
    var book = pickBook(win, item, books);
    if (!book) return null;
    return { book: book, data: await readHighlights(query, schema, book.volumeID) };
  });
  if (!res) return; // annulé
  if (res.empty) {
    zalert(win, "Aucun surlignage trouvé sur la Kobo.");
    return;
  }

  var book = res.book;
  if (getKoboIdFromExtra(item) !== book.volumeID) {
    setKoboIdInExtra(item, book.volumeID);
    await item.saveTx();
  }

  var stats = await saveToNote(item, book, res.data.highlights);

  var msg = "« " + book.title + " »\n\n";
  msg += stats.added || stats.changed
    ? stats.added + " surlignage(s) ajouté(s)" +
      (stats.changed ? ", " + stats.changed + " modifié(s) depuis le dernier import" : "") + "."
    : "Rien de nouveau depuis le dernier import.";
  if (res.data.skipped) {
    msg += "\n" + res.data.skipped + " annotation(s) sans texte (stylet) ignorée(s).";
  }
  zalert(win, msg);
}

// ── Accès à la base de la Kobo ────────────────────────────────────────────────

async function findKoboDB() {
  var custom = Zotero.Prefs.get(PREF_DB, true);
  if (custom) return (await IOUtils.exists(custom)) ? custom : null;
  for (let volume of await IOUtils.getChildren("/Volumes")) {
    let path = PathUtils.join(volume, ".kobo", "KoboReader.sqlite");
    try {
      if (await IOUtils.exists(path)) return path;
    } catch(e) {} // volume illisible : on passe au suivant
  }
  return null;
}

// Fenêtre d'attente : se ferme d'elle-même dès que la liseuse est montée.
// Renvoie le chemin de la base, ou null si l'attente est annulée.
async function waitForKobo(win) {
  var doc = win.document;
  if (doc.getElementById(WAIT_ID)) return null; // une attente est déjà en cours

  var el = function(tag, parent, text, style) {
    var e = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (text) e.textContent = text;
    if (style) e.setAttribute("style", style);
    if (parent) parent.appendChild(e);
    return e;
  };
  var dialog = el("dialog", null, "",
    "width:340px;padding:20px 24px;border:1px solid rgba(128,128,128,.4);border-radius:10px;" +
    "background:var(--material-background, Canvas);color:var(--fill-primary, CanvasText);");
  dialog.id = WAIT_ID;
  el("h2", dialog, "En attente de la Kobo\u2026", "margin:0 0 10px;font-size:1.2em;");
  el("p", dialog, "Branche la liseuse en USB et touche « Connecter » sur son écran. " +
    "L'import démarrera tout seul.", "margin:0 0 14px;line-height:1.4;");
  var cancel = el("button", el("div", dialog, "", "text-align:right;"), "Annuler");
  cancel.addEventListener("click", function() { dialog.close(); });

  doc.documentElement.appendChild(dialog);
  dialog.showModal();
  try {
    // S'arrête aussi avec Échap, à la fermeture de la fenêtre ou à la désactivation du plugin
    while (dialog.open && dialog.isConnected && !win.closed) {
      let path = await findKoboDB();
      if (path) return dialog.open ? path : null;
      await Zotero.Promise.delay(1000);
    }
    return null;
  } finally {
    dialog.remove();
  }
}

// La base est copiée avant lecture : rien n'est jamais écrit sur la liseuse.
async function withKoboDB(dbPath, callback) {
  var { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
  var tmp = PathUtils.join(Zotero.getTempDirectory().path, "kobo2zotero-" + Date.now() + ".sqlite");
  var conn = null;
  try {
    await IOUtils.copy(dbPath, tmp);
    // Écritures récentes pas encore intégrées au fichier principal
    if (await IOUtils.exists(dbPath + "-wal")) await IOUtils.copy(dbPath + "-wal", tmp + "-wal");

    conn = await Sqlite.openConnection({ path: tmp });
    return await callback(async function(sql, params, columns) {
      var rows = await conn.execute(sql, params);
      return rows.map(function(row) {
        var obj = {};
        columns.forEach(function(c) { obj[c] = row.getResultByName(c); });
        return obj;
      });
    });
  } finally {
    if (conn) await conn.close();
    for (let suffix of ["", "-wal", "-shm", "-journal"]) {
      await IOUtils.remove(tmp + suffix, { ignoreAbsent: true });
    }
  }
}

// Type et Color n'existent pas dans les anciens firmwares.
async function readSchema(query) {
  var names = (await query("PRAGMA table_info(Bookmark)", [], ["name"])).map(function(r) { return r.name; });
  if (!names.length) throw new Error("Base Kobo non reconnue (table Bookmark absente).");
  var hasType = names.includes("Type");
  return {
    type: hasType ? "b.Type" : "NULL",
    color: names.includes("Color") ? "b.Color" : "NULL",
    where: "COALESCE(b.Hidden, 'false') NOT IN ('true', 1)" +
      (hasType ? " AND COALESCE(b.Type, '') <> 'dogear'" : "")
  };
}

async function readBooks(query, schema) {
  var rows = await query(
    "SELECT b.VolumeID AS volumeID, c.Title AS title, c.Attribution AS author, c.ISBN AS isbn, " +
    "COUNT(*) AS count FROM Bookmark b LEFT JOIN content c ON c.ContentID = b.VolumeID " +
    "WHERE " + schema.where + " AND (TRIM(COALESCE(b.Text, '')) <> '' OR TRIM(COALESCE(b.Annotation, '')) <> '') " +
    "GROUP BY b.VolumeID ORDER BY c.Title",
    [], ["volumeID", "title", "author", "isbn", "count"]
  );
  rows.forEach(function(r) {
    r.title = r.title || decodeURIComponentSafe(String(r.volumeID).split("/").pop());
  });
  return rows;
}

async function readHighlights(query, schema, volumeID) {
  var rows = await query(
    "SELECT b.BookmarkID AS id, b.ContentID AS contentID, b.Text AS text, b.Annotation AS note, " +
    "b.StartContainerPath AS path, b.StartOffset AS offset, b.ChapterProgress AS progress, " +
    "b.DateCreated AS date, " + schema.type + " AS type, " + schema.color + " AS color " +
    "FROM Bookmark b WHERE b.VolumeID = ? AND " + schema.where,
    [volumeID],
    ["id", "contentID", "text", "note", "path", "offset", "progress", "date", "type", "color"]
  );
  var contents = await query(
    "SELECT ContentID AS id, CAST(ContentType AS TEXT) AS type, Title AS title, VolumeIndex AS idx " +
    "FROM content WHERE BookID = ? AND CAST(ContentType AS TEXT) IN ('9', '899') ORDER BY VolumeIndex",
    [volumeID], ["id", "type", "title", "idx"]
  );

  var highlights = [];
  var locate = chapterLocator(contents);
  rows.forEach(function(r) {
    r.text = (r.text || "").trim();
    r.note = (r.note || "").trim();
    if (!r.text && !r.note) return;
    var loc = locate(r.contentID);
    r.spine = loc.spine;
    r.chapter = loc.title;
    r.position = positionOf(r.path, r.offset);
    highlights.push(r);
  });
  highlights.sort(compareHighlights);
  return { highlights: highlights, skipped: rows.length - highlights.length };
}

// ── Chapitres et ordre de lecture ─────────────────────────────────────────────

// content : type 9 = fichiers du livre, type 899 = entrées de la table des matières
// (ContentID du fichier suivi de « -n » ou « #ancre-n »).
function chapterLocator(contents) {
  var files = contents.filter(function(c) { return c.type === "9"; });
  var toc   = contents.filter(function(c) { return c.type === "899" && c.title; });

  var titles = files.map(function(f) {
    var entry = toc.find(function(t) {
      return t.id.startsWith(f.id) && /^($|[-#])/.test(t.id.slice(f.id.length));
    });
    if (entry) return entry.title.trim();
    return f.title && !/\.x?html?\b|[\/\\]/i.test(f.title) ? f.title.trim() : "";
  });

  return function(contentID) {
    var i = files.findIndex(function(f) { return f.id === contentID; });
    if (i < 0) return { spine: Infinity, title: "" };
    // Un chapitre peut s'étendre sur plusieurs fichiers : on remonte au dernier titre connu
    var j = i;
    while (j > 0 && !titles[j]) j--;
    return { spine: i, title: titles[j] };
  };
}

// « span#kobo\.12\.3 » (kepub) ou « …#point(/1/4/2:223) » (epub) → suite de nombres
function positionOf(path, offset) {
  var fragment = String(path || "").split("#").slice(1).join("#");
  var nums = (fragment.match(/\d+/g) || []).map(Number);
  if (nums.length) nums.push(offset || 0);
  return nums;
}

function compareHighlights(a, b) {
  if (a.spine !== b.spine) return a.spine < b.spine ? -1 : 1;
  if (a.position.length && b.position.length) {
    for (var i = 0; i < Math.min(a.position.length, b.position.length); i++) {
      if (a.position[i] !== b.position[i]) return a.position[i] - b.position[i];
    }
  }
  return (a.progress || 0) - (b.progress || 0) ||
    String(a.date || "").localeCompare(String(b.date || ""));
}

// ── Association livre ↔ référence ─────────────────────────────────────────────

function pickBook(win, item, books) {
  var known = getKoboIdFromExtra(item);
  var linked = known && books.find(function(b) { return b.volumeID === known; });
  if (linked) return linked;

  var ref = {
    title: item.getField("title") || "",
    isbn: item.getField("ISBN") || "",
    authors: item.getCreators().map(function(c) { return c.lastName; })
  };
  var ranked = books.map(function(b) { return { book: b, score: matchScore(ref, b) }; })
    .sort(function(a, b) { return b.score - a.score; });

  // Association automatique seulement si un livre, et un seul, correspond sans ambiguïté
  if (ranked[0].score >= 3 && (ranked.length === 1 || ranked[1].score < 3)) return ranked[0].book;

  var labels = ranked.map(function(r) {
    return r.book.title + (r.book.author ? " — " + r.book.author : "") + " (" + r.book.count + ")";
  });
  var selected = {};
  var ok = Services.prompt.select(win, PLUGIN_NAME,
    "Quel livre de la Kobo correspond à :\n« " + ref.title + " » ?\n\n" +
    "Seuls les livres qui contiennent des surlignages sont proposés.", labels, selected);
  return ok ? ranked[selected.value].book : null;
}

// 4 = ISBN identique, 3 = titre et auteur, 2 = titre seul, 1 = auteur seul
function matchScore(ref, book) {
  var isbns = isbnList(ref.isbn);
  if (isbnList(book.isbn).some(function(i) { return isbns.includes(i); })) return 4;

  var a = normalize(ref.title), b = normalize(book.title);
  var sameTitle = !!a && !!b &&
    (a === b || a === normalize(mainTitle(book.title)) || normalize(mainTitle(ref.title)) === b);
  var bookAuthor = " " + normalize(book.author) + " ";
  var sameAuthor = ref.authors.some(function(name) {
    var n = normalize(name);
    return n && bookAuthor.includes(" " + n + " ");
  });
  return sameTitle ? (sameAuthor ? 3 : 2) : (sameAuthor ? 1 : 0);
}

function mainTitle(title) {
  return String(title || "").split(/\s*[:(]|\.\s|\s[-–—]\s/)[0];
}

function normalize(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/œ/g, "oe").replace(/æ/g, "ae")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Tous les ISBN d'un champ, ramenés au format à 13 chiffres
function isbnList(s) {
  return (String(s || "").replace(/[-‐-―]/g, "").match(/\b(?:97[89]\d{10}|\d{9}[\dXx])\b/g) || [])
    .map(function(isbn) {
      if (isbn.length === 13) return isbn;
      var base = "978" + isbn.slice(0, 9), sum = 0;
      for (var i = 0; i < 12; i++) sum += Number(base[i]) * (i % 2 ? 3 : 1);
      return base + (10 - sum % 10) % 10;
    });
}

function getKoboIdFromExtra(item) {
  var m = (item.getField("extra") || "").match(/^kobo:[ \t]*(.+)$/m);
  return m ? m[1].trim() : null;
}

function setKoboIdInExtra(item, volumeID) {
  var extra = item.getField("extra") || "";
  var line = "kobo: " + volumeID;
  item.setField("extra", /^kobo:/m.test(extra)
    ? extra.replace(/^kobo:.*$/m, function() { return line; })
    : line + (extra ? "\n" + extra : ""));
}

// ── Note Zotero ───────────────────────────────────────────────────────────────

// Le contenu existant de la note n'est jamais réécrit : les nouveautés vont à la fin.
async function saveToNote(item, book, highlights) {
  var state = await readState();
  var key = item.libraryID + "/" + item.key;
  var entry = state[key] || {};

  var note = await findNote(item, entry.noteKey);
  var imported = note && entry.noteKey === note.key ? entry.imported || {} : {};
  var existing = note ? plainText(note.getNote()) : "";

  var added = [], changed = [];
  highlights.forEach(function(h) {
    var sig = signature(h);
    var previous = imported[h.id];
    imported[h.id] = sig;
    if (previous === sig) return;
    if (previous) { changed.push(h); return; }
    // Suivi absent (autre ordinateur, fichier perdu) : on se fie au texte de la note
    if (existing && existing.includes(squash(h.text)) && existing.includes(squash(h.note))) return;
    added.push(h);
  });

  if (added.length || changed.length) {
    var today = new Date().toLocaleDateString("fr-FR");
    if (!note) {
      note = new Zotero.Item("note");
      note.libraryID = item.libraryID;
      note.parentID = item.id;
      note.setNote(buildHeader(book, today) + buildHighlights(added));
    } else {
      var html = "<hr/>\n";
      if (added.length) html += "<h2>Ajouts du " + today + "</h2>\n" + buildHighlights(added);
      if (changed.length) html += "<h2>Modifiés sur la Kobo (" + today + ")</h2>\n" + buildHighlights(changed);
      note.setNote(appendHtml(note.getNote(), html));
    }
    await note.saveTx();
  }

  if (note) {
    state[key] = { noteKey: note.key, imported: imported };
    await writeState(state);
  }
  return { added: added.length, changed: changed.length };
}

async function findNote(item, noteKey) {
  var notes = await Zotero.Items.getAsync(item.getNotes());
  return notes.find(function(n) { return n.key === noteKey; }) ||
    notes.find(function(n) { return plainText(n.getNote()).startsWith(NOTE_TITLE); }) || null;
}

function buildHeader(book, today) {
  return "<h1>" + NOTE_TITLE + " – " + esc(book.title) + "</h1>\n" +
    "<p>" + (book.author ? esc(book.author) + " · " : "") + "Importé le " + today + "</p>\n";
}

function buildHighlights(highlights) {
  var parts = [], chapter = null;
  highlights.forEach(function(h) {
    if (h.chapter !== chapter) {
      chapter = h.chapter;
      parts.push("<h3>" + esc(chapter || "Chapitre inconnu") + "</h3>");
    }
    var ref = [];
    if (h.progress > 0) ref.push("≈ " + Math.round(h.progress * 100) + " % du chapitre");
    if (/^\d{4}-\d{2}-\d{2}/.test(h.date || "")) {
      ref.push(h.date.slice(0, 10).split("-").reverse().join("/"));
    }
    parts.push('<p><span style="color: ' + colorToDot(h.color) + '">■</span> ' + ref.join(" · ") + "</p>");
    if (h.text) parts.push("<blockquote><p>" + escLines(h.text) + "</p></blockquote>");
    if (h.note) parts.push("<p>→ <em>" + escLines(h.note) + "</em></p>");
  });
  return parts.join("\n") + "\n";
}

// L'éditeur de Zotero enveloppe les notes dans un <div data-schema-version> : rester dedans
function appendHtml(current, html) {
  var wrapped = /^<div\b[^>]*data-schema-version/.test(current) && /<\/div>\s*$/.test(current);
  return wrapped ? current.replace(/<\/div>\s*$/, function() { return html + "</div>"; }) : current + "\n" + html;
}

// ── Suivi des imports (local à cet ordinateur) ────────────────────────────────

function statePath() {
  return PathUtils.join(Zotero.DataDirectory.dir, STATE_FILE);
}

async function readState() {
  if (!(await IOUtils.exists(statePath()))) return {};
  try {
    return await IOUtils.readJSON(statePath());
  } catch(e) {
    Zotero.logError(e);
    return {};
  }
}

async function writeState(state) {
  await IOUtils.writeJSON(statePath(), state, { tmpPath: statePath() + ".tmp" });
}

function signature(h) {
  return Zotero.Utilities.Internal.md5(h.text + "\u0000" + h.note);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function colorToDot(color) {
  return { 0: "#F9A825", 1: "#E53935", 2: "#1E88E5", 3: "#43A047" }[color || 0] || "#999999";
}

function squash(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function plainText(html) {
  return squash(String(html || "").replace(/<br\s*\/?>|<\/(?:p|h\d|blockquote|li|div)>/gi, " ").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&"));
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch(e) { return s; }
}

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escLines(s) {
  return esc(s).replace(/\s*\r?\n\s*/g, "<br/>");
}

function zalert(win, msg) {
  Services.prompt.alert(win, PLUGIN_NAME, msg);
}
