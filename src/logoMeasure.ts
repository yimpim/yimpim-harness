/**
 * Two things about a rebuilt logo that are measured, not judged: how closely its SVG matches the approved picture, and
 * where its symbol is, so an icon can be cut out of it. Both are drawn in the browser.
 */
export interface LogoMeasure {
  /** The SVG as a 1024 px square PNG on white. */
  render(svg: string): Promise<Buffer>;
  /** Of the pixels either picture draws on, the percentage that agree in colour. */
  match(referenceDataUrl: string, svg: string): Promise<number>;
  /** The drawing reduced to its group with id="symbol" (and its definitions), or null when it has none. */
  symbolOnly(svg: string): Promise<string | null>;
  close(): Promise<void>;
}

const SIZE = 1024;
const withNs = (svg: string) => (/<svg[^>]*\sxmlns\s*=/i.test(svg) ? svg : svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"'));
const svgUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(withNs(svg), "utf-8").toString("base64")}`;
const GUARD = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;

const MATCH_IN_PAGE = `async ([a, b]) => {
  const pixels = async (src) => {
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("picture did not load")); img.src = src; });
    const c = document.createElement("canvas"); c.width = c.height = ${SIZE};
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, ${SIZE}, ${SIZE});
    g.drawImage(img, 0, 0, ${SIZE}, ${SIZE});
    return g.getImageData(0, 0, ${SIZE}, ${SIZE}).data;
  };
  const [x, y] = await Promise.all([pixels(a), pixels(b)]);
  const drawn = (d, i) => Math.min(d[i], d[i + 1], d[i + 2]) < 232;
  let either = 0, differ = 0;
  for (let i = 0; i < x.length; i += 4) {
    if (!drawn(x, i) && !drawn(y, i)) continue;
    either++;
    if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > 56) differ++;
  }
  return either === 0 ? 0 : 100 * (1 - differ / either);
}`;

const SYMBOL_IN_PAGE = `() => {
  const svg = document.querySelector("svg");
  const symbol = svg && svg.querySelector("#symbol");
  if (!symbol) return null;
  const view = svg.viewBox.baseVal;
  svg.setAttribute("width", view.width); svg.setAttribute("height", view.height);
  const outer = svg.getBoundingClientRect(), r = symbol.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const keep = (el) => el === symbol || symbol.contains(el) || el.contains(symbol) || el.closest("defs") || el.tagName.toLowerCase() === "defs";
  for (const el of Array.from(svg.querySelectorAll("*"))) if (!keep(el)) el.remove();
  const side = Math.max(r.width, r.height) * 1.12;
  const x = view.x + (r.left - outer.left) + r.width / 2 - side / 2;
  const y = view.y + (r.top - outer.top) + r.height / 2 - side / 2;
  svg.setAttribute("viewBox", [x, y, side, side].map((n) => Math.round(n * 100) / 100).join(" "));
  svg.removeAttribute("width"); svg.removeAttribute("height");
  return svg.outerHTML;
}`;

/** null when there is no browser; the logo is then not measured, and the caller says so. */
export async function openLogoMeasure(): Promise<LogoMeasure | null> {
  let browser: any;
  try {
    const mod: any = await import("playwright");
    browser = await mod.chromium.launch({ headless: true });
  } catch {
    return null;
  }
  const inPage = async <T>(body: string, f: (page: any) => Promise<T>): Promise<T> => {
    const context = await browser.newContext({ viewport: { width: SIZE, height: SIZE } });
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html><html><head>${GUARD}</head><body style="margin:0;background:#fff">${body}</body></html>`, { waitUntil: "load" });
      return await f(page);
    } finally {
      await context.close();
    }
  };
  return {
    render: (svg) => inPage(`<img src="${svgUrl(svg)}" style="display:block;width:${SIZE}px;height:${SIZE}px;object-fit:contain">`, (p) => p.screenshot({ type: "png" })),
    match: (reference, svg) => inPage("", (p) => p.evaluate(`(${MATCH_IN_PAGE})(${JSON.stringify([reference, svgUrl(svg)])})`)),
    // Inline, so its shapes can be measured. Only ever given an SVG the sanitiser has rebuilt.
    symbolOnly: (svg) => inPage(withNs(svg), (p) => p.evaluate(`(${SYMBOL_IN_PAGE})()`)),
    async close() {
      try {
        await browser.close();
      } catch {
        // already gone
      }
    },
  };
}
