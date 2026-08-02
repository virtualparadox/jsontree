/**
 * XML -> plain object, written by hand because workers have no `DOMParser`.
 *
 * Scanning the source ourselves also buys byte-accurate progress, which a
 * library like fast-xml-parser will not give you. Handles elements, attributes,
 * text, CDATA, comments, processing instructions, DOCTYPE (incl. internal
 * subset) and the standard entities.
 *
 * Shape of the output:
 *   <a x="1"><b>hi</b><b>yo</b></a>
 *   -> { a: { "@x": "1", b: ["hi", "yo"] } }
 * An element with no attributes and no element children collapses to its text.
 */

export class XmlError extends Error {
  constructor(
    message: string,
    public readonly at: number,
  ) {
    super(message);
    this.name = "XmlError";
  }
}

interface Frame {
  name: string;
  attrs: Record<string, string> | null;
  kids: Record<string, unknown> | null;
  text: string[];
  /** CDATA is verbatim: its whitespace survives, ordinary text is trimmed. */
  raw: boolean;
}

// Char-code predicates: regex tests in these loops cost ~3x.
const isWs = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13;
const endsName = (c: number): boolean => isWs(c) || c === 47 || c === 62; // / >
const endsAttrName = (c: number): boolean => endsName(c) || c === 61; // =

export function parseXml(text: string, onProgress: (pct: number) => void): Record<string, unknown> {
  const len = text.length;
  let i = 0;
  let lastPct = 0;

  const stack: Frame[] = [];
  let root: unknown = undefined;
  let hasRoot = false;
  let rootName = "";

  const frame = (): Frame | undefined => stack[stack.length - 1];

  const tick = (): void => {
    const pct = i / len;
    if (pct - lastPct > 0.01) {
      lastPct = pct;
      onProgress(pct);
    }
  };

  while (i < len) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      pushText(frame(), text.slice(i));
      break;
    }
    if (lt > i) pushText(frame(), text.slice(i, lt));

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      i = end < 0 ? len : end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlError("Unterminated CDATA section", lt);
      pushRaw(frame(), text.slice(lt + 9, end));
      i = end + 3;
    } else if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      i = end < 0 ? len : end + 2;
    } else if (text.startsWith("<!", lt)) {
      i = skipDoctype(text, lt);
    } else if (text.startsWith("</", lt)) {
      const gt = text.indexOf(">", lt);
      if (gt < 0) throw new XmlError("Unterminated closing tag", lt);
      const name = text.slice(lt + 2, gt).trim();
      const f = stack.pop();
      if (!f) throw new XmlError(`Unexpected closing tag: </${name}>`, lt);
      if (f.name !== name) {
        throw new XmlError(`Mismatched tag: <${f.name}> … </${name}>`, lt);
      }
      close(f);
      i = gt + 1;
    } else {
      i = openTag(text, lt);
    }
    tick();
  }

  if (stack.length) {
    throw new XmlError(`Unterminated element: <${stack[stack.length - 1].name}>`, len);
  }
  // Set inside close(), which control flow analysis does not follow, so it is
  // read here as never having changed.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!hasRoot) throw new XmlError("No root element found", 0);
  onProgress(1);
  return { [rootName]: root };

  // ---- helpers -----------------------------------------------------------

  function openTag(s: string, lt: number): number {
    const n = s.length;
    let p = lt + 1;
    while (p < n && !endsName(s.charCodeAt(p))) p++;
    const name = s.slice(lt + 1, p);
    if (!name) throw new XmlError("Empty tag name", lt);

    let attrs: Record<string, string> | null = null;
    let selfClose = false;

    for (;;) {
      while (p < n && isWs(s.charCodeAt(p))) p++;
      if (p >= n) throw new XmlError(`Unterminated tag: <${name}`, lt);
      const c = s.charCodeAt(p);
      if (c === 62) {
        p++;
        break;
      }
      if (c === 47 && s.charCodeAt(p + 1) === 62) {
        selfClose = true;
        p += 2;
        break;
      }
      const nStart = p;
      while (p < n && !endsAttrName(s.charCodeAt(p))) p++;
      const aName = s.slice(nStart, p);
      if (p === nStart) p++; // never stall on junk
      while (p < n && isWs(s.charCodeAt(p))) p++;
      let aVal = "";
      if (s.charCodeAt(p) === 61) {
        p++;
        while (p < n && isWs(s.charCodeAt(p))) p++;
        const q = s.charCodeAt(p);
        if (q === 34 || q === 39) {
          const end = s.indexOf(s[p], p + 1);
          if (end < 0) throw new XmlError(`Unterminated attribute: ${aName}`, p);
          aVal = decode(s.slice(p + 1, end));
          p = end + 1;
        } else {
          const vStart = p;
          while (p < n && !endsName(s.charCodeAt(p))) p++;
          aVal = decode(s.slice(vStart, p));
        }
      }
      if (aName) (attrs ??= {})["@" + aName] = aVal;
    }

    const f: Frame = { name, attrs, kids: null, text: [], raw: false };
    if (selfClose) close(f);
    else stack.push(f);
    return p;
  }

  function close(f: Frame): void {
    const value = materialise(f);
    const parent = frame();
    if (!parent) {
      if (hasRoot) throw new XmlError("More than one root element in the document", i);
      root = value;
      hasRoot = true;
      rootName = f.name;
      return;
    }
    const kids = (parent.kids ??= {});
    const prev = kids[f.name];
    if (prev === undefined) kids[f.name] = value;
    else if (Array.isArray(prev)) (prev as unknown[]).push(value);
    else kids[f.name] = [prev, value];
  }

  function materialise(f: Frame): unknown {
    const joined = f.text.join("");
    const txt = f.raw ? joined : joined.trim();
    if (!f.attrs && !f.kids) return txt;
    const o: Record<string, unknown> = {};
    if (f.attrs) Object.assign(o, f.attrs);
    if (txt) o["#text"] = txt;
    if (f.kids) Object.assign(o, f.kids);
    return o;
  }

  function pushText(f: Frame | undefined, raw: string): void {
    if (!f || !raw) return;
    // Most text between tags is indentation. Skip it without allocating.
    let content = false;
    for (let k = 0; k < raw.length; k++) {
      if (!isWs(raw.charCodeAt(k))) {
        content = true;
        break;
      }
    }
    if (!content) return;
    f.text.push(decode(raw));
  }

  function pushRaw(f: Frame | undefined, raw: string): void {
    if (!f) return;
    f.raw = true;
    if (raw) f.text.push(raw);
  }
}

function skipDoctype(s: string, at: number): number {
  let p = at + 2;
  let inSubset = false;
  while (p < s.length) {
    const c = s[p];
    if (c === "[") inSubset = true;
    else if (c === "]") inSubset = false;
    else if (c === ">" && !inSubset) return p + 1;
    p++;
  }
  return s.length;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

export function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body: string) => {
    // charAt beats startsWith in a scanner that runs per entity in a 400 MB
    // document, and this is a single character either way.
    // eslint-disable-next-line @typescript-eslint/prefer-string-starts-ends-with
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[body] ?? m;
  });
}
