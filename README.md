# jsontree

Drop a large JSON, YAML or XML file into the browser and read it as a collapsible
tree. Nothing is uploaded: there is no backend, and the app makes no network
request after the initial page load.

There is no landing page. The viewer _is_ the page. Until a document is loaded
the tree area holds a card that takes a drop, a paste or a file picker; drop and
paste keep working afterwards too. The format is always detected from the file,
so there is nothing to choose.

**Reset** returns to that card. It replaces the worker rather than asking it to
forget, because terminating the worker is the only thing that actually hands the
document's memory back. It confirms first, since a 90-second parse is not
something to lose to a stray click. Cancelling a load ends in the same state
without the question: you already said stop. Stored view preferences survive
both. The chevron at the end of the toolbar folds the details panel away, and
points the direction the panel will travel.

One codebase, three sites: **jsontree.app**, **yamltree.app**, **xmltree.app**.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # parsers, in node, no framework needed
npm run test:e2e   # the app, in Chromium, Firefox and WebKit
npm run test:all   # typecheck, then both
BRAND=yaml npm run build
```

## How it works

The whole point is that the UI thread never touches the document.

```
  UI thread                          Worker
  ─────────                          ──────
  drop / paste  ── {load, File} ──►  read stream       progress: bytes read
                                     parse            progress: bytes parsed
                                     survey           node + depth counts
                ◄── {ready, stats}   build root node
  virtual list  ── {rows,4200,4456} ► slice visible rows
                ◄── {rows: [...] }   ~256 tiny DTOs
  click caret   ── {toggle, id} ───►  flip expanded, rebuild row list
                ◄── {struct, total}
```

**The parsed document never crosses back.** Structured-cloning a million-node
object costs roughly what parsing it did, and doubles peak memory. So the worker
keeps the data, the node model _and_ the expansion state; the UI only ever holds
the few hundred rows it is currently painting.

Node objects are materialised lazily, children are created the first time a
container is opened. Memory therefore tracks what you have expanded, not the
size of the file.

**The UI holds the previous frame across a structural change.** Expanding a node
invalidates every cached row and the replacements are one message away, usually
a couple of milliseconds. Repainting inside that gap would replace the whole
viewport with placeholders and then fill it back in, which reads as the tree
blinking on every click. So `paint()` keeps the old rows until the new ones
cover the visible window, bounded by `STALE_MS` so a slow rebuild degrades to
placeholders rather than to a frozen view.

### Chunked JSON parsing

`JSON.parse` is atomic and reports nothing. But a huge JSON file is almost always
one top-level array or object, so `src/worker/parse-json.ts` scans the raw text
for the commas at nesting depth 0 and hands **contiguous slices of the original
string** to the native parser, re-wrapped in `[ ]` or `{ }`:

- native parse speed (no JS tokenizer in the hot path)
- byte-accurate progress
- no string re-joining, we only ever slice

Anything unusual (scalar root, odd structure, malformed edges) falls back to a
plain `JSON.parse` of the whole text. NDJSON is detected and parsed line by line.

Files below 8 MB skip chunking entirely; one parse call is simply faster.

The scanner stops at the bracket that closes the root, so it also has to check
what follows it. A root that never closes, closes with the wrong bracket, or is
followed by anything but whitespace, two JSON files concatenated by accident,
say, is handed back to `JSON.parse` to produce the real syntax error. Without
that check the chunked path would return the first document and silently drop
the rest, which looks like a complete tree with half the data missing.

### Where a JSON document breaks

Every engine words its JSON errors differently and only V8 puts a position in
its message, Firefox reports a line and column, Safari reports neither. So
`findJsonFault` asks the document instead of the message: one scanner, the same
line number in every browser, and unit-testable without one. It only ever finds
the first fault, never builds a value, and carries its own stack, so fifty
thousand levels of nesting do not take the call stack with them.

The failure is then shown with the line, the column and the source around it,
the offending character picked out, for XML from the scanner's own offset, for
YAML from the mark js-yaml attaches. A minified document is quoted in a window
rather than whole.

### XML

Workers have no `DOMParser`, so `src/worker/parse-xml.ts` is a hand-written
scanner (~25 MB/s after warm-up). It handles elements, attributes, text, CDATA,
comments, processing instructions, DOCTYPE with an internal subset, and numeric
and named entities. Mapping:

```xml
<a x="1"><b>hi</b><b>yo</b></a>   →   { "a": { "@x": "1", "b": ["hi", "yo"] } }
```

An element with no attributes and no element children collapses to its text.
Ordinary text is trimmed; CDATA keeps its whitespace.

### YAML

`js-yaml`, which is atomic. There is no honest progress to report, so the bar
sweeps instead of inventing a percentage. YAML is also the slowest of the three
formats by a wide margin; a worker matters most here.

`loadAll`, not `load`: `load` refuses a stream holding more than one document,
which is what almost every Kubernetes manifest is. Several documents come
through as an array; one document still reads as itself.

### Encoding

The decoder is chosen from the byte order mark on the first chunk, not assumed.
Windows tooling emits UTF-16 by default, PowerShell's `Out-File` among them,
and reading that as UTF-8 yields mojibake and a syntax error at character one,
which says nothing about what is actually wrong. UTF-8, UTF-16LE and UTF-16BE
all load; the BOM itself is dropped by `TextDecoder`.

## Limits

|                            |                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| practical file size        | one JavaScript string, **536,870,888 characters in Chromium**, measured, and the ceiling differs per engine |
| rows materialised at once  | 2 000 000 (`MAX_ROWS`), "expand all" stops there                                                            |
| search matches             | 50 000 (`MAX_HITS`), filter view shows the first 5 000                                                      |
| distinct key names counted | 200 000 (`MAX_KEY_NAMES`), after which "key occurs" hides itself                                            |
| cancel                     | terminates and respawns the worker                                                                          |

The read step needs the file to fit in memory as a single string, and that is an
engine limit rather than a memory one. Measured, same probe in each:

| engine   | longest string          | mostly-ASCII file |
| -------- | ----------------------- | ----------------- |
| Chromium | 536,870,888 (2²⁹ − 24)  | ~512 MB           |
| Firefox  | 1,073,741,822 (2³⁰ − 2) | ~1 GB             |
| WebKit   | ≥ 1,073,741,824 (2³⁰)   | ~1 GB             |

So the ceiling people will hit is Chrome's, and Firefox and Safari already open
twice as much with the same code. A 1 GB file of four-byte characters fits
anywhere; a 600 MB ASCII one does not fit in Chrome.

Rather than hardcode a number that is wrong in two of the three, the reader
counts what it decodes and lets the engine refuse, then reports the character
count and the file size.

Speed is not the constraint: a 450 MB / 26-million-node document reads in
186 ms, parses in 1.9 s and indexes in 0.7 s, after which a full-document search
takes 1.4 s and "expand all" to 3.2 million rows takes half a second. The wall
is the string, and nothing short of holding the document as bytes with an
offset index (a different engine, not a tweak) moves it.

## Reading a row

Every row carries a ledger on the right, `object 7`, `string 13`, `number`,
so the type is answered before you look at the value. A closed container shows
what is inside it rather than how much: `{ sampleId, gene, allele, … }` beats
`{7 keys}` when you are looking for a shape. Both are bounded work: an array
reads its first three elements by index, an object its first three key names
through a loop that stops there, so peeking into a 400 000-key object costs the
same as peeking into a pair, and neither materialises a child node.

An open container prints no bracket at all. The ledger already names the type
and the rows below are the contents, so the `{` was punctuation standing in a
column of its own.

The ledger is a **sticky right float**, not an absolute box. A 5 000-character
sequence makes the tree scroll sideways, and the ledger has to stay against the
right edge of the frame instead of sailing off with the row, so every row is
sized to the widest row on screen (`paint()` measures it and pins the canvas),
which gives the sticky inset something to stick to. It is opaque, because a
value scrolling underneath would otherwise read straight through it, and it is
`user-select: none`, so copying a row out of the tree gives `allele: "A*02"` and
not the annotation as well.

It is a float rather than a flex item on purpose: making the row a flex
container puts a line break between every span, and a copied row comes back as
`key\n: \nvalue`.

The inspector's **Context** block answers where the value sits: parent path,
position among siblings, depth, length, and how many times that key name occurs
in the whole document. The last one comes from a map built during the survey
walk, which already visits every property, with a ceiling of `MAX_KEY_NAMES`
distinct names. Past that (every key unique, UUIDs as keys) the map is dropped
and the row hides itself rather than growing as large as the document.

## Search

Scope and mode live inside the field, so the toolbar does not grow:

|         |                                                             |
| ------- | ----------------------------------------------------------- |
| `K` `V` | match key names, match values, independently                |
| `.*`    | read the term as a regular expression                       |
| `Aa`    | case sensitive                                              |
| `≡`     | show only matching rows and the ancestors that lead to them |

`K` and `V` are two toggles rather than a three-way control, which is what makes
"keys only", "values only" and "both" fall out of one pair of buttons. The last
one on refuses to switch off, so the search can never be scoped to nothing. The
placeholder says the current scope out loud, so an empty result is never a
mystery.

Matches are collected in **tree order**, so `Enter` and the arrows walk down the
document the way you read it. The key check happens when a node is reached, not
while its parent's keys are being iterated, that loop runs backwards so the
stack pops children in order, and recording key hits inside it put every
object's matches into the list reversed.

A row is **one match** even when its key and its value both match. Counting it
twice inflates the total and makes the next-match key look like it did nothing.

The term is **not trimmed**: `^ +` is a real pattern, and in plain mode a
trailing space is a character like any other. A regular expression that will not
compile is reported as `bad pattern` rather than as zero matches, which is what
a half-typed pattern would otherwise look like. All four settings persist with
the rest of the view preferences.

Highlighting follows the scope: a value is never marked while the search is
looking at keys only. It runs on the raw text and escapes afterwards, so
searching for `<` or `&` marks what it should, and the number of marks per
string is capped, `.` against a 5 000-character value would otherwise mean one
element per character.

## Wayfinding

Two things answer "where am I?" in a document too big to hold in your head.

**The ancestor stack.** Scrolled forty thousand rows in, the one thing the
screen cannot tell you is which record you are inside. The parents of the
topmost visible row stay pinned above the tree, outermost first, and clicking
one goes there. It is exactly as tall as the nesting is deep; past `ANC_MAX` it
keeps the root and the nearest few and elides the middle rather than eating the
viewport. `scrollToIndex` knows the stack's height, so a revealed match never
lands behind it.

**Matches grouped by shape.** "18,402 matches" says nothing about where to
look. The rail lists the path shapes the matches occupy, `$.records[*].gene`,
64, with array indices collapsed, biggest first, and clicking one jumps to its
first hit. Whatever does not fit is summed into a final row so the counts still
add up.

## Sharing a view

**Share**, in the toolbar beside Reset, puts what is currently on screen into a
URL fragment. Not the
file: the rows you have open, the keys and the values as they are drawn, and
nothing else. A branch you left closed becomes a marker holding its kind, its
child count and the same one line peek the tree was already showing, and it
carries a `not shared` tag at the other end. A value too long to display travels
in the shortened form you were looking at, along with its real length, so the
ledger cannot arrive claiming a 20 000 character sequence is 400 characters long.

The fragment is the whole reason this can exist on a page that promises no
uploads. It is the one part of a URL a browser never sends to a server, so the
contents of a share link are invisible to this site, to the CDN in front of it,
and to everything in between. What does see it is wherever you paste it, which
is said plainly in the dialog and at length on the privacy page.

The row you had selected travels too, as a path rather than a row number, so it
survives the reader collapsing and expanding things around it. At the other end
it arrives marked **look here**: a purple bar down the row, distinct from both
the selection and a search hit, because all three can land on the same row. It
is deliberately not the selection. The reader clicks around, the selection
follows them, and the thing they were sent to look at stays where it was put
until they dismiss it.

A shared view arrives as a document like any other. That is the trick that keeps
this small: `loadView` builds the same node model the parsers build, and the
only thing the rest of the worker knows about a view is that a sealed node has
no children. The virtual list, the search, the inspector and the export are
untouched.

```
MAX_SHARE_ROWS  3 000    rows a link may carry
MAX_SHARE_URL   12 000   characters, whatever the row count
```

Measured, compressed and base64 encoded: 50 rows is about 350 characters of URL,
600 rows about 1 800, 2 400 rows about 7 200. Past either limit the dialog says
so and points at Copy value and Save subtree, which have no length to worry
about.

## View settings

Font size and indent width have `+`/`−` steppers in the toolbar. Row height
follows the font size, which is why the virtual list keeps both as numbers
rather than reading them back out of the CSS.

Both, plus the theme, are stored in `localStorage` under `treeviewer.prefs.v1`.
That key keeps the project's first name on purpose: renaming it would silently
reset the font size, indent and theme for everyone who has ever used the site,
which is a real cost in exchange for tidiness nobody can see.
That is the whole persistence story: no account, no backend, no cookie, nothing
to consent to, which is the only option that does not contradict the promise in
the header. Storage being unavailable (private mode, disabled) is not an error;
the defaults simply apply.

With no theme stored the CSS follows the operating system, so a dark-mode user
never gets a white flash before the script runs. Picking a theme pins it.

## Ads and support

`src/ads.ts`. One slot: `rail`, 300×250, next to the inspector, reserved at
final size so nothing shifts. **It is never placed over the tree.** The second
slot went away with the landing page.

Set `PROVIDER` to `ethical` or `carbon` and fill in your publisher id. Both suit
developer tools: no consent banner, no personal data, no auction latency, which
matters, because the header promises we store nothing, and that promise should
stay true.

If you enable a network, widen the CSP in `public/_headers`, it currently
allows `script-src 'self'` only, which will block every ad script.

The Buy Me a Coffee button is a plain link; the handle is `COFFEE` at the top of
`src/main.ts`, and the button hides itself if that is empty. Deliberately not the
official widget script: that would be a third-party request on every page load,
and would need `script-src` widened for a button.

The coffee cup and the sun/moon on the theme toggle are colour emoji, which is
why `.emo` names the system emoji fonts explicitly, the mono stack has no emoji
coverage and the glyph would otherwise fall back to a monochrome outline.

### Copy value

The panel shows an excerpt, clipped at 20 000 characters, because selecting a
400 MB node should not ship 400 MB across the thread boundary for someone to
glance at. Copying used to copy the excerpt, ellipsis and all. It asks the
worker for the whole subtree now, which is what Save subtree writes. A scalar
still copies as itself: nobody selecting a string wants it back with quotes
around it.

The promise is handed to the clipboard rather than awaited first. WebKit will
not write to the clipboard after an `await`, but it will take a `ClipboardItem`
holding a promise, which is the same thing said in a way it trusts.

## Tests

Two suites, both local. There is no CI wiring and none is wanted.

```bash
npm test          # unit, in node, no browser and no framework
npm run test:e2e  # the app, in Chromium, Firefox and WebKit
npm run test:all  # typecheck, lint, format, then both

npm run test:e2e -- --project=webkit   # one engine
npm run test:e2e -- --headed           # watch it happen
npm run test:e2e -- --ui               # pick and step through
```

The end-to-end suite starts its own dev server on port 5174, so a `npm run dev`
you already have open on 5173 keeps working while it runs. Sample documents are
generated into `tests/e2e/.fixtures` on import rather than committed: two of them
are only interesting because of their exact byte encoding, and one is 4 kB of
noise.

Running on all three engines is the point, not a formality. It is what found
Safari dropping `user-select` without the `-webkit-` prefix, and it is why the
JSON fault scanner exists at all.

The unit suite covers the parsers, the row renderer, the highlighter, the share
codec and the preference reader: everything that is a pure function and is
therefore cheap to pin down exactly. `tools/unit-build.mjs` compiles those
modules with `tsc` and adds the `.js` extensions node's loader insists on. No
test framework, because a hundred assertions and a counter do not need one.

Writing them was worth it immediately. The share codec had two floating
promises: a truncated link failed on the readable side, which was handled, while
the writer's own promises rejected with nobody listening. In a browser that is
console noise. In node it is a crash, which is how it got noticed.

## Lint and format

```bash
npm run lint      # eslint, type-aware
npm run format    # prettier
```

Both run in `test:all`, which runs before every deploy. The lint config is
type-aware on purpose: a floating promise, an await on a non-promise, a
condition that is always true, none of those are visible without the types, and
the first of them was a real bug in this codebase.

Where a rule is switched off, the reason is in `eslint.config.mjs` next to it,
and where a warning is suppressed inline the comment says which fact of the
program makes it wrong. Two of those are worth knowing about: TypeScript's flow
analysis does not follow assignments made inside a closure, so a flag set in one
reads as never changing, and `JSON.stringify` is declared as returning a string
when it returns undefined for undefined, a function or a symbol.

## Metadata

The page carries one `<h1>`, the tagline in the header, because the only
other heading lives in the empty card, and that card disappears the moment a
document is open. It is also the one place the three format names are visible
rather than hidden inside markup a crawler will discount.

Canonical URL, Open Graph tags, the Twitter card, `SoftwareApplication` JSON-LD,
`sitemap.xml` and `robots.txt` are all emitted per brand at build time by
`vite.config.ts`. None of it is patched in by JavaScript: anything reading the
markup without running scripts would otherwise see one domain's metadata on all
three.

The JSON-LD sits in a `<script type="application/ld+json">`, which
`script-src 'self'` does not block, a type the browser will not execute is
never prepared as a script.

The social card is generated, not drawn:

```bash
node tools/make-og.mjs     # -> public/og-{json,yaml,xml}.png
```

It renders the same palette and the same typeface as the app, so the card
cannot drift from the product. Re-run it after a design change.

## Deploying

**Source maps ship on purpose.** They are two thirds of the deploy, and turning
them off would be the obvious optimisation, but the whole promise of this page
is that your file never leaves the browser, and a readable bundle is what makes
that promise checkable rather than merely stated.

Static output in `dist/`, served by Cloudflare Workers static assets:

```bash
npm run deploy              # test, build, ship
npm run release -- 1.1.0    # the same, plus a tag and a push
npm run deploy:skip-tests   # when you already know, and it is on fire
```

`deploy` runs `test:all` first through npm's `predeploy` hook. There is no CI to
catch a broken build, so the gate is here instead, and it is one that cannot be
forgotten because it is not a habit.

### What is live

Every build stamps itself from `git describe`, and the answer is served two ways:

```bash
curl -s https://jsontree.app/version.json
{ "version": "v1.1.0", "commit": "9416294...", "built": "...", "brand": "jsontree.app" }
```

and as `<meta name="version">` in the markup. Cloudflare gives each deploy a
version id of its own, but that id knows nothing about the source, so without
this there is no way back from a live page to a commit. An untagged build says
`v1.0.0-4-ga1b2c3d`, and uncommitted work adds `-dirty`, so a build cannot claim
to be a release it is not.

### Releases

`npm run release -- 1.1.0` refuses to start on a dirty tree, off main, or when
main and origin have diverged. Then it runs every test, bumps the version, tags,
builds, deploys, and pushes both the branch and the tag. If the deploy fails the
tag is removed again, because a tag that claims to be live and is not is worse
than no tag at all.

Tagging is not required for shipping. Ordinary work goes out with `npm run
deploy` and is stamped honestly either way. Tag when a state is worth a name, or
when you want somewhere to go back to: `git checkout v1.0.0 && npm run deploy`.

There is no Worker script, only `wrangler.jsonc` and a directory. With no script
every request is a static asset request, and those are free and unlimited on
every plan. Adding a script to do something like a www redirect would put every
request through the billed quota instead, which is a poor trade for something
the canonical tag already handles.

Workers rather than Pages for one reason: Pages cannot switch its `*.pages.dev`
hostname off, so the site stays reachable at a second address for ever. Workers
can, with `workers_dev: false`, and it applies the same `_headers` file. That
file is written in the Pages and Netlify format, so on a plain nginx or Caddy
host it would silently do nothing and the site would ship without a CSP at all.
Verified against the live deployment, not just locally.

The hostnames attach as routes rather than as Workers custom domains. A custom
domain insists on creating and owning the DNS record and refuses a hostname that
already has one, and these names were pointed at Pages by hand first. A route
attaches the Worker without touching DNS.

Build each domain with its own `BRAND`. It changes the wordmark, the `<h1>`,
the `<title>`, the meta description, the canonical URL, the social card and the
sitemap, the engine is identical. Those are
substituted into the static HTML by a small plugin in `vite.config.ts`, so each
domain serves its own metadata to anything that reads the markup without running
scripts.

## Files

```
src/protocol.ts            message contract, shared by both threads
src/main.ts                the wiring: worker, virtual list, events, boot
src/dom.ts                 $, escaping, number formatting, toast, clipboard
src/prefs.ts               what is remembered, and how a bad record degrades
src/highlight.ts           search marks, escaping as it goes
src/rows.ts                a RowDTO to a string of HTML, pure
src/panel.ts               the inspector and its context block
src/share-codec.ts         a view to a URL fragment and back, pure
src/tooltip.ts             one tooltip element for the whole page
src/ads.ts                 slot mounting
src/worker/tree.worker.ts  node model, expansion, search, row windows
src/worker/parse-json.ts   chunked native parse, NDJSON, fault scanner
src/worker/parse-xml.ts    hand-written XML scanner
tests/*.test.mjs           unit tests, node, no framework
tests/e2e/                 the app, in three engines
tools/unit-build.mjs       compiles what the unit tests import
tools/release.mjs          the gate: tests, tag, build, deploy, push
playwright.config.ts       local only; no CI wiring
```

The split is along one line: what needs a browser and what does not. Everything
in the second group is a pure function of its arguments, which is why it has
unit tests rather than browser tests. `src/main.ts` is what is left over, and it
is left over on purpose: the virtual list, the worker protocol and the event
wiring are one machine and pulling them apart would only move the seams.

There is no framework and there is deliberately no plan for one. The tree paints
by building a string for its 256 visible rows and assigning `innerHTML` once,
which is what makes a 40 000 row scroll smooth; a component per row would be
spending the budget in the one place there is none to spare. The model and view
are already separated by something stronger than a framework, which is a thread
boundary: the worker holds the data and the UI never touches it.

## Keyboard

|                         |                                   |
| ----------------------- | --------------------------------- |
| `/`                     | focus search                      |
| `Enter` / `Shift+Enter` | next / previous match             |
| `↑ ↓`                   | move selection                    |
| `→ ←`                   | open / close, or jump to parent   |
| `Alt` + click caret     | expand whole subtree              |
| `Home` / `End`          | first / last row                  |
| `Ctrl+V`                | read whatever is on the clipboard |

## Licence

MIT. See `LICENSE`.

The point of the licence is not that anyone will fork this. It is that the
footer says "Source on GitHub" and the privacy page invites you to read it, and
an invitation to audit code you are not allowed to copy is not much of an
invitation.
