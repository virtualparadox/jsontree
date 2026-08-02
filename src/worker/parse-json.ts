/**
 * Chunked JSON parsing.
 *
 * `JSON.parse` is atomic: you get no progress out of it. But almost every huge
 * JSON file is one top-level array or one top-level object with many members.
 * So we scan the raw text with a small state machine to find the commas that
 * sit at nesting depth 0, then hand contiguous *slices* of the original string
 * to the native parser, wrapped back in `[ ]` or `{ }`.
 *
 * Result: native parse speed, byte-accurate progress, no re-joining of strings.
 * Anything we cannot split (odd roots, scalars, malformed edges) falls back to
 * a plain `JSON.parse` of the whole text.
 */

const CHUNK = 4 << 20; // 4 MB of source text per native parse call
const DIRECT_LIMIT = 8 << 20; // below this, one parse call is simply faster

export interface JsonParseOptions {
  /** Source bytes handed to each native parse call. */
  chunkBytes?: number;
  /** Inputs smaller than this skip chunking entirely. */
  directLimit?: number;
}

const QUOTE = 34,
  BSLASH = 92,
  COMMA = 44,
  LBRACE = 123,
  RBRACE = 125,
  LBRACK = 91,
  RBRACK = 93;

export interface JsonParseResult {
  value: unknown;
  chunked: boolean;
}

/**
 * A JSON failure that knows where it happened, in offsets into the whole
 * document. Native `JSON.parse` reports positions relative to whatever string
 * it was handed, which for NDJSON is a single line, useless for pointing at
 * line 253 of the file.
 */
export class JsonError extends SyntaxError {
  constructor(
    message: string,
    public readonly at: number,
  ) {
    super(message);
    this.name = "JsonError";
  }
}

/** Index of the first character that is not JSON whitespace or a BOM. */
function firstToken(s: string): number {
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c === 0xfeff || c === 32 || c === 9 || c === 10 || c === 13) i++;
    else break;
  }
  return i;
}

export function parseJson(
  text: string,
  onProgress: (pct: number) => void,
  opts: JsonParseOptions = {},
): JsonParseResult {
  const chunkBytes = opts.chunkBytes ?? CHUNK;
  const directLimit = opts.directLimit ?? DIRECT_LIMIT;
  // JSON.parse rejects a leading BOM outright, and Windows tooling emits them.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const start = firstToken(text);
  const open = text.charCodeAt(start);
  const isArray = open === LBRACK;
  const isObject = open === LBRACE;

  if (text.length <= directLimit || (!isArray && !isObject)) {
    onProgress(1);
    return { value: JSON.parse(text), chunked: false };
  }

  try {
    const value = chunked(text, start, isArray, chunkBytes, onProgress);
    onProgress(1);
    return { value, chunked: true };
  } catch {
    // Never let the optimisation break a valid file.
    onProgress(1);
    return { value: JSON.parse(text), chunked: false };
  }
}

function chunked(
  text: string,
  start: number,
  isArray: boolean,
  chunkBytes: number,
  onProgress: (pct: number) => void,
): unknown {
  const len = text.length;
  const openCh = isArray ? "[" : "{";
  const closeCh = isArray ? "]" : "}";
  const out: unknown[] | Record<string, unknown> = isArray ? [] : {};

  let i = start + 1;
  let batchStart = i;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let lastPct = 0;
  let empty = true;
  let closed = false;

  const flush = (end: number, final: boolean): void => {
    const slice = text.slice(batchStart, end);
    if (slice.trim().length === 0) {
      if (!final) throw new Error("empty member");
      return;
    }
    const part: unknown = JSON.parse(openCh + slice + closeCh);
    if (isArray) {
      for (const item of part as unknown[]) (out as unknown[]).push(item);
    } else {
      Object.assign(out, part);
    }
    empty = false;
  };

  for (; i < len; i++) {
    const c = text.charCodeAt(i);

    if (inStr) {
      if (escaped) escaped = false;
      else if (c === BSLASH) escaped = true;
      else if (c === QUOTE) inStr = false;
      continue;
    }

    if (c === QUOTE) {
      inStr = true;
      continue;
    }
    if (c === LBRACE || c === LBRACK) {
      depth++;
      continue;
    }
    if (c === RBRACE || c === RBRACK) {
      if (depth === 0) {
        // Closes the root, but only if it is the bracket we opened with.
        closed = c === (isArray ? RBRACK : RBRACE);
        break;
      }
      depth--;
      continue;
    }
    if (c === COMMA && depth === 0 && i - batchStart >= chunkBytes) {
      flush(i, false);
      batchStart = i + 1;
      const pct = i / len;
      if (pct - lastPct > 0.01) {
        lastPct = pct;
        onProgress(pct);
      }
    }
  }

  // A root that never closed, or closed with the wrong bracket, is malformed.
  if (inStr || depth !== 0 || !closed) throw new Error("unbalanced");
  // Anything but whitespace after the root close means this is not one
  // document. Two JSON files concatenated by accident would otherwise parse as
  // just the first one, and the tree would look complete while missing half.
  for (let k = i + 1; k < len; k++) {
    const c = text.charCodeAt(k);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13) throw new Error("trailing content");
  }
  flush(i, true);
  // `empty` is cleared inside flush(), and control flow analysis does not
  // follow assignments made in a closure, so it is read here as always true.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (empty && text.slice(start + 1, i).trim().length > 0) {
    throw new Error("nothing parsed");
  }
  return out;
}

/**
 * Offset of the first place the text stops being valid JSON, or null if it is.
 *
 * Every engine words its JSON errors differently and only V8 puts a position in
 * the message: Firefox reports a line and column, Safari reports neither. So
 * ask the document instead of the message, one scanner, the same answer in
 * every browser, and testable without one.
 *
 * It only has to find the first fault, never to build a value, so it stays a
 * flat state machine with an explicit stack: a document nested ten thousand
 * deep must not take the call stack with it.
 */
export function findJsonFault(text: string): number | null {
  const n = text.length;
  let i = 0;
  const isWs = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13;
  const skip = (): void => {
    while (i < n && isWs(text.charCodeAt(i))) i++;
  };
  const digits = (): boolean => {
    const from = i;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c >= 48 && c <= 57) i++;
      else break;
    }
    return i > from;
  };
  /** -1 when the token was fine, otherwise the offset that broke it. */
  const str = (): number => {
    i++; // opening quote
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === QUOTE) {
        i++;
        return -1;
      }
      if (c === BSLASH) {
        i++;
        if (i >= n) return n;
        const e = text.charCodeAt(i);
        if (e === 117) {
          for (let k = 1; k <= 4; k++) {
            const h = text.charCodeAt(i + k);
            const hex = (h >= 48 && h <= 57) || (h >= 97 && h <= 102) || (h >= 65 && h <= 70);
            if (!hex) return Math.min(i + k, n);
          }
          i += 5;
        } else if ('"\\/bfnrt'.includes(String.fromCharCode(e))) i++;
        else return i;
        continue;
      }
      if (c < 0x20) return i; // a raw control character is not allowed in a string
      i++;
    }
    return n; // unterminated
  };
  const num = (): number => {
    if (text.charCodeAt(i) === 45) i++;
    if (text.charCodeAt(i) === 48) i++;
    else if (!digits()) return Math.min(i, n);
    if (text.charCodeAt(i) === 46) {
      i++;
      if (!digits()) return Math.min(i, n);
    }
    const c = text.charCodeAt(i);
    if (c === 101 || c === 69) {
      i++;
      const s = text.charCodeAt(i);
      if (s === 43 || s === 45) i++;
      if (!digits()) return Math.min(i, n);
    }
    return -1;
  };
  const word = (w: string): number => {
    if (text.startsWith(w, i)) {
      i += w.length;
      return -1;
    }
    return i;
  };
  /** Reads `"key":` and leaves the cursor on the value. */
  const member = (): number => {
    skip();
    if (i >= n || text.charCodeAt(i) !== QUOTE) return Math.min(i, n);
    const e = str();
    if (e >= 0) return e;
    skip();
    if (i >= n || text.charCodeAt(i) !== 58) return Math.min(i, n);
    i++;
    return -1;
  };

  const stack: boolean[] = []; // true = array
  let wantValue = true;
  for (;;) {
    if (wantValue) {
      skip();
      if (i >= n) return n;
      const c = text.charCodeAt(i);
      if (c === LBRACE || c === LBRACK) {
        const arr = c === LBRACK;
        stack.push(arr);
        i++;
        skip();
        if (i >= n) return n;
        if (text.charCodeAt(i) === (arr ? RBRACK : RBRACE)) {
          i++;
          stack.pop();
          wantValue = false;
        } else if (!arr) {
          const e = member();
          if (e >= 0) return e;
        }
        continue;
      }
      let e: number;
      if (c === QUOTE) e = str();
      else if (c === 116) e = word("true");
      else if (c === 102) e = word("false");
      else if (c === 110) e = word("null");
      else if (c === 45 || (c >= 48 && c <= 57)) e = num();
      else return i;
      if (e >= 0) return e;
      wantValue = false;
      continue;
    }

    skip();
    if (!stack.length) return i < n ? i : null; // trailing content, or done
    if (i >= n) return n;
    const c = text.charCodeAt(i);
    const arr = stack[stack.length - 1];
    if (c === COMMA) {
      i++;
      if (arr) {
        wantValue = true;
        continue;
      }
      const e = member();
      if (e >= 0) return e;
      wantValue = true;
      continue;
    }
    if (c === (arr ? RBRACK : RBRACE)) {
      i++;
      stack.pop();
      continue;
    }
    return i;
  }
}

/** Newline-delimited JSON: every line is its own document. */
export function parseNdjson(text: string, onProgress: (pct: number) => void): unknown[] {
  const out: unknown[] = [];
  const len = text.length;
  let pos = 0;
  let lastPct = 0;
  while (pos < len) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = len;
    const line = text.slice(pos, nl).trim();
    if (line) {
      try {
        out.push(JSON.parse(line));
      } catch (e) {
        // the engine's position, when it gives one, is relative to this line;
        // the scanner answers the same way in every browser
        const within = findJsonFault(line) ?? 0;
        throw new JsonError((e as Error).message, pos + text.slice(pos, nl).indexOf(line) + within);
      }
    }
    pos = nl + 1;
    const pct = pos / len;
    if (pct - lastPct > 0.01) {
      lastPct = pct;
      onProgress(pct);
    }
  }
  onProgress(1);
  return out;
}

export function looksLikeNdjson(text: string): boolean {
  const head = text.slice(0, 64 << 10);
  const lines = head.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length < 3) return false;
  let ok = 0;
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const l = lines[i].trim();
    if ((l.startsWith("{") && l.endsWith("}")) || (l.startsWith("[") && l.endsWith("]"))) ok++;
  }
  return ok >= Math.min(lines.length, 20) - 1;
}
