import { expect, test, type Page } from "@playwright/test";
import { files } from "./fixtures";
import { fresh, open } from "./helpers";

test.beforeEach(async ({ page }) => fresh(page));

/**
 * The clipboard, without the clipboard.
 *
 * Reading it back needs permissions that only Chromium grants in a test run,
 * and what is worth checking here is what the app hands over, not whether the
 * browser stores it. So both write paths are captured instead: writeText, and
 * the ClipboardItem one that exists because WebKit will not write after an
 * await.
 */
async function catchCopies(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    navigator.clipboard.writeText = async (t: string): Promise<void> => {
      w.__copied.push(t);
    };
    (navigator.clipboard as unknown as { write: (i: ClipboardItem[]) => Promise<void> }).write =
      async (items: ClipboardItem[]): Promise<void> => {
        for (const it of items) w.__copied.push(await (await it.getType("text/plain")).text());
      };
  });
  await page.reload();
}

const copied = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);

/**
 * A document with one branch open and one shut, which is the case worth
 * sharing: bulk.json is a root holding a 400 element array, and collapse-all
 * leaves the root open and the array closed.
 */
async function viewWithOneClosedBranch(page: Page): Promise<void> {
  await open(page, files.bulk);
  await page.click("#collapseBtn");
  await expect(page.locator(".row", { hasText: "rows:" }).first()).toBeVisible();
  await page.waitForTimeout(200);
}

/**
 * Follows a share link and waits for the view to be the one on screen.
 *
 * The tab is already showing the document the link was made from, and going to
 * a link that differs only in its fragment does not reload anything: the app
 * hears a hashchange and swaps the document out a moment later. Waiting for
 * rows would therefore pass on the rows that are already there.
 */
async function openLink(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await expect(page.locator("#metabar")).toContainText("Shared view");
  await expect(page.locator(".row").first()).toBeVisible();
}

/** Shares whatever is on screen and returns the link. */
async function shareLink(page: Page): Promise<string> {
  await page.click("#shareBtn");
  await expect(page.locator("#shareBox")).toBeVisible();
  await page.click("#shareCopy");
  // A dialog fires its close event in a queued task rather than during the
  // click, so the copy lands a beat later than the click resolves.
  await expect.poll(async () => (await copied(page)).length).toBeGreaterThan(0);
  const [link] = await copied(page);
  expect(link).toContain("#v=");
  return link;
}

test.describe("sharing a view", () => {
  test("the link carries what is open and nothing else", async ({ page }) => {
    await catchCopies(page);
    await viewWithOneClosedBranch(page);
    const link = await shareLink(page);

    // The data is in there, but as compressed bytes: nothing that records a
    // URL, and nobody glancing at one, reads a key name out of it.
    expect(link).not.toContain("read_");

    await openLink(page, link);
    // Retrying assertions, not a snapshot of innerText: the rows arrive one
    // worker round trip after the document does, and the previous frame is
    // deliberately held on screen until they land.
    await expect(page.locator("#rows")).toContainText("not shared");
    // the peek came along, the 400 records did not
    await expect(page.locator("#rows")).toContainText("{…}");
    await expect(page.locator("#rows")).not.toContainText("read_399");
    await expect(page.locator("#rows")).not.toContainText("sequenced on the second run");
  });

  test("a closed branch keeps its type and count, and cannot be opened", async ({ page }) => {
    await catchCopies(page);
    await viewWithOneClosedBranch(page);
    await openLink(page, await shareLink(page));

    const sealed = page.locator(".row", { hasText: "rows:" }).first();
    await expect(sealed.locator(".sealTag")).toHaveText("not shared");
    // it still says how much is behind it, which is the honest thing to say
    await expect(sealed.locator(".ty")).toHaveText("array 400");

    const before = await page.locator(".row").count();
    await sealed.locator(".tw").click();
    await page.waitForTimeout(300);
    expect(await page.locator(".row").count()).toBe(before);
  });

  test("a clipped value arrives clipped, and still reports its real length", async ({ page }) => {
    await catchCopies(page);
    // search.json holds a 5,000 character sequence, shown clipped at 400
    await open(page, files.search);
    await openLink(page, await shareLink(page));

    const seq = page.locator(".row", { hasText: "seq:" }).first();
    // the ledger counts the characters there were, not the ones that travelled
    await expect(seq.locator(".ty")).toHaveText("string 5,000");
    const shown = (await seq.locator(".v-string").textContent()) ?? "";
    expect(shown.length).toBeLessThan(460);
    expect(shown).toContain("…");
  });

  test("an empty container is not a withheld one", async ({ page }) => {
    await catchCopies(page);
    // sample.json holds an empty object and an empty array
    await open(page, files.sample);
    await page.click("#collapseBtn");
    await openLink(page, await shareLink(page));
    const empties = page.locator(".row", { hasText: "empty_arr:" }).first();
    await expect(empties.locator(".ty")).toHaveText("array 0");
    await expect(empties.locator(".sealTag")).toHaveCount(0);
  });

  test("the status bar says it is a shared view, and how much is missing", async ({ page }) => {
    await catchCopies(page);
    await viewWithOneClosedBranch(page);
    await openLink(page, await shareLink(page));
    await expect(page.locator("#metabar")).toContainText("Shared view");
    await expect(page.locator("#metabar")).toContainText("1 branch not shared");
  });

  test("too much open means no link, and it says what to do instead", async ({ page }) => {
    // the demo is 40,000 records, and it opens two levels deep: well past
    // anything that belongs in a URL
    await page.click("#demoBtn");
    await expect(page.locator(".row").first()).toBeVisible();
    await page.waitForTimeout(600);

    await page.click("#shareBtn");
    await expect(page.locator("#shareWhat")).toContainText("Too long for a link");
    await expect(page.locator("#shareWhat")).toContainText("Save subtree");
    await expect(page.locator("#shareCopy")).toBeHidden();
    await expect(page.locator("#sharePeek")).toBeHidden();
  });

  test("a damaged link is refused rather than half opened", async ({ page }) => {
    await page.goto("/#v=this-is-not-a-view");
    await expect(page.locator("#toast")).toContainText("damaged");
    await expect(page.locator("#empty")).toBeVisible();
    expect(await page.locator(".row").count()).toBe(0);
  });

  test("reset takes the view out of the address bar with it", async ({ page }) => {
    await catchCopies(page);
    await viewWithOneClosedBranch(page);
    await openLink(page, await shareLink(page));

    await page.click("#resetBtn");
    await page.locator("#ask .btn.danger").click();
    await expect(page.locator("#empty")).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe("");
  });

  test("share is offered only once there is something to share", async ({ page }) => {
    await expect(page.locator("#shareBtn")).toBeDisabled();
    await open(page, files.sample);
    await expect(page.locator("#shareBtn")).toBeEnabled();
  });
});

test.describe("copy value", () => {
  test("copies the whole subtree, not the excerpt the panel shows", async ({ page }) => {
    await catchCopies(page);
    await open(page, files.bulk);
    await page.click("#collapseBtn");
    await page.locator(".row", { hasText: "rows:" }).first().click();
    await expect(page.locator("#railPreview")).toContainText("…");

    // what the panel is showing is clipped, and used to be what got copied
    const shown = (await page.locator("#railPreview").textContent()) ?? "";
    expect(shown.trimEnd().endsWith("…")).toBe(true);

    await page.click("#cpVal");
    await expect(page.locator("#toast")).toContainText("Copied");
    const [text] = await copied(page);
    expect(text.length).toBeGreaterThan(shown.length);
    expect(text).not.toContain("…");
    expect(() => JSON.parse(text)).not.toThrow();
  });

  test("a scalar copies as itself, without JSON quotes around it", async ({ page }) => {
    await catchCopies(page);
    await open(page, files.search);
    await page.locator(".row", { hasText: "alpha:" }).first().click();
    await page.waitForTimeout(300);
    await page.click("#cpVal");
    await expect(page.locator("#toast")).toContainText("Copied");
    expect((await copied(page))[0]).toBe("beta");
  });
});

// The educational case: a link that says "look at this row". It is not the
// selection, because the reader has to be able to click around without losing
// what they were sent to look at.
test.describe("pointing at a row", () => {
  /** Opens bulk.json, points at a named row, shares, and follows the link. */
  async function pointAt(page: Page, key: string): Promise<void> {
    await catchCopies(page);
    await open(page, files.bulk);
    await page.click("#collapseBtn");
    await page
      .locator(".row", { hasText: `${key}:` })
      .first()
      .click();
    await expect(page.locator("#railPathText")).toContainText(key);
    await openLink(page, await shareLink(page));
  }

  test("the row the sender selected arrives marked, and the panel opens on it", async ({
    page,
  }) => {
    await pointAt(page, "rows");
    await expect(page.locator(".row.pointed")).toHaveCount(1);
    await expect(page.locator(".row.pointed .pointTag")).toHaveText("look here");
    await expect(page.locator(".row.pointed")).toContainText("rows:");
    // and it is the selection to begin with, so the panel is already on it
    await expect(page.locator("#railPathText")).toContainText("rows");
  });

  test("it stays put while the reader looks around", async ({ page }) => {
    await pointAt(page, "rows");
    await page.locator(".row", { hasText: "root:" }).first().click();
    await page.mouse.move(300, 200);
    await page.waitForTimeout(200);
    // the selection moved, the pointer did not
    await expect(page.locator(".row.sel")).toContainText("root:");
    await expect(page.locator(".row.pointed")).toHaveCount(1);
    await expect(page.locator(".row.pointed")).toContainText("rows:");
  });

  test("and it can be waved away", async ({ page }) => {
    await pointAt(page, "rows");
    await page.locator(".pointTag").click();
    await expect(page.locator(".row.pointed")).toHaveCount(0);
  });

  test("with nothing selected, nothing is pointed at", async ({ page }) => {
    await catchCopies(page);
    await open(page, files.bulk);
    await page.click("#collapseBtn");
    await page.click("#shareBtn");
    await expect(page.locator("#shareWhat")).toContainText("Select a row first");
    await page.click("#shareCopy");
    await expect.poll(async () => (await copied(page)).length).toBeGreaterThan(0);
    await openLink(page, (await copied(page))[0]);
    await expect(page.locator(".row.pointed")).toHaveCount(0);
  });
});

test.describe("where the share button lives", () => {
  test("it is in the toolbar, not tucked into the status bar", async ({ page }) => {
    await open(page, files.sample);
    const where = await page.evaluate(() => {
      const btn = document.getElementById("shareBtn")!;
      return {
        inToolbar: btn.closest(".toolbar") !== null,
        inStatusBar: btn.closest(".statusbar") !== null,
        // and above the fold: the toolbar sits under the header
        y: Math.round(btn.getBoundingClientRect().y),
        height: window.innerHeight,
      };
    });
    expect(where.inToolbar).toBe(true);
    expect(where.inStatusBar).toBe(false);
    expect(where.y).toBeLessThan(where.height / 4);
  });

  test("it survives the widths that drop the other view controls", async ({ page }) => {
    await open(page, files.sample);
    for (const width of [1440, 1024, 900, 480, 390]) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForTimeout(120);
      await expect(page.locator("#shareBtn")).toBeVisible();
      // and never at the cost of the page itself
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `page scrolls sideways at ${width}`).toBeLessThanOrEqual(1);
    }
  });
});
