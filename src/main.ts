import "./styles.css";
import { mountAds } from "./ads";
import { $, clamp, copy, esc, fmtBytes, nf, plural, toast } from "./dom";
import { marker, type Marker, plainMarker } from "./highlight";
import { FONT_MAX, FONT_MIN, IND_MAX, IND_MIN, IND_STEP, prefs, save as savePrefs } from "./prefs";
import { ancestorHTML, elidedHTML, hitGroupHTML, placeholder, rowHTML, type RowCtx } from "./rows";
import { FRAG, decode, linkFor, supported as canShare } from "./share-codec";
import { clearInspector, paintInspector } from "./panel";
import { hideTip, initTooltips } from "./tooltip";
import { ANC_MAX, MAX_SHARE_ROWS, MAX_SHARE_URL } from "./protocol";
import type {
  ErrorAt,
  FromWorker,
  HitGroup,
  RowDTO,
  SearchQuery,
  SharePayload,
  Stats,
  ToWorker,
} from "./protocol";

/**
 * Your buymeacoffee.com handle, the part after the slash in
 * https://buymeacoffee.com/<handle>. Leave it empty and the button stays
 * hidden, so a placeholder can never ship as a dead link.
 *
 * Deliberately a plain link and not the Buy Me a Coffee widget script: the
 * widget would mean a third-party request on every page load, which both
 * contradicts the promise in the header and would need `script-src` widened in
 * public/_headers.
 */
const COFFEE = "virtualparadox";

const BLOCK = 256; // rows per fetch
const PREFETCH = 2; // screens of look-ahead
/**
 * How long the previous frame may stay on screen after the structure changed.
 *
 * Expanding a node invalidates every cached row, and the replacements are one
 * worker round-trip away, normally a couple of milliseconds. Painting in that
 * gap would blank the whole viewport into placeholders and back, which reads as
 * the tree blinking on every click. So we hold the old frame instead. The bound
 * is here so a pathologically slow rebuild shows placeholders rather than a
 * frozen view.
 */
const STALE_MS = 250;

/** Row height tracks the font size; the virtual list needs it as a number. */
let rowH = 24;

// --------------------------------------------------------------------- state
const scrollEl = $("scroll");
const rowsEl = $("rows");
const canvas = $("canvas");
const qInput = $<HTMLInputElement>("q");

let worker: Worker;
let total = 0;
let gen = -1;
let cache = new Map<number, RowDTO>();
let requested = new Set<number>();
let reqSeq = 0;
let selIndex = -1;
let term = "";
let filterOn = false;
let hitCount = 0;
let hitIndex = -1;
let loading = false;
let hasDoc = false;
/** The painted frame is one structure behind; hold it until the rows land. */
let stale = false;
let staleUntil = 0;
/**
 * Widest row seen so far, and the canvas width that follows from it.
 *
 * Only ever grows within a document. Shrinking it when a run of short rows
 * scrolls into view would claw back the horizontal scroll range under the
 * user's cursor, which reads as the tree jumping sideways on its own.
 */
let wideMax = 0;
function resetWidth(): void {
  wideMax = 0;
  canvas.style.width = "";
}

/** Row whose parents the sticky stack is currently showing, and the chain. */
let ancIndex = -1;
let ancPending = -1;
let ancRows: RowDTO[] = [];
let ancAt: number[] = [];

// -------------------------------------------------------------------- worker
function spawn(): void {
  worker = new Worker(new URL("./worker/tree.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<FromWorker>) => handle(e.data);
  worker.onerror = (e) => {
    fail(e.message || "The worker thread crashed.");
  };
}
const send = (m: ToWorker, transfer?: Transferable[]): void =>
  worker.postMessage(m, transfer ?? []);

function handle(m: FromWorker): void {
  switch (m.t) {
    case "progress":
      showProgress(m.phase, m.pct, m.note);
      break;
    case "ready":
      loading = false;
      hasDoc = true;
      busy(false);
      $("app").dataset.doc = "1";
      $("empty").hidden = true;
      $("dropErr").hidden = true;
      $("dropErrExcerpt").hidden = true;
      $<HTMLButtonElement>("resetBtn").disabled = false;
      $<HTMLButtonElement>("shareBtn").disabled = false;
      paintMeta(m.stats);
      selIndex = -1;
      scrollEl.scrollTop = 0;
      scrollEl.focus();
      // A shared view can point at a row. Select it too, so the panel opens on
      // the thing the sender wanted looked at rather than on nothing.
      if (m.at !== undefined) {
        pointerGone = false;
        setTimeout(() => select(m.at!, true), 0);
      }
      break;
    case "copyNode":
      copyWaiting?.(m.text);
      copyWaiting = null;
      break;
    case "share":
      void onShare(m);
      break;
    case "struct":
      gen = m.gen;
      total = m.total;
      cache = new Map();
      requested = new Set();
      canvas.style.height = `${total * rowH}px`;
      resetWidth();
      resetAncestors();
      $("statusRows").textContent = `${nf(total)} rows`;
      // Every cached row just became invalid, but the replacements have not
      // arrived yet. Keep showing the old ones rather than a screen of
      // placeholders, see STALE_MS.
      stale = true;
      staleUntil = performance.now() + STALE_MS;
      render();
      break;
    case "rows":
      if (m.gen !== gen) break;
      for (let i = 0; i < m.rows.length; i++) cache.set(m.start + i, m.rows[i]);
      render();
      if (selIndex >= 0 && cache.has(selIndex)) requestInspect();
      break;
    case "ancestors":
      if (m.gen !== gen) {
        // The tree was rebuilt while this was in flight. Drop it, but let go of
        // the pending marker as well, otherwise the request is never repeated
        // and the stack stays empty until the user happens to scroll again.
        ancPending = -1;
        render();
        break;
      }
      ancIndex = m.index;
      ancPending = -1;
      ancRows = m.rows;
      ancAt = m.at;
      paintAncestors();
      break;
    case "search": {
      hitCount = m.count;
      hitIndex = -1;
      const el = $("hitcount");
      el.classList.toggle("bad", m.bad);
      qInput.classList.toggle("bad", m.bad);
      paintGroups(m.groups);
      el.textContent = m.bad
        ? "bad pattern"
        : m.count
          ? `${nf(m.count)}${m.capped ? "+" : ""}`
          : term
            ? "none"
            : "";
      break;
    }
    case "reveal":
      hitIndex = m.hitIndex;
      hitCount = m.count;
      $("hitcount").textContent = `${nf(m.hitIndex + 1)}/${nf(m.count)}`;
      select(m.index, true);
      break;
    case "inspect":
      paintInspector(m);
      break;
    case "export": {
      const url = URL.createObjectURL(m.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = m.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 8000);
      toast("Saved");
      break;
    }
    case "error":
      fail(m.message, m.at);
      break;
  }
}

// ------------------------------------------------------------------- loading
/**
 * Drops the painted frame.
 *
 * Only cancelling needs this. A load deliberately leaves the previous document
 * on screen: it is hidden behind the progress card while the new one is read,
 * and if the new one turns out to be malformed the user keeps the tree they
 * were already looking at instead of being left with a blank pane.
 */
function clearView(): void {
  cache = new Map();
  requested = new Set();
  total = 0;
  gen = -1;
  selIndex = -1;
  stale = false;
  rowsEl.innerHTML = "";
  canvas.style.height = "0px";
  resetWidth();
  resetAncestors();
}

/** The stack names row indices, so it cannot outlive a rebuild. */
function resetAncestors(): void {
  ancIndex = -1;
  ancPending = -1;
  ancRows = [];
  ancAt = [];
  $("ancestors").innerHTML = "";
}

/**
 * Back to the state the page opens in.
 *
 * The worker is replaced rather than told to forget: terminating it is the only
 * way to actually hand the document's memory back. View preferences are not
 * touched: someone who set their font size did not ask for that to be undone.
 */
function resetAll(): void {
  worker.terminate();
  spawn();
  loading = false;
  busy(false);
  clearView();
  hasDoc = false;
  $("app").dataset.doc = "0";
  term = "";
  filterOn = false;
  hitCount = 0;
  hitIndex = -1;
  qInput.value = "";
  qInput.classList.remove("bad");
  compileMark();
  $("hitcount").textContent = "";
  $("hitcount").classList.remove("bad");
  paintGroups([]);
  $("filterBtn").setAttribute("aria-pressed", "false");
  $<HTMLButtonElement>("shareBtn").disabled = true;
  dropFragment();
  $("metabar").innerHTML = '<span class="muted">No file loaded</span>';
  $("statusRows").textContent = "";
  clearInspector();
  $("dropErr").hidden = true;
  $("dropErrExcerpt").hidden = true;
  $("empty").hidden = false;
  $<HTMLButtonElement>("resetBtn").disabled = true;
}

/**
 * A view in the address bar belongs to the view that is on screen. Opening
 * anything else has to take it out, or a reload would bring back the shared
 * view instead of the document that replaced it.
 */
function dropFragment(): void {
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
}
function loadFile(file: File): void {
  dropFragment();
  loading = true;
  busy(true);
  resetProgress();
  send({ t: "load", file });
}
function loadText(text: string, name: string): void {
  if (!text.trim()) {
    toast("Nothing to read, the text is empty.");
    return;
  }
  dropFragment();
  loading = true;
  busy(true);
  resetProgress();
  send({ t: "loadText", text, name });
}

/** The failing source, line-numbered, with the offending spot picked out. */
function excerptHTML(at: ErrorAt): string {
  const w = String(at.lines[at.lines.length - 1]?.n ?? at.line).length;
  return at.lines
    .map((l) => {
      const num = `<span class="errNo">${String(l.n).padStart(w, " ")}</span>`;
      if (l.n !== at.line) return num + esc(l.text);
      // the excerpt is the user's own file, so every part of it is escaped
      const i = Math.min(Math.max(at.markCol, 0), l.text.length);
      const j = Math.min(i + 1, l.text.length);
      return (
        num +
        esc(l.text.slice(0, i)) +
        `<b>${esc(l.text.slice(i, j)) || " "}</b>` +
        esc(l.text.slice(j))
      );
    })
    .join("\n");
}

function fail(message: string, at?: ErrorAt): void {
  loading = false;
  busy(false);
  const where = at ? `line ${nf(at.line)}, column ${nf(at.column)}` : "";
  if (hasDoc) {
    // A tree is already on screen; keep it rather than replacing it with an
    // error, and give the message enough time to actually be read.
    toast(where ? `${message}, ${where}` : message, 6000);
    return;
  }
  // Write into the message span, not into #dropErr itself: setting
  // textContent on the container would delete the spans the markup provides
  // for the location and the excerpt.
  $("dropErrMsg").textContent = message;
  $("dropErrWhere").textContent = where;
  const ex = $("dropErrExcerpt");
  if (at) {
    ex.innerHTML = excerptHTML(at);
    ex.hidden = false;
  } else {
    ex.textContent = "";
    ex.hidden = true;
  }
  $("dropErr").hidden = false;
  $("empty").hidden = false;
}

function paintMeta(s: Stats): void {
  // Two groups: what the document is, and what it cost to open. A middot joins
  // facts of the same kind, the bar separates the two groups.
  const dot = '<span class="mdot">·</span>';
  if (s.shared) {
    // A view has no file, no bytes and no parse time to report. What it does
    // have, and what the reader has to know, is that parts of it are missing.
    $("metabar").innerHTML =
      `<b class="sharedTag">Shared view</b>${esc(s.name)}${dot}${nf(s.nodes)} rows` +
      (s.sealed ? `<span class="sep">│</span>${plural(s.sealed, "branch")} not shared` : "");
    return;
  }
  $("metabar").innerHTML =
    `<b>${esc(s.name)}</b>` +
    `${fmtBytes(s.bytes)}${dot}${nf(s.nodes)} nodes${dot}depth ${s.depth}` +
    `<span class="sep">│</span>` +
    `read ${nf(s.readMs)} ms${dot}parse ${nf(s.parseMs)} ms${dot}index ${nf(s.indexMs)} ms`;
}

// ------------------------------------------------------------------ progress
const PHASE_LABEL: Record<string, string> = {
  read: "Reading",
  parse: "Parsing",
  index: "Indexing",
  search: "Searching",
};
function resetProgress(): void {
  for (const el of Array.from($("busySteps").children) as HTMLElement[]) {
    el.dataset.on = "0";
    el.dataset.done = "0";
  }
  $("busyBar").style.width = "0%";
  $("busyPct").textContent = "0%";
}
function showProgress(phase: string, pct: number, note: string): void {
  $("busyPhase").textContent = PHASE_LABEL[phase] ?? phase;
  $("busyNote").textContent = note;
  // Some phases (YAML parsing) cannot report an honest percentage.
  // Show a sweeping bar rather than inventing a number.
  const track = $("busyBar").parentElement!;
  track.classList.toggle("indeterminate", pct === 0);
  $("busyBar").style.width = `${Math.round(pct * 100)}%`;
  $("busyPct").textContent = `${Math.round(pct * 100)}%`;
  const order = ["read", "parse", "index"];
  const at = order.indexOf(phase);
  order.forEach((p, i) => {
    const el = $("busySteps").querySelector<HTMLElement>(`[data-step="${p}"]`);
    if (!el) return;
    el.dataset.on = i === at ? "1" : "0";
    el.dataset.done = at >= 0 && i < at ? "1" : "0";
  });
}
function busy(on: boolean): void {
  $("busy").hidden = !on;
}

// -------------------------------------------------------------------- render
let raf = 0;
function render(): void {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    paint();
  });
}

function paint(): void {
  const top = scrollEl.scrollTop;
  const h = scrollEl.clientHeight;
  const first = Math.max(0, Math.floor(top / rowH) - 6);
  const last = Math.min(total, Math.ceil((top + h) / rowH) + 6);

  // whose children are we looking at? one small message, at most one in flight
  const topRow = Math.min(total - 1, Math.floor(top / rowH));
  if (total > 0 && topRow >= 0 && topRow !== ancIndex && topRow !== ancPending) {
    ancPending = topRow;
    send({ t: "ancestors", index: topRow });
  }

  fetchRange(
    Math.max(0, first - Math.floor((h / rowH) * PREFETCH)),
    Math.min(total, last + Math.floor((h / rowH) * PREFETCH)),
  );

  if (stale) {
    let ready = true;
    for (let i = first; i < last; i++) {
      if (!cache.has(i)) {
        ready = false;
        break;
      }
    }
    if (!ready && performance.now() < staleUntil) return;
    stale = false;
  }

  const ctx = rowCtx();
  let html = "";
  for (let i = first; i < last; i++) {
    const r = cache.get(i);
    html += r ? rowHTML(r, i, ctx) : placeholder(i, rowH);
  }
  rowsEl.innerHTML = html;

  // Rows are absolutely positioned, so the canvas cannot size itself to them.
  // Measure what is on screen and pin the canvas to it, which makes every row
  // end at the same right edge, the thing the sticky ledger sticks to.
  const need = Math.max(rowsEl.scrollWidth, scrollEl.clientWidth);
  if (need > wideMax) {
    wideMax = need;
    canvas.style.width = `${need}px`;
  }
}

function fetchRange(a: number, b: number): void {
  const firstBlock = Math.floor(a / BLOCK);
  const lastBlock = Math.floor(Math.max(a, b - 1) / BLOCK);
  for (let blk = firstBlock; blk <= lastBlock; blk++) {
    if (requested.has(blk)) continue;
    requested.add(blk);
    send({ t: "rows", req: ++reqSeq, start: blk * BLOCK, end: Math.min(total, (blk + 1) * BLOCK) });
  }
}

/**
 * The parents of the topmost visible row, pinned above the tree.
 *
 * Scrolled 40 000 rows into a document, the one thing the screen cannot tell
 * you is which record you are inside. The stack answers that and stays out of
 * the way: it is exactly as tall as the nesting is deep, and past ANC_MAX it
 * keeps the root and the nearest few and elides the middle rather than eating
 * the viewport.
 */
function paintAncestors(): void {
  const box = $("ancestors");
  if (!ancRows.length) {
    box.innerHTML = "";
    return;
  }
  let shown: Array<RowDTO | null> = ancRows;
  let at = ancAt;
  let hidden = 0;
  if (ancRows.length > ANC_MAX) {
    const keep = ANC_MAX - 2;
    hidden = ancRows.length - 1 - keep;
    shown = [ancRows[0], null, ...ancRows.slice(ancRows.length - keep)];
    at = [ancAt[0], -1, ...ancAt.slice(ancAt.length - keep)];
  }
  const last = shown.length - 1;
  const ctx = rowCtx();
  box.innerHTML = shown
    .map((r, i) => (r ? ancestorHTML(r, at[i], i === last, ctx) : elidedHTML(hidden)))
    .join("");
}

/** Matches folded into the few shapes they occupy, in the rail. */
function paintGroups(groups: HitGroup[]): void {
  $("hitGroups").innerHTML = groups.map((g) => hitGroupHTML(g.pattern, g.count, g.first)).join("");
}

/**
 * The compiled query, rebuilt whenever the search changes rather than per row.
 *
 * The tree repaints its whole window on every scroll frame, so this is called
 * a few hundred times a frame; compiling a regular expression in there would
 * show up on a scroll.
 */
let mark: Marker = plainMarker;
function compileMark(): void {
  mark = term ? marker(term, { regex: prefs.sRegex, caseSens: prefs.sCase }) : plainMarker;
}

/** What the row renderer needs that is not in the row. */
function rowCtx(): RowCtx {
  return {
    indent: prefs.indent,
    rowH,
    sel: selIndex,
    pointerGone,
    mark,
    keys: prefs.sKeys,
    values: prefs.sValues,
  };
}

// ------------------------------------------------------------- view settings
/** Pushes font size and indent into the CSS and back into the virtual list. */
function applyView(): void {
  rowH = prefs.font + 11;
  const root = document.documentElement.style;
  root.setProperty("--fs", `${prefs.font}px`);
  root.setProperty("--row", `${rowH}px`);
  root.setProperty("--ind", `${prefs.indent}px`);
  $("fontVal").textContent = String(prefs.font);
  $("indVal").textContent = String(prefs.indent);
  canvas.style.height = `${total * rowH}px`;
  resetWidth(); // every row just changed width
  render();
}

function stepFont(by: number): void {
  const next = clamp(prefs.font + by, FONT_MIN, FONT_MAX);
  if (next === prefs.font) return;
  prefs.font = next;
  applyView();
  savePrefs();
}
function stepIndent(by: number): void {
  const next = clamp(prefs.indent + by, IND_MIN, IND_MAX);
  if (next === prefs.indent) return;
  prefs.indent = next;
  applyView();
  savePrefs();
}

/** With no explicit choice stored, the OS setting wins. */
function effectiveDark(): boolean {
  const t = document.documentElement.dataset.theme;
  if (t === "dark") return true;
  if (t === "light") return false;
  return matchMedia("(prefers-color-scheme: dark)").matches;
}
function applyTheme(): void {
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme;
  else delete document.documentElement.dataset.theme;
  // Label and icon both name the theme you would switch *to*; the CSS picks
  // sun or moon off data-next, so the SVGs survive the label update.
  const next = effectiveDark() ? "light" : "dark";
  $("themeBtn").dataset.next = next;
  $("themeLabel").textContent = next === "dark" ? "Dark" : "Light";
}

// ----------------------------------------------------------------- selection
let inspectTimer = 0;
function select(i: number, scrollTo = false): void {
  selIndex = Math.max(-1, Math.min(total - 1, i));
  if (scrollTo) scrollToIndex(selIndex);
  render();
  requestInspect();
}
function requestInspect(): void {
  clearTimeout(inspectTimer);
  inspectTimer = window.setTimeout(() => {
    const r = selIndex >= 0 ? cache.get(selIndex) : undefined;
    if (r) send({ t: "inspect", id: r.id });
  }, 60);
}
function scrollToIndex(i: number): void {
  const top = i * rowH;
  const h = scrollEl.clientHeight;
  // the sticky stack covers the first rows; treat that as the top of the view
  const pinned = $("ancestors").offsetHeight;
  if (top < scrollEl.scrollTop + pinned + rowH || top > scrollEl.scrollTop + h - rowH * 2) {
    scrollEl.scrollTop = Math.max(0, top - h / 3);
  }
}
function toggleAt(i: number, deep = false): void {
  const r = cache.get(i);
  if (!r || r.n === 0) return;
  send({ t: "toggle", id: r.id, deep });
}

// -------------------------------------------------------------------- events
scrollEl.addEventListener("scroll", render, { passive: true });
window.addEventListener("resize", () => {
  resetWidth(); // a wider viewport must be allowed to widen the rows again
  render();
});

rowsEl.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).classList.contains("pointTag")) {
    pointerGone = true;
    render();
    return;
  }
  const el = (e.target as HTMLElement).closest<HTMLElement>(".row");
  if (!el) return;
  const i = Number(el.dataset.i);
  select(i);
  if ((e.target as HTMLElement).classList.contains("tw")) toggleAt(i, e.altKey);
});
rowsEl.addEventListener("dblclick", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".row");
  if (el) toggleAt(Number(el.dataset.i), e.altKey);
});

$("ancestors").addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".anc");
  if (!el || el.classList.contains("elided")) return;
  const at = Number(el.dataset.at);
  if (at >= 0) select(at, true);
});
$("hitGroups").addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".hitGroup");
  if (el) send({ t: "goto", i: Number(el.dataset.first) });
});

$("collapseBtn").onclick = () => send({ t: "collapseAll" });
$("expandBtn").onclick = () => send({ t: "expandAll" });
/** The chevron points the way the panel will travel when you press it. */
function applyRail(): void {
  const open = $("app").dataset.rail !== "off";
  const btn = $("railBtn");
  const what = open ? "Hide the details panel" : "Show the details panel";
  btn.textContent = open ? "»" : "«";
  btn.setAttribute("aria-expanded", String(open));
  btn.setAttribute("aria-label", what);
  btn.dataset.tip = what;
}
$("railBtn").onclick = () => {
  const app = $("app");
  app.dataset.rail = app.dataset.rail === "off" ? "on" : "off";
  applyRail();
};

$("resetBtn").onclick = () => {
  const ask = $<HTMLDialogElement>("ask");
  ask.returnValue = "";
  ask.showModal();
};
$<HTMLDialogElement>("ask").addEventListener("close", () => {
  if ($<HTMLDialogElement>("ask").returnValue === "reset") resetAll();
});
$("themeBtn").onclick = () => {
  prefs.theme = effectiveDark() ? "light" : "dark";
  applyTheme();
  savePrefs();
};
$("fontDown").onclick = () => stepFont(-1);
$("fontUp").onclick = () => stepFont(1);
$("indDown").onclick = () => stepIndent(-IND_STEP);
$("indUp").onclick = () => stepIndent(IND_STEP);
$("dlAll").onclick = () => send({ t: "export", id: null });
$("dlNode").onclick = () => {
  const r = selIndex >= 0 ? cache.get(selIndex) : undefined;
  if (r) send({ t: "export", id: r.id });
  else toast("Select a row first.");
};
$("cpPath").onclick = () => copy($("railPathText").textContent);
/**
 * Copy value.
 *
 * The panel shows an excerpt: a container is clipped so that selecting a
 * 400 MB node does not ship 400 MB across for someone to glance at. Copying
 * that copied the ellipsis too. So the whole thing is fetched instead, which
 * is what Save subtree writes.
 *
 * The promise is handed to the clipboard rather than awaited first, because
 * WebKit will not write to the clipboard after an await: it wants the write to
 * be the click's doing. A ClipboardItem holding a promise says exactly that.
 */
let copyWaiting: ((text: string) => void) | null = null;
$("cpVal").onclick = () => {
  const r = selIndex >= 0 ? cache.get(selIndex) : undefined;
  if (!r) {
    toast("Select a row first.");
    return;
  }
  copyWaiting?.("");
  const text = new Promise<string>((resolve) => {
    copyWaiting = resolve;
  });
  send({ t: "copyNode", id: r.id });
  void copyBig(text);
};

async function copyBig(text: Promise<string>): Promise<void> {
  try {
    if (typeof ClipboardItem === "function") {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      toast("Copied to clipboard");
      return;
    }
  } catch {
    // Firefox has had ClipboardItem for less time than it has had writeText,
    // and a promise inside one is newer still. Fall through and try the plain
    // way: by then the text has arrived anyway.
  }
  try {
    const t = await text;
    if (!t) return;
    await navigator.clipboard.writeText(t);
    toast("Copied to clipboard");
  } catch {
    toast("Could not copy");
  }
}
// Cancelling kills the worker mid-read, so whatever was on screen belongs to a
// document nothing holds any more. Same end state as Reset, minus the asking:
// you already said stop.
$("cancelBtn").onclick = resetAll;

// ------------------------------------------------------------------ search
/** The term is not trimmed: `^ +` is a real pattern, and in plain mode a
 *  trailing space is a character like any other. */
const query = (): SearchQuery => ({
  term,
  keys: prefs.sKeys,
  values: prefs.sValues,
  regex: prefs.sRegex,
  caseSens: prefs.sCase,
  filter: filterOn,
});
function runSearch(): void {
  compileMark();
  send({ t: "search", q: query() });
  render();
}

/** Mirrors the option flags into the buttons, and says the scope out loud in
 *  the placeholder so "no matches" is never a mystery. */
function applySearchOpts(): void {
  const press = (id: string, on: boolean): void => $(id).setAttribute("aria-pressed", String(on));
  press("optKey", prefs.sKeys);
  press("optVal", prefs.sValues);
  press("optRe", prefs.sRegex);
  press("optCase", prefs.sCase);
  const what = prefs.sKeys && prefs.sValues ? "keys and values" : prefs.sKeys ? "keys" : "values";
  // Two non-breaking spaces, matching the markup's placeholder: they hold the
  // gap between the hint and the key when the field is narrow.
  // eslint-disable-next-line no-irregular-whitespace
  qInput.placeholder = `Search ${what}  /`;
}
function optChanged(): void {
  applySearchOpts();
  savePrefs();
  runSearch();
}
$("optKey").onclick = () => {
  if (prefs.sKeys && !prefs.sValues) return; // the last scope stays on
  prefs.sKeys = !prefs.sKeys;
  optChanged();
};
$("optVal").onclick = () => {
  if (prefs.sValues && !prefs.sKeys) return;
  prefs.sValues = !prefs.sValues;
  optChanged();
};
$("optRe").onclick = () => {
  prefs.sRegex = !prefs.sRegex;
  optChanged();
};
$("optCase").onclick = () => {
  prefs.sCase = !prefs.sCase;
  optChanged();
};

let qTimer = 0;
qInput.addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = window.setTimeout(() => {
    term = qInput.value;
    runSearch();
  }, 220);
});
qInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (hitCount) send({ t: "goto", i: hitIndex + (e.shiftKey ? -1 : 1) });
  } else if (e.key === "Escape") {
    qInput.value = "";
    term = "";
    runSearch();
    scrollEl.focus();
  }
});
$("nextHit").onclick = () => hitCount && send({ t: "goto", i: hitIndex + 1 });
$("prevHit").onclick = () => hitCount && send({ t: "goto", i: hitIndex - 1 });
$("filterBtn").onclick = () => {
  filterOn = !filterOn;
  $("filterBtn").setAttribute("aria-pressed", String(filterOn));
  runSearch();
};

// keyboard
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== qInput) {
    e.preventDefault();
    qInput.focus();
    qInput.select();
    return;
  }
  if (document.activeElement === qInput || loading || total === 0) return;
  const r = selIndex >= 0 ? cache.get(selIndex) : undefined;
  switch (e.key) {
    case "ArrowDown":
      e.preventDefault();
      select(selIndex + 1, true);
      break;
    case "ArrowUp":
      e.preventDefault();
      if (selIndex > 0) select(selIndex - 1, true);
      break;
    case "ArrowRight":
      e.preventDefault();
      if (r && r.n > 0 && !r.x) toggleAt(selIndex);
      else select(selIndex + 1, true);
      break;
    case "ArrowLeft":
      e.preventDefault();
      if (r && r.n > 0 && r.x) toggleAt(selIndex);
      else if (r && r.d > 0) {
        // jump to the nearest shallower row above
        for (let i = selIndex - 1; i >= 0; i--) {
          const p = cache.get(i);
          if (!p) break;
          if (p.d < r.d) {
            select(i, true);
            break;
          }
        }
      }
      break;
    case "Enter":
      e.preventDefault();
      toggleAt(selIndex, e.altKey);
      break;
    case "Home":
      e.preventDefault();
      select(0, true);
      break;
    case "End":
      e.preventDefault();
      select(total - 1, true);
      break;
    default:
      break;
  }
});

// drag & drop, anywhere on the page, whether or not a tree is already open
const veil = (on: boolean): void => {
  $("dropveil").classList.toggle("on", on);
};
["dragenter", "dragover"].forEach((ev) =>
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    veil(true);
  }),
);
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) veil(false);
});
document.addEventListener("drop", (e) => {
  e.preventDefault();
  veil(false);
  const dt = e.dataTransfer;
  const file = dt?.files[0];
  if (file) loadFile(file);
  else {
    const text = dt?.getData("text") ?? "";
    if (text) loadText(text, "dropped text");
  }
});
document.addEventListener("paste", (e) => {
  const cd = e.clipboardData;
  const file = cd?.files[0];
  if (file) return loadFile(file);
  const text = cd?.getData("text") ?? "";
  if (text && document.activeElement !== qInput) loadText(text, "pasted text");
});

$("browseBtn").onclick = () => $<HTMLInputElement>("file").click();
$<HTMLInputElement>("file").onchange = (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) loadFile(f);
  input.value = "";
};
$("pasteBtn").onclick = async () => {
  try {
    const text = await navigator.clipboard.readText();
    loadText(text, "clipboard");
  } catch {
    toast("Press Ctrl+V, the browser did not grant clipboard access.");
  }
};
$("demoBtn").onclick = () => {
  const N = 40_000;
  const cities = ["Amsterdam", "Berlin", "Copenhagen", "Dublin", "Lisbon", "Oslo"];
  const users = Array.from({ length: N }, (_, i) => ({
    id: i,
    name: `user_${i}`,
    email: `user${i}@example.dev`,
    active: i % 3 !== 0,
    score: Number((Math.random() * 100).toFixed(2)),
    address: {
      city: cities[i % cities.length],
      zip: 1000 + (i % 9000),
      geo: {
        lat: Number((47 + Math.random()).toFixed(5)),
        lon: Number((19 + Math.random()).toFixed(5)),
      },
    },
    tags: [`a${i % 7}`, `b${i % 13}`],
    meta: {
      created: `2026-0${1 + (i % 9)}-1${i % 9}T10:00:00Z`,
      note: i % 500 === 0 ? "flagged account" : null,
    },
  }));
  loadText(JSON.stringify({ generated: "demo", count: N, users }), "demo.json");
};

// ------------------------------------------------------------------- sharing
/**
 * A view in a URL fragment.
 *
 * The fragment is the whole reason this can exist here. It is the one part of
 * a URL that a browser never sends to a server, so the contents of a share
 * link are invisible to this site, to the CDN in front of it, and to anything
 * in between. Only whatever you paste it into ever sees it, which is a thing
 * that can be said plainly and is true.
 */
let shareUrl = "";
/**
 * A shared view's pointer, once the reader has waved it away.
 *
 * Local rather than a message back to the worker: the marker is an annotation
 * on a row, and whether this particular reader is still interested in it is
 * not something the document needs to know.
 */
let pointerGone = false;

/** Fills the dialog in, whether or not there turned out to be a link to give. */
async function onShare(m: {
  payload: SharePayload | null;
  rows: number;
  over: boolean;
}): Promise<void> {
  const box = $<HTMLDialogElement>("shareBox");
  const say = (html: string, canCopy: boolean): void => {
    $("shareWhat").innerHTML = html;
    $<HTMLButtonElement>("shareCopy").disabled = !canCopy;
    $("sharePeek").hidden = !canCopy;
    box.classList.toggle("cannot", !canCopy);
    if (!box.open) box.showModal();
  };

  const tooBig = (why: string): void => {
    shareUrl = "";
    say(
      `<b>Too long for a link.</b> ${why}<br />` +
        `Close some branches and share less, or send the data itself: ` +
        `<b>Copy value</b> and <b>Save subtree</b> in the panel both take the ` +
        `whole thing, and neither has a length to worry about.`,
      false,
    );
  };

  if (m.over || !m.payload) {
    tooBig(`You have ${nf(m.rows)} rows open and a link holds about ` + `${nf(MAX_SHARE_ROWS)}.`);
    return;
  }

  const payload = m.payload;
  // The search travels too: it is part of what the sender is looking at, and
  // it is what makes a shared filtered view come out the same at the other end.
  if (term) payload.q = query();
  const json = JSON.stringify(payload);
  const url = await linkFor(payload, location.origin, location.pathname);
  if (url.length > MAX_SHARE_URL) {
    tooBig(
      `This view packs down to ${nf(url.length)} characters, past the ` +
        `${nf(MAX_SHARE_URL)} that survives being pasted into a chat window.`,
    );
    return;
  }

  shareUrl = url;
  $("shareRaw").textContent = JSON.stringify(payload, null, 1);
  const sealed = json.split('"$sealed$"').length - 1;
  say(
    `<b>${nf(payload.rows)} rows</b>, the ones you have open, in a link of ` +
      `${nf(url.length)} characters. ` +
      (sealed === 0
        ? `Nothing is closed, so this is the whole document.`
        : sealed === 1
          ? `1 closed branch stays behind.`
          : `${nf(sealed)} closed branches stay behind.`) +
      (payload.at
        ? ` The row you have selected travels with it, marked <b>look here</b>.`
        : ` Select a row first if you want to point at one.`),
    true,
  );
}

/**
 * Opens a view that arrived in the address bar.
 *
 * Anything malformed is refused rather than half loaded: a link is untrusted
 * input like any other, and the only honest thing to do with one that does not
 * decode is to say so and show the empty card.
 */
async function openShared(): Promise<void> {
  const hash = location.hash;
  if (!hash.startsWith(FRAG)) return;
  if (!canShare()) {
    toast("This browser cannot open share links.", 5000);
    return;
  }
  const payload = await decode(hash);
  if (!payload) {
    toast("That share link is damaged, or is not from this site.", 5000);
    return;
  }
  send({ t: "loadView", payload });
  if (payload.q) {
    // Applied but not saved: the sender's search should not overwrite what the
    // reader had set for themselves.
    prefs.sKeys = payload.q.keys;
    prefs.sValues = payload.q.values;
    prefs.sRegex = payload.q.regex;
    prefs.sCase = payload.q.caseSens;
    filterOn = payload.q.filter;
    $("filterBtn").setAttribute("aria-pressed", String(filterOn));
    term = payload.q.term;
    qInput.value = term;
    applySearchOpts();
    runSearch();
  }
}

$("shareBtn").onclick = () => {
  const r = selIndex >= 0 ? cache.get(selIndex) : undefined;
  send({ t: "share", sel: r?.id ?? null });
};
// Pasting a link into a tab that already has this page open only changes the
// fragment, so nothing reloads and nothing would happen without this.
window.addEventListener("hashchange", () => void openShared());
$<HTMLDialogElement>("shareBox").addEventListener("close", () => {
  if ($<HTMLDialogElement>("shareBox").returnValue === "copy" && shareUrl) copy(shareUrl);
});

// ------------------------------------------------------------- search manual
const helpBtn = $("helpBtn");
const helpPop = $("helpPop");

/** Under the ?, clamped into the viewport, never taller than the room left. */
function placeHelp(): void {
  const at = helpBtn.getBoundingClientRect();
  helpPop.style.maxHeight = `${Math.max(200, window.innerHeight - at.bottom - 24)}px`;
  const box = helpPop.getBoundingClientRect();
  const left = Math.min(
    Math.max(12, at.left + at.width / 2 - box.width / 2),
    window.innerWidth - box.width - 12,
  );
  helpPop.style.left = `${Math.round(left)}px`;
  helpPop.style.top = `${Math.round(at.bottom + 8)}px`;
}
function help(on: boolean): void {
  helpPop.hidden = !on;
  helpBtn.setAttribute("aria-expanded", String(on));
  if (!on) return;
  hideTip(); // the tooltip would sit on top of what it was advertising
  placeHelp();
}
helpBtn.onclick = (e) => {
  e.stopPropagation(); // or the outside-click handler below would close it again
  help(helpPop.hidden);
};
document.addEventListener("click", (e) => {
  if (!helpPop.hidden && !helpPop.contains(e.target as Node)) help(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !helpPop.hidden) help(false);
});
// Reflowing it on resize is more work than it is worth for a panel you read
// once; closing is honest and costs one click.
window.addEventListener("resize", () => help(false));

/**
 * Which engine's string ceiling applies here, asked of the engine's behaviour
 * rather than of the user agent string.
 *
 * It marks one line on the empty card and nothing else, so a browser that
 * matches none of the three loses nothing: all three figures are printed
 * either way. Feature probes because user agent strings lie by design, and
 * because window.chrome is missing in headless Chromium, which would have made
 * the obvious test wrong in exactly the place I test it.
 */
function engineHere(): string | null {
  const w = window as unknown as Record<string, unknown>;
  if (typeof w.mozInnerScreenX === "number") return "firefox";
  if (typeof w.webkitConvertPointFromNodeToPage === "function") return "webkit";
  if (CSS.supports("-webkit-app-region", "no-drag")) return "chromium";
  return null;
}

// -------------------------------------------------------------------- start
function boot(): void {
  $("app").dataset.doc = "0";
  // On a narrow screen the panel is a sheet across the bottom, so it starts
  // closed: the tree is what you came for, and details are one tap away.
  $("app").dataset.rail = window.innerWidth <= 1100 ? "off" : "on";
  applyRail();
  // COFFEE is a constant, so this is always true as shipped. It is the switch
  // that keeps an empty handle from going out as a dead link, and it stays.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (COFFEE) {
    const a = $<HTMLAnchorElement>("coffee");
    a.href = `https://buymeacoffee.com/${COFFEE}`;
    a.hidden = false;
  }
  const engine = engineHere();
  if (engine) {
    const line = document.querySelector<HTMLElement>(`.lim[data-engine="${engine}"]`);
    if (line) line.dataset.here = "1";
  }
  applyTheme();
  applyView();
  applySearchOpts();
  initTooltips(scrollEl);
  spawn();
  void openShared();
  mountAds();
}
boot();
