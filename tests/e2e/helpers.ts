import { expect, type Page } from "@playwright/test";

/** A clean slate: no stored preferences, no document. */
export async function fresh(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator("#empty")).toBeVisible();
}

/**
 * Opens a document and waits for the tree to take over from the empty card.
 *
 * The file name is what we wait on. Waiting for the card to go and a row to
 * appear only works the first time: open a second document and both are
 * already true of the first one, so the test would run on the old tree. That
 * is what it did, and under eight parallel workers WebKit was slow enough for
 * it to show.
 */
export async function open(page: Page, file: string): Promise<void> {
  const name = file.split("/").pop() ?? file;
  await page.setInputFiles("#file", file);
  await expect(page.locator("#metabar")).toContainText(name, { timeout: 30_000 });
  await expect(page.locator("#empty")).toBeHidden({ timeout: 30_000 });
  await expect(page.locator(".row").first()).toBeVisible();
}

/** Opens a document that is expected to fail, and returns what the box says. */
export async function openBroken(
  page: Page,
  file: string,
): Promise<{ message: string; where: string; excerpt: string; marked: string | null }> {
  await page.setInputFiles("#file", file);
  await expect(page.locator("#dropErr")).toBeVisible({ timeout: 30_000 });
  return {
    message: (await page.locator("#dropErrMsg").textContent()) ?? "",
    where: (await page.locator("#dropErrWhere").textContent()) ?? "",
    excerpt: (await page.locator("#dropErrExcerpt").textContent()) ?? "",
    marked: await page
      .locator("#dropErrExcerpt b")
      .textContent()
      .catch(() => null),
  };
}

/** Row text without the type ledger, which is an annotation rather than data. */
export function rowTexts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".row")].map((r) => {
      const clone = r.cloneNode(true) as HTMLElement;
      clone.querySelector(".ty")?.remove();
      return (clone.textContent ?? "").trim();
    }),
  );
}

export function rowCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const t = document.getElementById("statusRows")?.textContent ?? "0";
    return Number(t.replace(/[^\d]/g, "")) || 0;
  });
}

/** Search options are sticky toggles; the last enabled scope refuses to go off. */
export async function setSearch(
  page: Page,
  opts: { keys?: boolean; values?: boolean; regex?: boolean; caseSens?: boolean },
): Promise<void> {
  const press = async (id: string, want: boolean): Promise<void> => {
    const on = (await page.locator(id).getAttribute("aria-pressed")) === "true";
    if (on !== want) await page.click(id);
  };
  // turn the wanted scope on before turning the other off, or the guard bites
  if (opts.keys === true) await press("#optKey", true);
  if (opts.values === true) await press("#optVal", true);
  if (opts.keys === false) await press("#optKey", false);
  if (opts.values === false) await press("#optVal", false);
  if (opts.regex !== undefined) await press("#optRe", opts.regex);
  if (opts.caseSens !== undefined) await press("#optCase", opts.caseSens);
}

/** Types a term and waits out the 220 ms debounce plus the worker round trip. */
export async function search(page: Page, term: string): Promise<string> {
  await page.fill("#q", term);
  await page.waitForTimeout(700);
  return ((await page.locator("#hitcount").textContent()) ?? "").trim();
}
