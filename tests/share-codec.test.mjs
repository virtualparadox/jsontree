/**
 * Packing a view into a URL fragment and back.
 *
 * Node has CompressionStream and atob, so this runs with no browser. That is
 * the point of the module being separate: a share link that decodes wrong is a
 * silent failure, and the browser tests can only ever check the round trip
 * they happen to make.
 */
import { FRAG, decode, encode, linkFor, supported } from "../.test-build/share-codec.js";

let failed = 0;
let ran = 0;
function ok(name, cond, extra = "") {
  ran++;
  if (cond) return;
  failed++;
  console.error(`  FAIL  ${name}${extra ? "\n        " + extra : ""}`);
}
const eq = (name, a, b) =>
  ok(name, a === b, `got ${JSON.stringify(a)}\n        want ${JSON.stringify(b)}`);

const view = (over = {}) => ({
  v: 1,
  name: "run.json",
  rows: 3,
  data: { id: 1, tag: "héllo, ő ű 😀 中文", nested: { a: [1, 2, 3] } },
  ...over,
});

console.log("share codec");

ok("this runtime can do it at all", supported());

// ------------------------------------------------------------------ round trip
{
  const back = await decode(FRAG + (await encode(view())));
  ok(
    "survives the round trip",
    JSON.stringify(back) === JSON.stringify(view()),
    JSON.stringify(back),
  );
  eq("non-ASCII comes back intact", back.data.tag, "héllo, ő ű 😀 中文");
}

// ----------------------------------------------------------------- the link
{
  const link = await linkFor(view(), "https://jsontree.app", "/");
  ok("is a fragment, not a query", link.startsWith("https://jsontree.app/#v="));
  ok("carries no readable data", !link.includes("tag") && !link.includes("nested"));
  ok("is URL safe", !/[+/=]/.test(link.slice(link.indexOf(FRAG) + FRAG.length)));
  const back = await decode(link.slice(link.indexOf("#")));
  eq("and decodes from the link itself", back.name, "run.json");
}

// -------------------------------------------------------------- compression
{
  // the shape a real view has: the same key names over and over
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, name: `user_${i}`, active: true }));
  const packed = await encode(view({ data: { rows }, rows: 601 }));
  const raw = JSON.stringify(view({ data: { rows }, rows: 601 })).length;
  ok("compresses repeated keys hard", packed.length < raw / 4, `${packed.length} vs ${raw}`);
}

// ------------------------------------------------------------------ refusals
for (const [what, input] of [
  ["a plain string", "#v=not-base64-at-all"],
  ["an empty fragment", "#v="],
  ["someone else's fragment", "#section-3"],
  ["no fragment", ""],
  ["valid base64 that is not deflate", "#v=aGVsbG8"],
]) {
  eq(`refuses ${what}`, await decode(input), null);
}

{
  // deflate of JSON that is not a view
  const notAView = await encode({ hello: "world" });
  eq("refuses a payload with no version", await decode(FRAG + notAView), null);
  const wrongVersion = await encode(view({ v: 2 }));
  eq("refuses a version it does not know", await decode(FRAG + wrongVersion), null);
  const noName = await encode({ v: 1, data: {}, rows: 1 });
  eq("refuses a payload missing its name", await decode(FRAG + noName), null);
}

// ----------------------------------------------------------------- truncation
{
  // the ordinary failure: a link that got cut in half by a chat client
  const full = await encode(view());
  eq(
    "refuses a truncated link",
    await decode(FRAG + full.slice(0, Math.floor(full.length / 2))),
    null,
  );
}

console.log(`\n${ran - failed}/${ran} passed`);
if (failed) process.exit(1);
