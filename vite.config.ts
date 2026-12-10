import { defineConfig, type Plugin } from "vite";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

// One codebase, three domains. Build with:
//   BRAND=json npm run build   -> jsontree.app
//   BRAND=yaml npm run build   -> yamltree.app
//   BRAND=xml  npm run build   -> xmltree.app
// The engine is identical; only the wordmark and the page metadata differ.
interface Brand {
  name: string;
  host: string;
  /** the <h1>: what the page is, in the words people search for */
  tagline: string;
  title: string;
  description: string;
  og: string;
}

const BRANDS: Record<string, Brand> = {
  json: {
    name: "jsontree",
    host: "jsontree.app",
    tagline: "JSON, YAML and XML viewer",
    title: "jsontree.app: JSON, YAML and XML viewer for very large files",
    description:
      "Open a large JSON, YAML or XML file as a collapsible, searchable tree. Hundreds of megabytes, all in your browser. Nothing is uploaded or stored.",
    og: "/og-json.png",
  },
  yaml: {
    name: "yamltree",
    host: "yamltree.app",
    tagline: "YAML, JSON and XML viewer",
    title: "yamltree.app: YAML, JSON and XML viewer for very large files",
    description:
      "Open a large YAML, JSON or XML file as a collapsible, searchable tree. Multi-document streams included, all in your browser. Nothing is uploaded.",
    og: "/og-yaml.png",
  },
  xml: {
    name: "xmltree",
    host: "xmltree.app",
    tagline: "XML, JSON and YAML viewer",
    title: "xmltree.app: XML, JSON and YAML viewer for very large files",
    description:
      "Open a large XML, JSON or YAML file as a collapsible, searchable tree. Hundreds of megabytes, all in your browser. Nothing is uploaded or stored.",
    og: "/og-xml.png",
  },
};

/**
 * The written pages.
 *
 * Source lives in pages/<slug>/index.html and is served at /<slug>/. They carry
 * no JavaScript at all: the tool is one viewport that never scrolls, and these
 * are the opposite, so they share the palette and nothing else.
 */
const PAGES = [
  { slug: "large-json-files", nav: "Large JSON files" },
  { slug: "browser-json-size-limit", nav: "Browser size limit" },
  { slug: "ndjson", nav: "NDJSON" },
  { slug: "multi-document-yaml", nav: "Multi-document YAML" },
  { slug: "xml-as-a-tree", nav: "XML as a tree" },
  { slug: "faq", nav: "FAQ" },
  { slug: "privacy", nav: "Privacy" },
  { slug: "about", nav: "About" },
];

/** Pages that are reference rather than writing: no byline, and no TechArticle. */
const NOT_ARTICLES = new Set(["faq", "privacy", "about"]);

const REPO = "https://github.com/virtualparadox/jsontree";

/**
 * Who wrote this. Anonymous pages get less credit from search engines and from
 * the AI answers built on them, and the honest fix is to say who it is.
 */
const AUTHOR = "Peter Toth";
const AUTHOR_SAME_AS = ["https://github.com/virtualparadox", REPO];

/**
 * The questions on /faq/. Kept here, as data, so the visible page and the
 * FAQPage markup are built from one list and cannot say different things:
 * Google drops FAQ markup whose answers are not on the page.
 *
 * Answers are plain text with `code` in backticks; nothing here may claim what
 * the tool does not do.
 */
const FAQ: Array<{ q: string; a: string }> = [
  {
    q: "Is my file uploaded anywhere?",
    a: "No. The file is read and parsed inside your browser tab, in a Web Worker, and nothing is sent to a server. There is no backend to send it to. You can check: load the page, turn off your network, and open a file.",
  },
  {
    q: "How large a file can it open?",
    a: "As large as your browser will hold in one string: about 512 MB in Chrome and about 1 GB in Firefox and Safari. The limit belongs to the browser's JavaScript engine, not to the tool. A 450 MB file with 26 million nodes opens in about five seconds.",
  },
  {
    q: "Which formats does it read?",
    a: "JSON, newline delimited JSON (NDJSON, also called JSON Lines), YAML including multi-document streams, and XML. The format is detected from the content, so there is nothing to choose.",
  },
  {
    q: "Is it free?",
    a: "Yes. There is no account, no sign-up and no paid tier. There is no analytics script and no advertising on the site.",
  },
  {
    q: "How do I search a large file?",
    a: "Type in the search field. You can match key names, values or both, read the term as a regular expression, make it case sensitive, and hide every row that is not a match. The side panel groups matches by path, such as `$.records[*].gene`.",
  },
  {
    q: "Can I copy a value or save part of the file?",
    a: "Yes. Select a row to copy its path or its value, save that subtree as its own file, or save the whole document as JSON. Saving a YAML or XML file this way converts it to JSON.",
  },
  {
    q: "Can I share what I am looking at?",
    a: "Yes, with the Share button. It puts the rows you have open into the part of the link after the #, which browsers never send to a server. Anyone you send the link to sees that data, so treat the link the way you would treat the data in it.",
  },
  {
    q: "How are XML attributes shown?",
    a: "As keys with an @ in front, next to the child elements. An element that holds only text becomes that text, and repeated elements with the same name become an array.",
  },
  {
    q: "Does it work offline?",
    a: "Once the page has loaded, yes. Opening, searching and saving files make no network requests, so disconnecting after the page loads changes nothing.",
  },
];

const key = process.env.BRAND ?? "json";
const brand = BRANDS[key] ?? BRANDS.json;
const origin = `https://${brand.host}`;

/**
 * What is in this build, asked of git.
 *
 * Cloudflare gives every deploy a version id of its own, but that id knows
 * nothing about the source, so when something looks wrong on the live site
 * there is no way back from it to a commit. `git describe` answers the
 * question properly: the last tag, how far past it we are, the commit, and a
 * `-dirty` suffix when the tree had uncommitted work in it. A build can
 * therefore never claim to be a release it is not.
 *
 * Falls back to "unknown" rather than failing the build: a tarball with no
 * .git directory should still compile.
 */
function stamp(): { version: string; commit: string; built: string } {
  const git = (cmd: string): string => {
    try {
      return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
    } catch {
      return "";
    }
  };
  return {
    version: git("git describe --tags --always --dirty") || "unknown",
    commit: git("git rev-parse HEAD") || "unknown",
    built: new Date().toISOString(),
  };
}

const build = stamp();

/**
 * When a file last changed, from git, as YYYY-MM-DD.
 *
 * This is what the sitemap's lastmod and the "Updated" line on each page say,
 * so it has to be true: the build date would claim every page changed every
 * time anything was deployed. A file git does not know yet is new, so today.
 */
function changed(path: string, first = false): string {
  try {
    const out = execSync(
      first
        ? `git log --diff-filter=A --follow --format=%cs -- "${path}"`
        : `git log -1 --format=%cs -- "${path}"`,
      { stdio: ["ignore", "pipe", "ignore"], cwd: here(".") },
    )
      .toString()
      .trim()
      .split("\n");
    const day = first ? out[out.length - 1] : out[0];
    if (day) return day;
  } catch {
    // no git, a tarball build: fall through
  }
  return build.built.slice(0, 10);
}

const pageFile = (slug: string): string => `pages/${slug}/index.html`;

/** Title and description of a written page, read from its own head. */
function pageMeta(slug: string): { title: string; description: string } {
  const html = readFileSync(here(pageFile(slug)), "utf8");
  const pick = (re: RegExp): string => (html.match(re)?.[1] ?? "").replace(/\s+/g, " ").trim();
  return {
    title: pick(/<title>([^<]*)<\/title>/),
    description: pick(/name="description"\s+content="([^"]*)"/),
  };
}

const esc = (s: string): string =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The FAQ answers' `code` spans, as markup. */
const inline = (s: string): string => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

const person = {
  "@type": "Person",
  "@id": `${origin}/about/#author`,
  name: AUTHOR,
  url: `${origin}/about/`,
  sameAs: AUTHOR_SAME_AS,
};

const ldScript = (obj: object): string =>
  `<script type="application/ld+json">${JSON.stringify(obj).replaceAll("<", "\\u003c")}</script>`;

/** The FAQ as the reader sees it. */
const faqHtml = FAQ.map((f) => `<h2>${esc(f.q)}</h2>\n<p>${inline(f.a)}</p>`).join("\n");

/** Markup for a written page: breadcrumbs always, and what kind of page it is. */
function pageLd(slug: string): string {
  const { title, description } = pageMeta(slug);
  const url = `${origin}/${slug}/`;
  const crumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: brand.host, item: `${origin}/` },
      { "@type": "ListItem", position: 2, name: title, item: url },
    ],
  };
  const base = {
    "@context": "https://schema.org",
    headline: title,
    name: title,
    description,
    url,
    inLanguage: "en",
    dateModified: changed(pageFile(slug)),
    author: person,
    publisher: person,
  };
  let page: object;
  if (slug === "faq") {
    page = {
      ...base,
      "@type": "FAQPage",
      mainEntity: FAQ.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a.replaceAll("`", "") },
      })),
    };
  } else if (slug === "about") {
    page = { ...base, "@type": "ProfilePage", mainEntity: person };
  } else if (NOT_ARTICLES.has(slug)) {
    page = { ...base, "@type": "WebPage" };
  } else {
    page = {
      ...base,
      "@type": "TechArticle",
      datePublished: changed(pageFile(slug), true),
      image: origin + brand.og,
    };
  }
  return ldScript(page) + ldScript(crumbs);
}

/** Who wrote it and when it last changed, under the h1 of every article. */
function byline(slug: string): string {
  if (slug === "about") return "";
  const day = changed(pageFile(slug));
  const who = NOT_ARTICLES.has(slug) ? "" : `By <a href="/about/" rel="author">${AUTHOR}</a> · `;
  return `<p class="byline">${who}Updated <time datetime="${day}">${day}</time></p>`;
}

/** Header and footer for the written pages, so six files cannot drift apart. */
const pageTop =
  `<header class="top">` +
  `<a class="mark" href="/"><b>${brand.name}</b><span class="dot" aria-hidden="true"></span><i>app</i></a>` +
  `<span class="spacer"></span>` +
  `<a class="open" href="/">Open a file</a>` +
  `</header>`;

const pageFoot =
  `<footer><nav>` +
  PAGES.map((p) => `<a href="/${p.slug}/">${p.nav}</a>`).join("") +
  `</nav><p>${brand.host}. Everything runs in your browser. ` +
  `<a href="${REPO}" rel="noopener">Source on GitHub</a>.</p></footer>`;

/** The same links, small, on the card the tool shows before a file is open. */
const cardLinks = PAGES.filter((p) => p.slug !== "privacy")
  .map((p) => `<a href="/${p.slug}/">${p.nav}</a>`)
  .join('<span aria-hidden="true"> · </span>');

/**
 * Structured data, as a data block rather than a script.
 *
 * `script-src 'self'` in public/_headers does not block this: a type the
 * browser will not execute is never prepared as a script in the first place.
 */
const jsonLd = JSON.stringify({
  "@context": "https://schema.org",
  // One graph: the site, the person behind it, and the tool. A private
  // individual rather than an Organization, the same as isopennow.com: there
  // is no company here, and markup claiming one would be the untrue part.
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${origin}/#website`,
      url: `${origin}/`,
      name: brand.host,
      description: brand.description,
      inLanguage: "en",
      publisher: { "@id": person["@id"] },
    },
    person,
    {
      "@type": "SoftwareApplication",
      "@id": `${origin}/#app`,
      name: brand.host,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Any browser",
      url: origin,
      description: brand.description,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      isAccessibleForFree: true,
      author: { "@id": person["@id"] },
      publisher: { "@id": person["@id"] },
      isPartOf: { "@id": `${origin}/#website` },
      dateModified: changed("index.html"),
      featureList: [
        "Opens files of several hundred megabytes",
        "Collapsible tree with virtual scrolling",
        "Search keys, values or both, with regular expressions",
        "JSON, NDJSON, YAML and XML",
        "Runs entirely in the browser; no upload",
      ],
    },
  ],
});

/**
 * Puts the per-domain metadata into the static HTML.
 *
 * It has to happen at build time rather than in main.ts: anything that reads
 * the markup without running scripts, every crawler's first pass, every link
 * unfurler, would otherwise see one domain's title on all three.
 */
function brandHtml(): Plugin {
  return {
    name: "brand-html",
    // "pre", because the placeholders sit inside href and content attributes:
    // Vite's own HTML pass runs decodeURI over those, and "%OR" in %ORIGIN%
    // looks to it like a malformed percent escape.
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        // A written page gets its byline and its markup here, so six files
        // cannot drift apart on either.
        const slug = /pages\/([^/]+)\/index\.html$/.exec(ctx.filename)?.[1];
        if (slug && PAGES.some((p) => p.slug === slug)) {
          html = html
            .replace("</h1>", `</h1>${byline(slug)}`)
            .replace("</head>", `${pageLd(slug)}</head>`)
            .replace("%FAQ%", faqHtml);
        }
        return html
          .replaceAll("%TITLE%", brand.title)
          .replaceAll("%DESCRIPTION%", brand.description)
          .replaceAll("%BRANDNAME%", brand.name)
          .replaceAll("%HOST%", brand.host)
          .replaceAll("%TAGLINE%", brand.tagline)
          .replaceAll("%ORIGIN%", origin)
          .replaceAll("%OGIMAGE%", origin + brand.og)
          .replaceAll("%VERSION%", build.version)
          .replaceAll("%COMMIT%", build.commit.slice(0, 7))
          .replaceAll("%COMMITURL%", `${REPO}/commit/${build.commit}`)
          .replaceAll("%JSONLD%", jsonLd)
          .replaceAll("%TOP%", pageTop)
          .replaceAll("%FOOT%", pageFoot)
          .replaceAll("%CARDLINKS%", cardLinks);
      },
    },
  };
}

/**
 * The written pages are authored under pages/<slug>/ so the repository stays
 * tidy, but they are served at /<slug>/.
 *
 * Done on disk after the build rather than by renaming bundle entries: Vite's
 * own HTML plugin emits those files later than any generateBundle hook here can
 * reach. Every asset reference in them is absolute, so moving the file changes
 * nothing about what it loads.
 *
 * The same pass drops the empty source maps. An HTML entry with no script still
 * produces a chunk, and with sourcemaps on that leaves a .js.map behind with no
 * .js to go with it.
 */
function flattenPages(): Plugin {
  return {
    name: "flatten-pages",
    /** The same clean URLs during development, or the links would only work
     *  in a build and nobody would notice a broken one until deploy. */
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const path = (req.url ?? "").split("?")[0].replace(/\/$/, "");
        if (PAGES.some((p) => "/" + p.slug === path)) req.url = `/pages${path}/index.html`;
        next();
      });
    },
    closeBundle() {
      const dist = here("dist");
      const from = join(dist, "pages");
      if (existsSync(from)) {
        for (const slug of readdirSync(from)) {
          const target = join(dist, slug);
          rmSync(target, { recursive: true, force: true });
          renameSync(join(from, slug), target);
        }
        rmSync(from, { recursive: true, force: true });
      }
      const assets = join(dist, "assets");
      if (!existsSync(assets)) return;
      for (const file of readdirSync(assets)) {
        if (!file.endsWith(".js.map")) continue;
        if (existsSync(join(assets, file.slice(0, -4)))) continue;
        rmSync(join(assets, file));
      }
    },
  };
}

/**
 * /version.json, so what is live can be checked with one curl.
 *
 * The meta tag in the markup says the same thing, but a machine readable file
 * is what you want at three in the morning when the question is "is the fix
 * actually out, or am I looking at a cached page".
 */
function version(): Plugin {
  const body = JSON.stringify({ ...build, brand: brand.host }, null, 2) + "\n";
  return {
    name: "version",
    /** Served in development as well, so the file exists in the place the
     *  tests look and cannot quietly stop being emitted by the build. */
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== "/version.json") return next();
        res.setHeader("content-type", "application/json");
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: body });
    },
  };
}

/**
 * Who is welcome, said per kind of crawler rather than with one wildcard.
 *
 * All three kinds are allowed, and that is a decision rather than a default:
 * the pages are about public file formats and the tool runs in the browser,
 * so being known to search engines, to assistants answering a question, and
 * to models in training only helps. Naming them means the answer survives a
 * CDN setting that blocks "AI bots" wholesale being switched on by accident.
 */
const WELCOME: Array<[string, string[]]> = [
  [
    "Search engines, and the search indexes behind AI answers. Welcome.",
    [
      "Googlebot",
      "Bingbot",
      "DuckDuckBot",
      "YandexBot",
      "Applebot",
      "OAI-SearchBot",
      "Claude-SearchBot",
      "PerplexityBot",
      "YouBot",
    ],
  ],
  [
    "Assistants fetching a page because a person just asked them something. Welcome.",
    ["ChatGPT-User", "Claude-User", "Perplexity-User", "MistralAI-User", "Meta-ExternalFetcher"],
  ],
  [
    "Crawlers collecting text to train models. Also welcome: these pages are about public formats.",
    [
      "GPTBot",
      "ClaudeBot",
      "anthropic-ai",
      "Google-Extended",
      "Applebot-Extended",
      "Meta-ExternalAgent",
      "Amazonbot",
      "CCBot",
      "cohere-ai",
    ],
  ],
];

function robots(): string {
  const groups = WELCOME.map(
    ([note, bots]) => `# ${note}\n${bots.map((b) => `User-agent: ${b}`).join("\n")}\nAllow: /\n`,
  );
  return (
    groups.join("\n") +
    `\n# Everyone else.\nUser-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`
  );
}

/** /llms.txt: what is here, for an assistant that has been asked about it. */
function llms(): string {
  const lines = PAGES.map((p) => {
    const { title, description } = pageMeta(p.slug);
    return `- [${title}](${origin}/${p.slug}/): ${description}`;
  });
  return (
    `# ${brand.host}\n\n> ${brand.description}\n\n` +
    `${brand.host} is a free, client-side viewer for very large JSON, NDJSON, YAML and XML ` +
    `files, written by ${AUTHOR}. Files are parsed in a Web Worker in the browser tab and ` +
    `never uploaded. The practical ceiling is the browser's string limit: about 512 MB in ` +
    `Chrome, about 1 GB in Firefox and Safari. Source: ${REPO}\n\n` +
    `## Pages\n\n- [The viewer](${origin}/): open a file by dropping, pasting or choosing it.\n` +
    lines.join("\n") +
    "\n"
  );
}

/** Crawler files. Cheap, and the only way a new page gets found quickly. */
function sitemap(): Plugin {
  return {
    name: "sitemap",
    generateBundle() {
      // lastmod from git, per file, so it only moves when the page did
      const home = [changed("index.html"), changed("src")].sort().pop();
      const urls = [
        `  <url><loc>${origin}/</loc><lastmod>${home}</lastmod><priority>1.0</priority></url>`,
        ...PAGES.map(
          (p) =>
            `  <url><loc>${origin}/${p.slug}/</loc><lastmod>${changed(pageFile(p.slug))}</lastmod><priority>0.7</priority></url>`,
        ),
      ];
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source:
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          urls.join("\n") +
          "\n</urlset>\n",
      });
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        source: robots(),
      });
      this.emitFile({ type: "asset", fileName: "llms.txt", source: llms() });
    },
  };
}

export default defineConfig({
  plugins: [brandHtml(), flattenPages(), version(), sitemap()],
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    sourcemap: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        app: here("index.html"),
        ...Object.fromEntries(PAGES.map((p) => [p.slug, here(`pages/${p.slug}/index.html`)])),
      },
    },
  },
});
