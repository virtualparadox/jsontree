/**
 * A view, packed into a URL fragment and back.
 *
 * The fragment is the reason the whole feature is allowed to exist on a page
 * that promises no uploads: it is the one part of a URL a browser never sends
 * to a server. So a share link is invisible to this site, to the CDN in front
 * of it, and to everything in between. What sees it is wherever you paste it.
 *
 * No DOM in here, which is the point: this is the part where a mistake is
 * silent, so it is the part with unit tests around it.
 */
import type { SharePayload } from "./protocol";

/** What marks a fragment as one of ours. */
export const FRAG = "#v=";

/**
 * base64url: the plain alphabet's `+` and `/` need escaping in a URL, and the
 * `=` padding is noise a decoder can work out for itself.
 */
function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  // atob wants the padding back; base64url drops it to keep the link short
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Deflate, because a tree of repeated key names compresses about ten to one.
 *
 * The writer's own promises are swallowed deliberately. When a stream fails,
 * and a truncated link is the ordinary way for that to happen, every promise
 * attached to it rejects, including these two. The readable side is the one
 * this function waits on and the one that reports the failure to the caller;
 * leaving the other two floating turns a handled error into an unhandled
 * rejection, which is console noise in a browser and a crash in node.
 */
async function deflate(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const cs = new CompressionStream("deflate-raw");
  const w = cs.writable.getWriter();
  w.write(new TextEncoder().encode(text)).catch(() => {});
  w.close().catch(() => {});
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

async function inflate(bytes: BufferSource): Promise<string> {
  const ds = new DecompressionStream("deflate-raw");
  const w = ds.writable.getWriter();
  w.write(bytes).catch(() => {});
  w.close().catch(() => {});
  return new Response(ds.readable).text();
}

export async function encode(payload: SharePayload): Promise<string> {
  return toBase64Url(await deflate(JSON.stringify(payload)));
}

/**
 * Reads a fragment back, or returns null.
 *
 * Null rather than a throw for anything malformed, because every failure here
 * means the same thing to the caller: this is not a view, show the empty card
 * and say so. A link is input from outside the program, and a truncated one is
 * the normal case, not the exceptional one.
 */
export async function decode(fragment: string): Promise<SharePayload | null> {
  if (!fragment.startsWith(FRAG)) return null;
  try {
    const payload: unknown = JSON.parse(await inflate(fromBase64Url(fragment.slice(FRAG.length))));
    if (!payload || typeof payload !== "object") return null;
    const p = payload as Partial<SharePayload>;
    if (p.v !== 1 || !("data" in p) || typeof p.name !== "string") return null;
    return p as SharePayload;
  } catch {
    return null;
  }
}

/** The whole link, for the page it is being shared from. */
export async function linkFor(
  payload: SharePayload,
  origin: string,
  path: string,
): Promise<string> {
  return origin + path + FRAG + (await encode(payload));
}

/** Whether this browser can do any of the above at all. */
export const supported = (): boolean =>
  typeof CompressionStream === "function" && typeof DecompressionStream === "function";
