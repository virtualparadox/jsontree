import { expect, test } from "@playwright/test";
import { files } from "./fixtures";
import { fresh, open, openBroken, rowTexts } from "./helpers";

test.beforeEach(async ({ page }) => fresh(page));

test.describe("formats", () => {
  test("JSON, and every scalar kind renders", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#expandBtn");
    const text = (await rowTexts(page)).join(" ");
    expect(text).toContain('"héllo, ő ű 😀 中文"');
    expect(text).toContain("3.14");
    expect(text).toContain("true");
    expect(text).toContain("null");
    await expect(page.locator("#metabar")).toContainText("sample.json");
  });

  test("NDJSON is detected and read line by line", async ({ page }) => {
    await open(page, files.ndjson);
    // 1 root array + 500 objects + 2 leaves each
    await expect(page.locator("#metabar")).toContainText("1,501 nodes");
  });

  test("YAML, including anchors", async ({ page }) => {
    await open(page, files.yaml);
    await page.click("#expandBtn");
    const text = (await rowTexts(page)).join(" ");
    expect(text).toContain("staging.example.dev");
    expect(text).toContain("retries");
  });

  test("a YAML stream with two documents reads as an array", async ({ page }) => {
    await open(page, files.multiYaml);
    await page.click("#expandBtn");
    const text = (await rowTexts(page)).join(" ");
    expect(text).toContain("Service");
    expect(text).toContain("Deployment");
  });

  test("XML: attributes, entities, CDATA, repeated elements", async ({ page }) => {
    await open(page, files.xml);
    // two <book> elements collapse into one array, previewed as two objects
    const collapsed = (await rowTexts(page)).find((t) => t.includes("book:")) ?? "";
    expect(collapsed).toContain("{…}, {…}");
    await page.click("#expandBtn");
    await expect(page.locator(".row").filter({ hasText: "title:" }).first()).toBeVisible();
    const text = (await rowTexts(page)).join(" ");
    expect(text).toContain("@kind");
    expect(text).toContain("Dune & Sons");
    expect(text).toContain("ABC");
    expect(text).toContain("keeps   whitespace");
    expect(text).not.toContain("a comment");
    expect(text).not.toContain("instruction");
  });

  test("a scalar document, and one 45 levels deep", async ({ page }) => {
    await open(page, files.scalar);
    expect((await rowTexts(page)).join(" ")).toContain("42");
    await open(page, files.deep);
    await expect(page.locator("#metabar")).toContainText("depth 46");
  });
});

test.describe("encoding", () => {
  test("a UTF-8 BOM is dropped", async ({ page }) => {
    await open(page, files.bom);
    expect((await rowTexts(page)).join(" ")).toContain("stripped");
  });

  test("UTF-16, both byte orders", async ({ page }) => {
    for (const f of [files.utf16le, files.utf16be]) {
      await open(page, f);
      expect((await rowTexts(page)).join(" ")).toContain("a");
    }
  });
});

test.describe("format detection", () => {
  test(".txt holding JSON is sniffed from its content", async ({ page }) => {
    await open(page, files.txtJson);
    expect((await rowTexts(page)).join(" ")).toContain("world");
  });

  test("no extension at all falls back to YAML", async ({ page }) => {
    await open(page, files.noExt);
    expect((await rowTexts(page)).join(" ")).toContain("api");
  });

  test(".svg is read as XML", async ({ page }) => {
    await open(page, files.svg);
    expect((await rowTexts(page)).join(" ")).toContain("@width");
  });
});

test.describe("parse failures point at the line", () => {
  const cases = [
    { name: "JSON", file: files.badJson, line: 5, marked: "," },
    { name: "YAML", file: files.badYaml, line: 4, marked: null },
    { name: "XML", file: files.badXml, line: 5, marked: null },
    { name: "NDJSON", file: files.badNdjson, line: 3, marked: null },
  ];

  for (const c of cases) {
    test(`${c.name} names line ${c.line} and quotes the source`, async ({ page }) => {
      const r = await openBroken(page, c.file);
      expect(r.where).toContain(`line ${c.line},`);
      expect(r.message.length).toBeGreaterThan(0);
      expect(r.message).not.toContain("\n");
      await expect(page.locator("#dropErrExcerpt")).toBeVisible();
      expect(await page.locator("#dropErrExcerpt .errNo").count()).toBeGreaterThanOrEqual(2);
      expect(r.marked).not.toBeNull();
      if (c.marked) expect(r.marked).toBe(c.marked);
    });
  }

  test("a minified document is quoted in a window, not whole", async ({ page }) => {
    const r = await openBroken(page, files.minified);
    expect(r.where).toContain("line 1,");
    expect(r.excerpt.length).toBeLessThan(220);
    expect(r.excerpt).toContain("…");
    expect(r.marked).toBe(",");
  });

  test("an empty document is an error, not an empty tree", async ({ page }) => {
    const r = await openBroken(page, files.empty);
    expect(r.message.length).toBeGreaterThan(0);
  });

  test("a failed load keeps the document already open", async ({ page }) => {
    await open(page, files.sample);
    const before = await page.locator("#metabar").textContent();
    await page.setInputFiles("#file", files.badJson);
    await expect(page.locator("#toast")).toHaveClass(/on/);
    expect(await page.locator("#metabar").textContent()).toBe(before);
    expect(await page.locator(".row").count()).toBeGreaterThan(0);
    await expect(page.locator("#empty")).toBeHidden();
  });
});

test.describe("escaping", () => {
  test("markup in keys and values is text, never elements", async ({ page }) => {
    await open(page, files.xss);
    await page.click("#expandBtn");
    expect(await page.locator("#rows script").count()).toBe(0);
    expect(await page.locator("#rows img").count()).toBe(0);
    const text = (await rowTexts(page)).join(" ");
    expect(text).toContain("<script>alert(1)</script>");
    expect(text).toContain("<img src=x onerror=alert(2)>");
    expect(text).toContain("a&b");
  });

  test("searching for markup characters injects nothing either", async ({ page }) => {
    await open(page, files.xss);
    await page.click("#expandBtn");
    for (const needle of ["<", "&", '"', "script", "onerror"]) {
      await page.fill("#q", needle);
      await page.waitForTimeout(500);
      expect(await page.locator("#rows script").count()).toBe(0);
      expect(await page.locator("#rows img").count()).toBe(0);
    }
  });
});
