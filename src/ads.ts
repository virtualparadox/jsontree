/**
 * Ad slots.
 *
 * Two rules that keep this from ruining the tool:
 *   1. The slot is reserved at its final size before anything loads, so the
 *      layout never jumps under the user's cursor.
 *   2. It never sits over the tree. One box, in the right rail. That's it.
 *      (The second slot went away with the landing page.)
 *
 * Networks that suit a developer tool (no consent banner, no personal data,
 * no auction latency): EthicalAds, Carbon Ads, or a direct sponsor. Wire one
 * up in `mountAds` below. Anything that needs consent belongs behind a CMP,
 * and behind the promise in the header, which says we store nothing.
 *
 * Before any of this can work, widen the CSP in public/_headers. It allows
 * `script-src 'self'` and nothing else, so every line below is dead on arrival
 * until the host is named there. The browser will say so in the console, but
 * only if you happen to have it open, which is why it is written here as well:
 *
 *   ethical  script-src + https://media.ethicalads.io
 *            img-src, connect-src + https://media.ethicalads.io
 *   carbon   script-src + https://cdn.carbonads.com https://srv.carbonads.net
 *            img-src + https://cdn.carbonads.com https://srv.carbonads.net
 */

export type SlotName = "rail";

const PROVIDER: "none" | "ethical" | "carbon" | "custom" = "none";

export function mountAds(): void {
  const slots = document.querySelectorAll<HTMLElement>("[data-slot]");
  slots.forEach((el) => {
    // With no network wired up there is nothing to reserve space for, and an
    // empty box in the rail reads as a broken image. The slot comes back on
    // its own as soon as PROVIDER names something.
    el.hidden = PROVIDER === "none";
    switch (PROVIDER) {
      case "ethical":
        mountEthical(el);
        break;
      case "carbon":
        mountCarbon(el);
        break;
      case "custom":
        // Drop your own creative in here, then: el.classList.add("filled");
        break;
      default:
        break;
    }
  });
}

function mountEthical(el: HTMLElement): void {
  // https://www.ethicalads.io/ : publisher id goes in data-ea-publisher
  const box = document.createElement("div");
  box.dataset.eaPublisher = "REPLACE_ME";
  box.dataset.eaType = "image";
  box.className = "horizontal";
  el.appendChild(box);
  loadOnce("https://media.ethicalads.io/media/client/ethicalads.min.js");
  el.classList.add("filled");
}

function mountCarbon(el: HTMLElement): void {
  // https://www.carbonads.net/
  const s = document.createElement("script");
  s.async = true;
  s.id = "_carbonads_js";
  s.src = "//cdn.carbonads.com/carbon.js?serve=REPLACE_ME&placement=REPLACE_ME";
  el.appendChild(s);
  el.classList.add("filled");
}

const loaded = new Set<string>();
function loadOnce(src: string): void {
  if (loaded.has(src)) return;
  loaded.add(src);
  const s = document.createElement("script");
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}
