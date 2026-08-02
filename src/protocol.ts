/** Message contract between the UI thread and the tree worker. */

/** The format is always detected from the file; there is no manual override. */
export type Fmt = "json" | "yaml" | "xml";
export type Kind = "object" | "array" | "string" | "number" | "bool" | "null";
export type Phase = "read" | "parse" | "index" | "search";

/**
 * One entry in a collapsed container's inline preview.
 *
 * Kinds travel with the text so the UI can colour each item the way it colours
 * the same value when expanded. A preview that is one flat grey string reads
 * as a label rather than as data.
 */
export interface PreviewItem {
  /** value kind, or "key" for an object's key name */
  t: Kind | "key";
  s: string;
}

/** One visible line. Kept tiny: this is what crosses the thread boundary. */
export interface RowDTO {
  /** stable node id, used to address the node in later commands */
  id: number;
  /** nesting depth, 0 = root */
  d: number;
  /** key, or array index rendered as text */
  k: string;
  /** true when k is an array index */
  ki: boolean;
  t: Kind;
  /** child count for containers */
  n: number;
  /** expanded */
  x: boolean;
  /** preformatted value text for primitives ("" for containers) */
  v: string;
  /** value was truncated for display */
  cut: boolean;
  /** matches the active search */
  hit: boolean;
  /** characters in the value; strings only, for the type ledger */
  len?: number;
  /** peek at the contents of a collapsed container */
  pv?: PreviewItem[];
  /** the preview stopped short of the end */
  pvMore?: boolean;
  /** a shared view's closed branch: it has no contents here, and cannot open */
  sl?: boolean;
  /** the row the sender of a shared view was pointing at */
  pt?: boolean;
}

/**
 * A container that was closed when a view was shared.
 *
 * It keeps everything the tree already draws for a closed container, the kind,
 * the child count and the peek, and nothing else: the contents were never put
 * in the link. The marker is only ever read while loading a shared view, so a
 * real document that happens to hold a key like this is not affected.
 */
export interface SealedNode {
  $sealed$: true;
  kind: "object" | "array";
  count: number;
  pv: PreviewItem[];
  pvMore: boolean;
}

/**
 * A string that was already clipped on screen when the view was shared.
 *
 * The tree shows the first VALUE_CLIP characters of a long value and marks it
 * with an ellipsis, and the ledger beside it reports the real length. A share
 * carries the same: the characters that were visible, and the number, so a
 * 20 000 character sequence does not arrive claiming to be 400 characters long.
 */
export interface ClippedString {
  $clip$: true;
  s: string;
  len: number;
}

/**
 * A view, small enough to live in a URL fragment.
 *
 * `data` is the opened subtree with real values in it, so nothing downstream
 * has to know it came from a link: the worker builds the same node model from
 * it that it builds from a file. Strings are clipped to what the tree was
 * showing, because the promise is that a share carries what you could see and
 * not a character more.
 */
export interface SharePayload {
  /** format version; anything else is refused rather than guessed at */
  v: 1;
  /** what the document was called, for the banner */
  name: string;
  data: unknown;
  /** rows in the shared subtree, so the dialog and the banner agree */
  rows: number;
  /** the search that was running, so the same rows come up marked */
  q?: SearchQuery;
  /**
   * The row the sender had selected, as a path.
   *
   * A path rather than a row number: the reader can collapse and expand
   * things, and a number would end up pointing at whatever moved into its
   * place. This is the whole point of sharing a view for someone else to
   * read, so it should survive them looking around.
   */
  at?: Array<string | number>;
}

/**
 * What to look for, and where.
 *
 * `keys` and `values` are independent flags rather than a three-way mode: the
 * UI never lets both go false, so "keys only", "values only" and "both" all
 * fall out of two toggles.
 */
export interface SearchQuery {
  term: string;
  /** match against object key names */
  keys: boolean;
  /** match against scalar values */
  values: boolean;
  /** read the term as a regular expression instead of literal text */
  regex: boolean;
  caseSens: boolean;
  /** show only matches and the ancestors that lead to them */
  filter: boolean;
}

/**
 * One family of matches: the same path shape with different indices.
 *
 * "18,402 matches" says nothing about where to look. "$.records[*].gene, 64"
 * says the search found one field repeated across a list, which is a different
 * problem from 64 hits scattered over the document.
 */
export interface HitGroup {
  /** the shared shape, array indices collapsed to [*] */
  pattern: string;
  count: number;
  /** position in the hit list, so a click can jump straight to it */
  first: number;
}

/**
 * Where a parse gave up, and enough of the source to see why.
 *
 * "Invalid JSON" is useless on a 400 MB file. All three parsers can say where:
 * the XML scanner carries its own offset, js-yaml attaches a mark, and V8 puts
 * a character position in most of its JSON messages.
 */
export interface ErrorAt {
  /** 1-based */
  line: number;
  /** 1-based */
  column: number;
  /** source lines around the failure, already clipped for display */
  lines: Array<{ n: number; text: string }>;
  /** 0-based index into the failing line's clipped text where to point */
  markCol: number;
}

export interface Stats {
  name: string;
  fmt: Fmt;
  bytes: number;
  nodes: number;
  readMs: number;
  parseMs: number;
  indexMs: number;
  depth: number;
  /** the document arrived through a share link rather than from a file */
  shared?: boolean;
  /** branches that were closed when it was shared, and so cannot be opened */
  sealed?: number;
}

export type ToWorker =
  | { t: "load"; file: File }
  | { t: "loadText"; text: string; name: string }
  | { t: "rows"; req: number; start: number; end: number }
  /** the chain of parents above a row, for the sticky stack */
  | { t: "ancestors"; index: number }
  | { t: "toggle"; id: number; deep: boolean }
  | { t: "collapseAll" }
  | { t: "expandAll" }
  | { t: "search"; q: SearchQuery }
  | { t: "goto"; i: number }
  | { t: "inspect"; id: number }
  | { t: "export"; id: number | null }
  /** the whole subtree as text, for the clipboard rather than for a file */
  | { t: "copyNode"; id: number }
  /** pack up everything currently open, for a share link */
  | { t: "share"; sel: number | null }
  | { t: "loadView"; payload: SharePayload }
  | { t: "cancel" };

export type FromWorker =
  | { t: "progress"; phase: Phase; pct: number; note: string }
  /** `at` is the row a shared view was pointing at, if it was pointing */
  | { t: "ready"; stats: Stats; total: number; gen: number; at?: number }
  | { t: "rows"; req: number; start: number; gen: number; rows: RowDTO[] }
  | { t: "struct"; total: number; gen: number }
  /** `bad` means the regular expression would not compile */
  | { t: "search"; count: number; capped: boolean; bad: boolean; groups: HitGroup[] }
  /** outermost first; empty at the root. `at` holds each one's row index. */
  | { t: "ancestors"; index: number; gen: number; rows: RowDTO[]; at: number[] }
  | { t: "reveal"; index: number; id: number; hitIndex: number; count: number }
  | {
      t: "inspect";
      id: number;
      path: string;
      preview: string;
      kind: Kind;
      size: number;
      /** path of the containing node, "" at the root */
      parent: string;
      /** 1-based position among siblings; 0 at the root */
      pos: number;
      /** how many siblings there are; 0 at the root */
      siblings: number;
      depth: number;
      /** times this key name occurs in the document; -1 when not counted */
      keyUses: number;
    }
  | { t: "export"; blob: Blob; name: string }
  | { t: "copyNode"; text: string; ok: boolean }
  /** `over` means the open subtree is past MAX_SHARE_ROWS and nothing is packed */
  | { t: "share"; payload: SharePayload | null; rows: number; over: boolean }
  | { t: "error"; message: string; detail?: string; at?: ErrorAt };

/**
 * How much of a view a link may carry.
 *
 * Measured, compressed and base64 encoded, on repetitive data: 50 rows is
 * about 350 characters of URL, 600 rows about 1 800, and 2 400 rows about
 * 7 200. Real data compresses less well. Three thousand rows is where a link
 * stops being something you can paste into a chat window without it looking
 * like an incident, and it is far more than anyone can read on one screen.
 */
export const MAX_SHARE_ROWS = 3_000;
/** And a second belt: whatever the row count, the URL itself has to be sane. */
export const MAX_SHARE_URL = 12_000;

export const MAX_HITS = 50_000;
export const MAX_FILTER = 5_000;
export const MAX_ROWS = 2_000_000;
/** Longest value string we ever ship to the UI. */
export const VALUE_CLIP = 400;
/** Entries shown inside a collapsed container, and the clip for each one. */
export const PREVIEW_ITEMS = 3;
export const PREVIEW_CHARS = 24;
/**
 * Ceiling on distinct key names tracked for "key occurs N times".
 *
 * A document where every key is unique, UUIDs as keys, say, would otherwise
 * grow a map as large as the document itself. Past this the counter is dropped
 * and the inspector simply stops offering the figure.
 */
export const MAX_KEY_NAMES = 200_000;
/** Source lines shown either side of a parse failure, and the clip per line. */
export const ERR_CONTEXT = 2;
export const ERR_LINE_CLIP = 140;
/** Path shapes listed under the search box; the rest are summed into a rest row. */
export const MAX_GROUPS = 10;
/**
 * Rows the sticky ancestor stack may occupy before it elides its middle.
 *
 * At depth 12 an honest stack would be twelve rows of chrome above a tree that
 * is trying to show you data.
 */
export const ANC_MAX = 4;
