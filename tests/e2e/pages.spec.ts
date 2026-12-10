import { expect, test } from "@playwright/test";

/** Kept in step with PAGES in vite.config.ts. */
const SLUGS = [
  "large-json-files",
  "browser-json-size-limit",
  "ndjson",
  "multi-document-yaml",
  "xml-as-a-tree",
  "faq",
  "privacy",
  "about",
];

test.describe("the written pages", () => {
  for (const slug of SLUGS) {
    test(`/${slug}/ stands on its own`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

      const res = await page.goto(`/${slug}/`);
      expect(res?.status()).toBe(200);

      // one heading, one canonical, one description, and they agree
      await expect(page.locator("h1")).toHaveCount(1);
      expect(((await page.locator("h1").textContent()) ?? "").trim().length).toBeGreaterThan(4);
      const meta = await page.evaluate(() => ({
        canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "",
        description:
          document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
        title: document.title,
        // the dev server injects its own HMR client; the build has none at all.
        // Structured data is a data block the browser never runs, so it does
        // not count against "nothing on them needs to run".
        scripts: [...document.querySelectorAll("script")].filter(
          (s) =>
            !(s.getAttribute("src") ?? "").includes("/@vite/") &&
            s.getAttribute("type") !== "application/ld+json",
        ).length,
        ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map(
          (s) => JSON.parse(s.textContent ?? "{}")["@type"] as string,
        ),
      }));
      expect(meta.canonical).toBe(`https://jsontree.app/${slug}/`);
      expect(meta.description.length).toBeGreaterThan(80);
      expect(meta.title.length).toBeGreaterThan(10);

      // these pages are prose; nothing on them needs to run
      expect(meta.scripts).toBe(0);
      // but every one says what it is, and where it sits
      expect(meta.ld).toContain("BreadcrumbList");
      expect(meta.ld.length).toBe(2);
      expect(errors).toEqual([]);

      // and there is always a way back to the tool
      await expect(page.locator('header a[href="/"]').first()).toBeVisible();
    });
  }

  test("every page is reachable from every other one", async ({ page }) => {
    await page.goto("/ndjson/");
    const links = await page.evaluate(() =>
      [...document.querySelectorAll("footer nav a")].map((a) => a.getAttribute("href")),
    );
    expect(links).toEqual(SLUGS.map((s) => `/${s}/`));
  });

  test("the FAQ markup asks exactly the questions the page shows", async ({ page }) => {
    await page.goto("/faq/");
    const { shown, marked } = await page.evaluate(() => {
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')]
        .map(
          (s) =>
            JSON.parse(s.textContent ?? "{}") as {
              "@type"?: string;
              mainEntity?: Array<{ name: string }>;
            },
        )
        .find((d) => d["@type"] === "FAQPage");
      return {
        shown: [...document.querySelectorAll("main h2")].map((h) => h.textContent ?? ""),
        marked: (ld?.mainEntity ?? []).map((q) => q.name),
      };
    });
    expect(marked.length).toBeGreaterThanOrEqual(6);
    for (const q of marked) expect(shown).toContain(q);
  });

  test("titles are all different, so search results are not a wall of the same line", async ({
    page,
  }) => {
    const titles: string[] = [];
    for (const slug of SLUGS) {
      await page.goto(`/${slug}/`);
      titles.push(await page.title());
    }
    expect(new Set(titles).size).toBe(SLUGS.length);
  });

  test("the tool links to them, and only while the card is up", async ({ page }) => {
    await page.goto("/");
    const links = page.locator(".cardLinks a");
    expect(await links.count()).toBeGreaterThan(3);

    const href = await links.first().getAttribute("href");
    await links.first().click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.locator("h1")).toHaveCount(1);

    // back on the tool, opening a file takes the links away with the card
    await page.goto("/");
    await page.setInputFiles("#file", new URL("./.fixtures/sample.json", import.meta.url).pathname);
    await expect(page.locator("#empty")).toBeHidden({ timeout: 30_000 });
    await expect(page.locator(".cardLinks")).toBeHidden();
  });
});

// Cloudflare stamps every deploy with a version id of its own, and that id
// knows nothing about the source. This is the stamp that does.
test.describe("what build is this", () => {
  test("version.json and the meta tag say the same thing", async ({ page, request }) => {
    const res = await request.get("/version.json");
    expect(res.ok()).toBe(true);
    expect(res.headers()["content-type"]).toContain("json");

    const v = await res.json();
    expect(v.brand).toBe("jsontree.app");
    expect(v.commit).toMatch(/^[0-9a-f]{40}$|^unknown$/);
    expect(new Date(v.built).getTime()).toBeGreaterThan(0);
    // git describe: a tag, or a tag plus distance, or a bare commit, and
    // -dirty on the end if the tree had uncommitted work in it
    expect(v.version).toMatch(/^(v\d+\.\d+\.\d+(-\d+-g[0-9a-f]+)?|[0-9a-f]{7,}|unknown)(-dirty)?$/);

    // three places to read it, one answer, or none of them is worth reading
    await page.goto("/");
    expect(await page.getAttribute('meta[name="version"]', "content")).toBe(v.version);
    await expect(page.locator("#buildTag")).toHaveText(v.version);
    // and the label is a way back to the source it was built from
    expect(await page.getAttribute("#buildTag", "href")).toBe(
      `https://github.com/virtualparadox/jsontree/commit/${v.commit}`,
    );
  });

  test("the fingerprint sits in the status bar and says what it is", async ({ page }) => {
    await page.goto("/");
    const tag = page.locator("#buildTag");
    await expect(tag).toBeVisible();
    expect(
      await page.evaluate(
        () => document.getElementById("buildTag")!.closest(".statusbar") !== null,
      ),
    ).toBe(true);
    // quiet by default: it is for the moment something looks wrong, not before
    await expect(tag).toHaveAttribute("data-tip", /commit [0-9a-f]{7}/);
    await expect(tag).toHaveAttribute("target", "_blank");
    await expect(tag).toHaveAttribute("rel", "noopener");
  });
});
