/// <reference lib="webworker" />
import yaml from "js-yaml";
import { parseJson, parseNdjson, looksLikeNdjson, JsonError, findJsonFault } from "./parse-json";
import { parseXml, XmlError } from "./parse-xml";
import {
  ERR_CONTEXT,
  ERR_LINE_CLIP,
  type ErrorAt,
  MAX_FILTER,
  MAX_HITS,
  MAX_KEY_NAMES,
  MAX_ROWS,
  PREVIEW_CHARS,
  PREVIEW_ITEMS,
  VALUE_CLIP,
  type Fmt,
  type FromWorker,
  type HitGroup,
  type Kind,
  MAX_GROUPS,
  MAX_SHARE_ROWS,
  type Phase,
  type PreviewItem,
  type RowDTO,
  type ClippedString,
  type SealedNode,
  type SearchQuery,
  type SharePayload,
  type Stats,
  type ToWorker,
} from "../protocol";

/**
 * Everything below lives on the worker thread. The parsed document never
 * crosses back to the UI, structured-cloning a million-node object costs about
 * as much as parsing it did. The UI only ever asks for the rows it can see.
 */

interface TNode {
  id: number;
  key: string;
  isIdx: boolean;
  value: unknown;
  kind: Kind;
  depth: number;
  parent: TNode | null;
  count: number;
  container: boolean;
  expanded: boolean;
  children: TNode[] | null;
  index: Map<string, number> | null;
  hit: boolean;
  hasHit: boolean;
  /** row position after the last rebuild, -1 when not visible */
  row: number;
  /** 0-based position among siblings, so the inspector need not search for it */
  idx: number;
  /** a shared view's closed branch: draws as a container, has no contents */
  sealed: boolean;
  /** a shared view's clipped string: how long it was before it was cut */
  trueLen: number;
}

type Path = Array<string | number>;

/**
 * A path under construction, linked back to its parent.
 *
 * The search walks every value in the document, so whatever it allocates per
 * node it allocates a few million times. Carrying a real array meant copying
 * `depth` entries per node; a link is two fields, and only the handful of nodes
 * that actually match ever pay for a flattened array.
 */
interface Link {
  seg: string | number;
  up: Link | null;
}

function pathOfLink(l: Link | null): Path {
  const out: Path = [];
  for (let c = l; c; c = c.up) out.push(c.seg);
  return out.reverse();
}

let DATA: unknown = null;
let root: TNode | null = null;
let rows: TNode[] = [];
let byId = new Map<number, TNode>();
let nextId = 1;
let gen = 0;
let stats: Stats | null = null;

let hits: Path[] = [];
let touched: TNode[] = [];
let filterOn = false;
let aborted = false;

/**
 * How often each key name occurs in the whole document, for the inspector's
 * "key occurs N times". Filled during the survey walk, which already visits
 * every property, so it costs one map write per property and nothing else.
 */
let keyUses = new Map<string, number>();
let keyUsesCapped = false;

/**
 * The row a shared view is pointing at.
 *
 * Kept as a node rather than a row number so that it survives the reader
 * collapsing and expanding things around it. It is not the selection: the
 * selection is theirs to move, and this is the sender saying "this one".
 */
let pointed: TNode | null = null;

const post = (m: FromWorker, transfer?: Transferable[]): void => {
  (self as DedicatedWorkerGlobalScope).postMessage(m, transfer ?? []);
};
const progress = (phase: Phase, pct: number, note: string): void =>
  post({ t: "progress", phase, pct: Math.max(0, Math.min(1, pct)), note });

// ---------------------------------------------------------------- node model

function kindOf(v: unknown): Kind {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  if (t === "object") return "object";
  if (t === "number" || t === "bigint") return "number";
  if (t === "boolean") return "bool";
  return "string";
}

/**
 * Is this the marker a share link uses for a branch that was left closed?
 *
 * Only asked while a shared view is loading. A file of your own containing a
 * key called `$sealed$` is then still just data, which matters: the alternative
 * is a document that renders differently depending on its own contents.
 */
let viewMode = false;
function sealedOf(v: unknown): SealedNode | null {
  if (!viewMode || v === null || typeof v !== "object") return null;
  const s = v as Partial<SealedNode>;
  return s.$sealed$ === true && (s.kind === "object" || s.kind === "array")
    ? (v as SealedNode)
    : null;
}

/** The same, for a string the sender was already seeing the clipped form of. */
function clippedOf(v: unknown): ClippedString | null {
  if (!viewMode || v === null || typeof v !== "object") return null;
  const c = v as Partial<ClippedString>;
  return c.$clip$ === true && typeof c.s === "string" && typeof c.len === "number"
    ? (v as ClippedString)
    : null;
}

function mkNode(
  key: string,
  isIdx: boolean,
  value: unknown,
  depth: number,
  parent: TNode | null,
  idx: number,
): TNode {
  const seal = sealedOf(value);
  const cut = clippedOf(value);
  if (cut) value = cut.s;
  const kind = seal ? seal.kind : kindOf(value);
  const container = kind === "object" || kind === "array";
  const count = seal
    ? seal.count
    : container
      ? kind === "array"
        ? (value as unknown[]).length
        : Object.keys(value as object).length
      : 0;
  const n: TNode = {
    id: nextId++,
    key,
    isIdx,
    value,
    kind,
    depth,
    parent,
    count,
    container,
    expanded: false,
    children: null,
    index: null,
    hit: false,
    hasHit: false,
    row: -1,
    idx,
    sealed: seal !== null,
    trueLen: cut ? cut.len : 0,
  };
  byId.set(n.id, n);
  return n;
}

/** Children are only materialised when a node is actually opened. */
function kids(n: TNode): TNode[] {
  if (n.sealed) return (n.children ??= []);
  if (n.children) return n.children;
  const out: TNode[] = [];
  if (n.kind === "array") {
    const arr = n.value as unknown[];
    for (let i = 0; i < arr.length; i++)
      out.push(mkNode(String(i), true, arr[i], n.depth + 1, n, i));
  } else if (n.kind === "object") {
    const obj = n.value as Record<string, unknown>;
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      out.push(mkNode(keys[i], false, obj[keys[i]], n.depth + 1, n, i));
    }
  }
  n.children = out;
  return out;
}

function childByKey(n: TNode, key: string | number): TNode | null {
  const ch = kids(n);
  if (n.kind === "array") return ch[Number(key)] ?? null;
  if (!n.index) {
    n.index = new Map();
    for (let i = 0; i < ch.length; i++) n.index.set(ch[i].key, i);
  }
  const i = n.index.get(String(key));
  return i === undefined ? null : ch[i];
}

function rebuild(): void {
  rows = [];
  if (!root) return;
  const stack: Array<[TNode, boolean]> = [[root, false]];
  while (stack.length) {
    const [n, underHit] = stack.pop()!;
    if (!filterOn || n === root || n.hit || n.hasHit || underHit) {
      n.row = rows.length;
      rows.push(n);
    } else {
      n.row = -1;
    }
    if (n.expanded && n.container) {
      const ch = kids(n);
      const u = underHit || n.hit;
      for (let i = ch.length - 1; i >= 0; i--) stack.push([ch[i], u]);
    }
  }
  gen++;
  post({ t: "struct", total: rows.length, gen });
}

// ------------------------------------------------------------------ row DTOs

/**
 * JSON.stringify, typed honestly.
 *
 * The standard library declares it as returning a string. It returns undefined
 * for undefined, a function and a symbol, which a document can hold once YAML
 * or XML has been through it. Every caller here wants a string.
 */
function toJson(v: unknown, indent?: number): string {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  return JSON.stringify(v, null, indent) ?? "null";
}

function clip(s: string): [string, boolean] {
  return s.length > VALUE_CLIP ? [s.slice(0, VALUE_CLIP), true] : [s, false];
}

function valueText(n: TNode): [string, boolean] {
  switch (n.kind) {
    case "string":
      return clip(JSON.stringify(n.value));
    case "number":
      return [String(n.value), false];
    case "bool":
      return [String(n.value), false];
    case "null":
      return ["null", false];
    default:
      return ["", false];
  }
}

/** A single value, small enough to sit inside a one-line preview. */
function peek(v: unknown): PreviewItem {
  const t = kindOf(v);
  if (t === "object") return { t, s: "{…}" };
  if (t === "array") return { t, s: "[…]" };
  if (t === "string") return { t, s: clipTo(JSON.stringify(v)) };
  return { t, s: String(v) };
}

const clipTo = (s: string): string =>
  s.length > PREVIEW_CHARS ? s.slice(0, PREVIEW_CHARS) + "…" : s;

/**
 * What a collapsed container holds, without opening it.
 *
 * Deliberately bounded: an array reads its first few elements by index, an
 * object its first few key names through a loop that stops at the limit.
 * Neither materialises a child node and neither walks the whole container, so
 * peeking into a 400 000-key object costs the same as peeking into a pair.
 */
function previewOf(n: TNode): PreviewItem[] {
  const out: PreviewItem[] = [];
  if (n.kind === "array") {
    const arr = n.value as unknown[];
    const cap = Math.min(arr.length, PREVIEW_ITEMS);
    for (let i = 0; i < cap; i++) out.push(peek(arr[i]));
  } else {
    const obj = n.value as Record<string, unknown>;
    for (const k in obj) {
      if (out.length === PREVIEW_ITEMS) break;
      out.push({ t: "key", s: clipTo(k) });
    }
  }
  return out;
}

function toDTO(n: TNode): RowDTO {
  const [v, cut] = valueText(n);
  const dto: RowDTO = {
    id: n.id,
    d: n.depth,
    k: n.key,
    ki: n.isIdx,
    t: n.kind,
    n: n.count,
    x: n.expanded,
    v,
    cut,
    hit: n.hit,
  };
  if (n === pointed) dto.pt = true;
  // The ledger reports characters for a string, children for a container.
  if (n.kind === "string") {
    const here = (n.value as string).length;
    dto.len = n.trueLen || here;
    // A view's clipped string is already short; the ellipsis has to come from
    // the recorded length, or it would look complete when it is not.
    if (n.trueLen > here) dto.cut = true;
  }
  if (n.sealed) {
    // The peek travelled with the link; there is nothing here to peek at.
    const seal = n.value as SealedNode;
    dto.pv = seal.pv;
    dto.pvMore = seal.pvMore;
    dto.sl = true;
  } else if (n.container && !n.expanded) {
    dto.pv = previewOf(n);
    dto.pvMore = n.count > dto.pv.length;
  }
  return dto;
}

// -------------------------------------------------------------------- paths

/** The same route as pathOf, in the form `reveal` walks. */
function pathArrayOf(n: TNode): Path {
  const out: Path = [];
  let c = n;
  while (c.parent) {
    out.push(c.isIdx ? Number(c.key) : c.key);
    c = c.parent;
  }
  return out.reverse();
}

function pathOf(n: TNode): string {
  const parts: string[] = [];
  let c = n;
  while (c.parent) {
    parts.push(
      c.isIdx
        ? `[${c.key}]`
        : /^[A-Za-z_$][\w$]*$/.test(c.key)
          ? `.${c.key}`
          : `[${JSON.stringify(c.key)}]`,
    );
    c = c.parent;
  }
  return "$" + parts.reverse().join("");
}

function reveal(path: Path): TNode | null {
  if (!root) return null;
  let n: TNode = root;
  for (const seg of path) {
    n.expanded = true;
    const c = childByKey(n, seg);
    if (!c) return n;
    n = c;
  }
  return n;
}

// ------------------------------------------------------------------ counting

function countKey(key: string): void {
  if (keyUsesCapped) return;
  const c = keyUses.get(key);
  if (c !== undefined) {
    keyUses.set(key, c + 1);
    return;
  }
  if (keyUses.size >= MAX_KEY_NAMES) {
    // Every key distinct, the map is on its way to being as big as the
    // document. Drop it and stop offering the figure.
    keyUsesCapped = true;
    keyUses = new Map();
    return;
  }
  keyUses.set(key, 1);
}

function survey(v: unknown): { nodes: number; depth: number } {
  let nodes = 0;
  let maxDepth = 0;
  const stack: Array<[unknown, number]> = [[v, 0]];
  while (stack.length) {
    const [x, d] = stack.pop()!;
    nodes++;
    if (d > maxDepth) maxDepth = d;
    // A shared view's markers are one node each, not small objects with fields
    // in them: counting their insides would report the marker, not the data.
    if (sealedOf(x) || clippedOf(x)) continue;
    const k = kindOf(x);
    if (k === "array") {
      const arr = x as unknown[];
      for (let i = 0; i < arr.length; i++) stack.push([arr[i], d + 1]);
    } else if (k === "object") {
      const obj = x as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        countKey(key);
        stack.push([obj[key], d + 1]);
      }
    }
  }
  return { nodes, depth: maxDepth };
}

// -------------------------------------------------------------------- format

function detect(text: string, name: string): Fmt {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "json" || ext === "ndjson" || ext === "jsonl") return "json";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "xml" || ext === "svg" || ext === "xhtml" || ext === "rss" || ext === "atom")
    return "xml";
  const head = text
    .slice(0, 4000)
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (head.startsWith("{") || head.startsWith("[")) return "json";
  if (head.startsWith("<")) return "xml";
  return "yaml";
}

// ---------------------------------------------------------------- read + load

/**
 * The document does not fit in one JavaScript string.
 *
 * Every engine caps string length, Chromium at 536,870,888 characters, others
 * elsewhere, so rather than hardcode a number that would be wrong in half the
 * browsers, we read until the engine itself says no and report what we got.
 */
class TooBigError extends Error {
  constructor(
    public readonly chars: number,
    public readonly bytes: number,
  ) {
    super(
      `Too large to hold as one string in this browser: ${chars.toLocaleString("en-US")} ` +
        `characters (${fmtBytes(bytes)}). Nothing here can work around that limit.`,
    );
    this.name = "TooBigError";
  }
}

/**
 * Encoding from the byte order mark.
 *
 * Windows tooling emits UTF-16 by default, PowerShell's `Out-File` among them
 *, and decoding that as UTF-8 gives mojibake and a syntax error at character
 * one, which tells the user nothing about what is actually wrong.
 */
function sniffEncoding(head: Uint8Array): string {
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  return "utf-8";
}

async function readFile(file: File): Promise<string> {
  const total = file.size;
  // Typed as always present, and not present on every browser that reaches
  // this page. Falling back to text() gives up progress reporting, not the file.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!file.stream) return file.text();
  const reader = file.stream().getReader();
  // chosen from the first bytes that arrive; TextDecoder drops the BOM itself
  let decoder: TextDecoder | null = null;
  const parts: string[] = [];
  let chars = 0;
  let loaded = 0;
  let lastPct = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (aborted) {
      await reader.cancel().catch(() => {});
      throw new Error("Cancelled");
    }
    if (done) break;
    decoder ??= new TextDecoder(sniffEncoding(value));
    loaded += value.byteLength;
    const chunk = decoder.decode(value, { stream: true });
    chars += chunk.length;
    parts.push(chunk);
    const pct = total ? loaded / total : 0;
    if (pct - lastPct > 0.01) {
      lastPct = pct;
      progress("read", pct, `${fmtBytes(loaded)} / ${fmtBytes(total)}`);
    }
  }
  const tail = decoder ? decoder.decode() : "";
  chars += tail.length;
  parts.push(tail);
  progress("read", 1, fmtBytes(total));
  try {
    return parts.join("");
  } catch (err) {
    // join is where the engine's string ceiling actually bites
    if (err instanceof RangeError) throw new TooBigError(chars, total);
    throw err;
  }
}

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}

function reset(): void {
  DATA = null;
  root = null;
  rows = [];
  byId = new Map();
  nextId = 1;
  hits = [];
  touched = [];
  filterOn = false;
  aborted = false;
  keyUses = new Map();
  keyUsesCapped = false;
  viewMode = false;
  pointed = null;
}

/**
 * `bytes` is passed in rather than measured here: `new Blob([text]).size` on a
 * half-gigabyte document allocates a second copy of it just to count.
 */
// Awaited by the message handler alongside readFile, which genuinely is async.
// eslint-disable-next-line @typescript-eslint/require-await
async function load(text: string, name: string, readMs: number, bytes: number): Promise<void> {
  reset();
  const fmt: Fmt = detect(text, name);
  // Strip the BOM here rather than inside the JSON parser, so that a reported
  // error offset lines up with the text we quote back at the user.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const t0 = performance.now();
  let value: unknown;
  try {
    if (fmt === "json") {
      if (looksLikeNdjson(text)) {
        progress("parse", 0, "NDJSON, line by line");
        value = parseNdjson(text, (p) => progress("parse", p, "NDJSON lines"));
      } else {
        progress("parse", 0, "JSON");
        value = parseJson(text, (p) => progress("parse", p, `${Math.round(p * 100)}%`)).value;
      }
    } else if (fmt === "yaml") {
      // js-yaml is atomic; there is no honest progress to report here.
      progress("parse", 0, "YAML, this one cannot be chunked");
      // loadAll, not load: `load` refuses a stream holding more than one
      // document, which is what almost every Kubernetes manifest is. A single
      // document still reads as itself rather than as a one-element array.
      const docs = yaml.loadAll(text, null, { json: true });
      value = docs.length === 1 ? docs[0] : docs;
      progress("parse", 1, "YAML done");
    } else {
      progress("parse", 0, "XML");
      value = parseXml(text, (p) => progress("parse", p, "XML elements"));
    }
  } catch (err) {
    // Caught here, where the source is still in scope, so the failure can be
    // reported with the line it happened on instead of just a sentence.
    post({
      t: "error",
      message: humanError(err),
      detail: err instanceof Error ? err.stack : undefined,
      at: locate(err, text) ?? undefined,
    });
    return;
  }
  const parseMs = performance.now() - t0;

  const t1 = performance.now();
  progress("index", 0.2, "counting nodes");
  const { nodes, depth } = survey(value);
  if (nodes > MAX_ROWS) {
    // Not fatal, we simply never materialise everything at once.
    progress("index", 0.8, `${nodes.toLocaleString("en-US")} nodes`);
  }
  const indexMs = performance.now() - t1;

  DATA = value;
  root = mkNode(fmt === "xml" ? "document" : "root", false, value, 0, null, 0);
  root.expanded = true;

  stats = {
    name,
    fmt,
    bytes,
    nodes,
    readMs: Math.round(readMs),
    parseMs: Math.round(parseMs),
    indexMs: Math.round(indexMs),
    depth,
  };

  // A useful first view: open two levels when the root is small enough.
  if (root.container && root.count <= 500) expandToDepth(2);
  rebuild();
  post({ t: "ready", stats, total: rows.length, gen });
}

// -------------------------------------------------------------- sharing a view

/** The open subtree is past what a link should carry. Nothing is packed. */
class ViewTooBig extends Error {}

/**
 * Everything currently open, as a value.
 *
 * The rule is that a share carries what you could see and not a character
 * more: a closed container becomes a marker holding its kind, its child count
 * and the same peek the tree was already drawing, and a long string is cut to
 * the same VALUE_CLIP the row was showing. What is inside a closed branch, and
 * the tail of a clipped string, were never on the sender's screen and do not
 * go in the link.
 *
 * The filter is deliberately ignored. Matches-only hides rows the sender has
 * opened, and the search travels with the payload, so the recipient's copy of
 * the same query hides the same rows again. Packing the filtered set instead
 * would leave arrays with holes in them and indices that no longer mean
 * anything.
 */
function packNode(n: TNode, count: { n: number }): unknown {
  if (++count.n > MAX_SHARE_ROWS) throw new ViewTooBig();
  if (n.sealed) return n.value; // already a marker, from a view being reshared
  if (!n.container) {
    if (n.kind === "string") {
      const s = n.value as string;
      // Already clipped once, by whoever shared the view this came from: keep
      // the recorded length rather than letting it decay to what is left.
      if (n.trueLen > s.length) {
        const again: ClippedString = { $clip$: true, s, len: n.trueLen };
        return again;
      }
      if (s.length <= VALUE_CLIP) return s;
      // Past the clip the sender was looking at an ellipsis, so that is what
      // travels: the visible characters, and how many there really are.
      const marker: ClippedString = { $clip$: true, s: s.slice(0, VALUE_CLIP), len: s.length };
      return marker;
    }
    // undefined is a hole to JSON.stringify, and a hole loses the row
    return n.value === undefined ? null : n.value;
  }
  // An empty container holds nothing back by being closed, so it travels as
  // itself. Sealing it would put a "not shared" tag on a pair of brackets.
  if (!n.expanded && n.count > 0) {
    const pv = previewOf(n);
    const seal: SealedNode = {
      $sealed$: true,
      kind: n.kind as "object" | "array",
      count: n.count,
      pv,
      pvMore: n.count > pv.length,
    };
    return seal;
  }
  const ch = kids(n);
  if (n.kind === "array") return ch.map((c) => packNode(c, count));
  const out: Record<string, unknown> = {};
  for (const c of ch) out[c.key] = packNode(c, count);
  return out;
}

/** How many rows the open subtree has, without building anything. */
function openCount(): number {
  if (!root) return 0;
  let total = 0;
  const stack: TNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    total++;
    if (n.container && n.expanded && !n.sealed) for (const c of kids(n)) stack.push(c);
  }
  return total;
}

function packView(sel: number | null): void {
  if (!root) {
    post({ t: "share", payload: null, rows: 0, over: false });
    return;
  }
  const count = { n: 0 };
  const at = sel === null ? undefined : byId.get(sel);
  try {
    const data = packNode(root, count);
    post({
      t: "share",
      payload: {
        v: 1,
        name: stats?.name ?? "document",
        data,
        rows: count.n,
        // the root itself is not worth pointing at, and an empty path would
        // read as "no pointer" anyway
        at: at?.parent ? pathArrayOf(at) : undefined,
      },
      rows: count.n,
      over: false,
    });
  } catch (err) {
    if (!(err instanceof ViewTooBig)) throw err;
    post({ t: "share", payload: null, rows: openCount(), over: true });
  }
}

/**
 * A shared view arrives as a document like any other.
 *
 * That is the whole trick: there is no second renderer and no second search.
 * The only thing the rest of the worker has to know about a view is that a
 * sealed node has no children, which `kids` answers with an empty list.
 */
function loadView(payload: SharePayload): void {
  reset();
  viewMode = true;
  DATA = payload.data;
  const { nodes, depth } = survey(payload.data);
  root = mkNode("root", false, payload.data, 0, null, 0);
  // Everything in the payload was open when it was packed, and nothing else is
  // in there, so opening all of it reproduces the sender's screen exactly.
  let sealed = 0;
  const stack: TNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.sealed) sealed++;
    if (!n.container || n.sealed || n.count === 0) continue;
    n.expanded = true;
    for (const c of kids(n)) stack.push(c);
  }
  stats = {
    name: payload.name,
    fmt: "json",
    bytes: 0,
    nodes,
    readMs: 0,
    parseMs: 0,
    indexMs: 0,
    depth,
    shared: true,
    sealed,
  };
  // Resolve the pointer before the rebuild, so its row number is the one the
  // reader will actually see.
  if (payload.at?.length) {
    let n: TNode | null = root;
    for (const seg of payload.at) {
      if (!n || !n.container || n.sealed) {
        n = null;
        break;
      }
      n = childByKey(n, seg);
    }
    pointed = n;
  }
  rebuild();
  post({ t: "ready", stats, total: rows.length, gen, at: pointed?.row });
}

// ------------------------------------------------------------- expand actions

/** Opens every container shallower than `d` and closes the rest. Caller rebuilds. */
function expandToDepth(d: number): void {
  if (!root) return;
  let materialised = 0;
  const stack: TNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (!n.container || n.count === 0) continue;
    if (n.depth < d) {
      n.expanded = true;
      const ch = kids(n);
      materialised += ch.length;
      if (materialised > MAX_ROWS) break;
      for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
    } else {
      n.expanded = false;
    }
  }
}

function expandDeep(n: TNode): void {
  let materialised = 0;
  const stack: TNode[] = [n];
  while (stack.length) {
    const c = stack.pop()!;
    if (!c.container || c.count === 0) continue;
    c.expanded = true;
    const ch = kids(c);
    materialised += ch.length;
    if (materialised > MAX_ROWS) break;
    for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
  }
  rebuild();
}

function collapseAll(): void {
  if (!root) return;
  const stack: TNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    n.expanded = false;
    if (n.children) for (const c of n.children) if (c.container) stack.push(c);
  }
  root.expanded = true;
  rebuild();
}

// -------------------------------------------------------------------- search

function clearHits(): void {
  for (const n of touched) {
    n.hit = false;
    n.hasHit = false;
  }
  touched = [];
}

/**
 * Compiles a query into one predicate.
 *
 * Returns null when the pattern will not compile, so the caller can say "bad
 * expression" instead of quietly reporting no matches, which is what a typo
 * halfway through typing a regex would otherwise look like.
 *
 * The term is never trimmed: `^ +` is a legitimate pattern, and in plain mode
 * a trailing space is a character like any other.
 */
function makeMatcher(q: SearchQuery): ((s: string) => boolean) | null {
  if (q.regex) {
    let re: RegExp;
    try {
      // deliberately not /g, this only ever answers yes or no, and a global
      // regex would carry lastIndex from one string into the next
      re = new RegExp(q.term, q.caseSens ? "" : "i");
    } catch {
      return null;
    }
    return (s) => re.test(s);
  }
  if (q.caseSens) return (s) => s.includes(q.term);
  const needle = q.term.toLowerCase();
  return (s) => s.toLowerCase().includes(needle);
}

/** A path with its array indices collapsed, so siblings fall into one family. */
function shapeOf(p: Path): string {
  let s = "$";
  for (const seg of p) {
    s +=
      typeof seg === "number"
        ? "[*]"
        : /^[A-Za-z_$][\w$]*$/.test(seg)
          ? `.${seg}`
          : `[${JSON.stringify(seg)}]`;
  }
  return s;
}

/**
 * Matches folded into the handful of shapes they actually occupy.
 *
 * Ordered by size, because "this field, 64 times, in one list" is the answer
 * most of the time. Whatever will not fit is summed into a final row so the
 * counts still add up to the total.
 */
function groupHits(found: Path[]): HitGroup[] {
  const by = new Map<string, { count: number; first: number }>();
  for (let i = 0; i < found.length; i++) {
    const key = shapeOf(found[i]);
    const g = by.get(key);
    if (g) g.count++;
    else by.set(key, { count: 1, first: i });
  }
  const all: HitGroup[] = [];
  for (const [pattern, g] of by) all.push({ pattern, count: g.count, first: g.first });
  all.sort((a, b) => b.count - a.count || a.first - b.first);
  if (all.length <= MAX_GROUPS) return all;
  const head = all.slice(0, MAX_GROUPS);
  let count = 0;
  let first = Infinity;
  for (let i = MAX_GROUPS; i < all.length; i++) {
    count += all[i].count;
    if (all[i].first < first) first = all[i].first;
  }
  head.push({ pattern: `${all.length - MAX_GROUPS} more shapes`, count, first });
  return head;
}

function search(q: SearchQuery): void {
  clearHits();
  hits = [];
  filterOn = q.filter;
  if (!q.term) {
    post({ t: "search", count: 0, capped: false, bad: false, groups: [] });
    rebuild();
    return;
  }
  const match = makeMatcher(q);
  if (!match) {
    post({ t: "search", count: 0, capped: false, bad: true, groups: [] });
    rebuild();
    return;
  }

  const found: Path[] = [];
  const stack: Array<[unknown, Link | null]> = [[DATA, null]];
  let visited = 0;
  let capped = false;
  while (stack.length) {
    if (found.length >= MAX_HITS) {
      capped = true;
      break;
    }
    const [v, up] = stack.pop()!;
    if (++visited % 250_000 === 0)
      progress("search", Math.min(0.95, visited / 4_000_000), `${found.length} matches`);
    // A key match belongs to the row this node occupies, so it is recorded on
    // the way in. Recording it while iterating the parent put every object's
    // key hits into the list backwards, the child loop runs in reverse so the
    // stack pops children in document order, and the up/down arrows then
    // jumped around inside each object.
    const keyHit = q.keys && up !== null && typeof up.seg === "string" && match(up.seg);
    if (keyHit) found.push(pathOfLink(up));
    const k = kindOf(v);
    if (k === "array") {
      const arr = v as unknown[];
      for (let i = arr.length - 1; i >= 0; i--) stack.push([arr[i], { seg: i, up }]);
    } else if (k === "object") {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj);
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        stack.push([obj[key], { seg: key, up }]);
      }
      // Named positively so the type narrows: the containers were pushed back
      // onto the stack above and are searched as their own rows, so whatever
      // is left here is a scalar and String() is the right way to read it.
    } else if (
      !keyHit &&
      q.values &&
      (typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean" ||
        typeof v === "bigint") &&
      match(String(v))
    ) {
      // one hit per row: a row whose key and value both match is still one
      // place to go, and counting it twice makes the next-match key look stuck
      found.push(pathOfLink(up));
    }
  }

  hits = found;
  post({ t: "search", count: found.length, capped, bad: false, groups: groupHits(found) });

  if (filterOn) {
    const cap = Math.min(found.length, MAX_FILTER);
    for (let i = 0; i < cap; i++) {
      const n = reveal(found[i]);
      if (!n) continue;
      if (!n.hit) {
        n.hit = true;
        touched.push(n);
      }
      let a = n.parent;
      while (a && !a.hasHit) {
        a.hasHit = true;
        touched.push(a);
        a = a.parent;
      }
    }
  } else {
    // Every match that is already on screen gets highlighted, not just the
    // first MAX_FILTER of them, scrolling to match 6 000 and finding it
    // unmarked reads as a bug. Unmaterialised paths bail out immediately, so
    // this stays cheap even at MAX_HITS.
    for (let i = 0; i < found.length; i++) {
      const n = nodeAtPathIfMaterialised(found[i]);
      if (n && !n.hit) {
        n.hit = true;
        touched.push(n);
      }
    }
  }
  rebuild();
}

/** Marks already-visible matches without forcing the whole tree open. */
function nodeAtPathIfMaterialised(path: Path): TNode | null {
  if (!root) return null;
  let n: TNode = root;
  for (const seg of path) {
    if (!n.children) return null;
    const c = childByKey(n, seg);
    if (!c) return null;
    n = c;
  }
  return n;
}

function goHit(i: number): void {
  if (!hits.length) return;
  const idx = ((i % hits.length) + hits.length) % hits.length;
  const n = reveal(hits[idx]);
  if (!n) return;
  if (!n.hit) {
    n.hit = true;
    touched.push(n);
  }
  rebuild();
  post({ t: "reveal", index: n.row, id: n.id, hitIndex: idx, count: hits.length });
}

// ------------------------------------------------------------------ messages

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  try {
    switch (msg.t) {
      case "load": {
        aborted = false;
        const t0 = performance.now();
        progress("read", 0, fmtBytes(msg.file.size));
        const text = await readFile(msg.file);
        await load(text, msg.file.name, performance.now() - t0, msg.file.size);
        break;
      }
      case "loadText":
        aborted = false;
        // pasted text is small enough that measuring it costs nothing
        await load(msg.text, msg.name, 0, new Blob([msg.text]).size);
        break;
      case "rows": {
        const start = Math.max(0, msg.start);
        const end = Math.min(rows.length, msg.end);
        const out = new Array<RowDTO>(Math.max(0, end - start));
        for (let i = start; i < end; i++) out[i - start] = toDTO(rows[i]);
        post({ t: "rows", req: msg.req, start, gen, rows: out });
        break;
      }
      case "ancestors": {
        // the chain of parents above a row, outermost first
        const out: RowDTO[] = [];
        const at: number[] = [];
        // Bounds checked rather than trusted: the index comes from the UI
        // thread, which may be a rebuild behind.
        const n = msg.index >= 0 && msg.index < rows.length ? rows[msg.index] : null;
        if (n) {
          for (let a = n.parent; a; a = a.parent) {
            out.push(toDTO(a));
            at.push(a.row);
          }
          out.reverse();
          at.reverse();
        }
        post({ t: "ancestors", index: msg.index, gen, rows: out, at });
        break;
      }
      case "toggle": {
        const n = byId.get(msg.id);
        // A sealed branch looks like a closed container and is not one: its
        // contents never came through the link, so there is nothing to open.
        if (!n || !n.container || n.count === 0 || n.sealed) break;
        // Alt+click always means "the whole subtree", open or not.
        if (msg.deep) expandDeep(n);
        else {
          n.expanded = !n.expanded;
          rebuild();
        }
        break;
      }
      case "collapseAll":
        collapseAll();
        break;
      case "expandAll":
        if (root) expandDeep(root);
        break;
      case "search":
        search(msg.q);
        break;
      case "goto":
        goHit(msg.i);
        break;
      case "inspect": {
        const n = byId.get(msg.id);
        if (!n) break;
        let preview: string;
        let size = 0;
        if (n.container) {
          const text = toJson(n.value, 2);
          size = text.length;
          preview = text.length > 20000 ? text.slice(0, 20000) + "\n…" : text;
        } else {
          preview = n.kind === "string" ? String(n.value) : String(n.value);
          size = preview.length;
        }
        const up = n.parent;
        post({
          t: "inspect",
          id: n.id,
          path: pathOf(n),
          preview,
          kind: n.kind,
          size,
          parent: up ? pathOf(up) : "",
          // idx was recorded when the node was built, so this is a lookup
          // rather than a scan through a parent that may have 400 000 children.
          pos: up ? n.idx + 1 : 0,
          siblings: up ? up.count : 0,
          depth: n.depth,
          keyUses: up && !n.isIdx && !keyUsesCapped ? (keyUses.get(n.key) ?? 0) : -1,
        });
        break;
      }
      case "share":
        packView(msg.sel);
        break;
      case "loadView":
        loadView(msg.payload);
        break;
      case "export": {
        const n = msg.id === null ? null : byId.get(msg.id);
        if (n?.sealed) {
          post({
            t: "error",
            message: "That branch was not shared, so there is nothing here to save.",
          });
          break;
        }
        const target = msg.id === null ? DATA : n?.value;
        const text = toJson(target, 2);
        const blob = new Blob([text], { type: "application/json" });
        // `||` and not `??`: a document called ".json" leaves an empty stem,
        // and an empty name is as much a reason to fall back as a missing one.
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        const stem = stats?.name.replace(/\.[^.]+$/, "") || "tree";
        post({ t: "export", blob, name: stem + ".json" });
        break;
      }
      /**
       * What the panel shows is an excerpt, clipped so that selecting a
       * 400 MB node does not send 400 MB to the UI thread to be looked at.
       * Copying it copied the excerpt, ellipsis and all. This sends the whole
       * thing, which is what Save subtree writes and what anyone pressing
       * Copy value is asking for.
       */
      case "copyNode": {
        const n = byId.get(msg.id);
        if (!n) {
          post({ t: "copyNode", text: "", ok: false });
          break;
        }
        if (n.sealed) {
          post({ t: "copyNode", text: "", ok: false });
          post({
            t: "error",
            message: "That branch was not shared, so there is nothing here to copy.",
          });
          break;
        }
        // A container copies as the JSON it is. A scalar copies as itself:
        // nobody selecting a string wants it back with quotes around it.
        const text = n.container
          ? toJson(n.value, 2)
          : n.kind === "null" && n.value === null
            ? "null"
            : String(n.value);
        post({ t: "copyNode", text, ok: true });
        break;
      }
      case "cancel":
        aborted = true;
        break;
    }
  } catch (err) {
    post({
      t: "error",
      message: humanError(err),
      detail: err instanceof Error ? err.stack : undefined,
    });
  }
};

/** js-yaml attaches a mark; that is also how we recognise its exceptions. */
interface Marked {
  mark?: { position?: number };
}

/** V8 repeats the source text and the position inside its message. Both are
 *  shown separately now, so say them once. */
function tidyJson(msg: string): string {
  return msg
    .replace(/,\s*(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)?\s*is not valid JSON$/, "")
    .replace(/\s*in JSON at position \d+(\s*\(line \d+ column \d+\))?/, "")
    .trim();
}

function humanError(err: unknown): string {
  if (err instanceof TooBigError) return err.message;
  if (err instanceof XmlError) return err.message;
  if ((err as Marked | null)?.mark && err instanceof Error) {
    // js-yaml puts its own snippet in the message; we draw our own
    return `Syntax error: ${err.message.split("\n")[0].trim()}`;
  }
  if (err instanceof SyntaxError) return `Syntax error: ${tidyJson(err.message)}`;
  if (err instanceof RangeError) return "File too large for this browser, it ran out of memory.";
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Character offset the failure points at, or null if nothing said. */
function offsetOf(err: unknown, text: string): number | null {
  const len = text.length;
  if (err instanceof XmlError) return Math.min(err.at, len);
  if (err instanceof JsonError) return Math.min(err.at, len);
  const mark = (err as Marked | null)?.mark;
  if (mark && typeof mark.position === "number") return Math.min(mark.position, len);
  if (err instanceof SyntaxError) {
    // Ask the document, not the message: Chrome puts a position in it, Firefox
    // a line and column, Safari nothing at all.
    const at = findJsonFault(text);
    if (at !== null) return Math.min(at, len);
    if (/unexpected end of/i.test(err.message)) return len;
  }
  return null;
}

/** Turns an offset into a line, a column, and the source around it. */
function locate(err: unknown, text: string): ErrorAt | null {
  const off = offsetOf(err, text);
  if (off === null) return null;

  // native indexOf rather than a per-character loop, a 400 MB single-line
  // document must not cost a second just to be told it has one line
  let line = 1;
  let lineStart = 0;
  for (;;) {
    const nl = text.indexOf("\n", lineStart);
    if (nl < 0 || nl >= off) break;
    line++;
    lineStart = nl + 1;
  }
  const column = off - lineStart + 1;
  const endOf = (s: number): number => {
    const nl = text.indexOf("\n", s);
    return nl < 0 ? text.length : nl;
  };

  const starts = [lineStart];
  for (let i = 0, s = lineStart; i < ERR_CONTEXT && s > 0; i++) {
    s = text.lastIndexOf("\n", s - 2) + 1;
    starts.unshift(s);
  }

  const lines: Array<{ n: number; text: string }> = [];
  let n = line - (starts.length - 1);
  for (const s of starts) lines.push({ n: n++, text: text.slice(s, endOf(s)) });
  for (let i = 0, e = endOf(lineStart); i < ERR_CONTEXT && e < text.length; i++) {
    const s = e + 1;
    e = endOf(s);
    lines.push({ n: line + i + 1, text: text.slice(s, e) });
  }

  // A minified document is one line of millions of characters; quote a window
  // around the failure rather than the whole thing.
  let markCol = column - 1;
  for (const row of lines) {
    row.text = row.text.replace(/\r$/, "");
    if (row.text.length <= ERR_LINE_CLIP) continue;
    if (row.n !== line) {
      row.text = row.text.slice(0, ERR_LINE_CLIP) + "…";
      continue;
    }
    const from = Math.max(0, markCol - (ERR_LINE_CLIP >> 1));
    const to = Math.min(row.text.length, from + ERR_LINE_CLIP);
    const head = from > 0 ? "…" : "";
    row.text = head + row.text.slice(from, to) + (to < row.text.length ? "…" : "");
    markCol = markCol - from + head.length;
  }
  return { line, column, lines, markCol: Math.max(0, markCol) };
}
