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
  /** Part of a picture (fractions of its width and height) enlarged onto a 1024 px white square, as a PNG. */
  crop(pictureDataUrl: string, box: Box): Promise<Buffer>;
  /** Where each separate drawing on a board sits, in reading order. Told apart by the blank space between them. */
  find(pictureDataUrl: string): Promise<Box[]>;
  /** A board of those drawings in a five column grid, numbered from 1 here, so a number is always one known box. */
  numbered(pictureDataUrl: string, boxes: Box[]): Promise<Buffer>;
  close(): Promise<void>;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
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

const CROP_IN_PAGE = `async ([src, box]) => {
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("picture did not load")); img.src = src; });
  const c = document.createElement("canvas"); c.width = c.height = ${SIZE};
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, ${SIZE}, ${SIZE});
  const x = box.left * img.naturalWidth, y = box.top * img.naturalHeight;
  const w = (box.right - box.left) * img.naturalWidth, h = (box.bottom - box.top) * img.naturalHeight;
  const scale = ${SIZE} * 0.86 / Math.max(w, h);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, x, y, w, h, (${SIZE} - w * scale) / 2, (${SIZE} - h * scale) / 2, w * scale, h * scale);
  return c.toDataURL("image/png");
}`;

// Ink within a small distance of other ink is one drawing. The distance is not fixed: the one whose count of drawings holds
// over the most distances is taken, since a board's gaps between cells are far wider than the gaps within one.
const FIND_IN_PAGE = `async (src) => {
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("picture did not load")); img.src = src; });
  const W = 512, H = Math.max(1, Math.round(512 * img.naturalHeight / img.naturalWidth));
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.drawImage(img, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const back = [d[0], d[1], d[2]];
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = Math.max(Math.abs(d[4 * i] - back[0]), Math.abs(d[4 * i + 1] - back[1]), Math.abs(d[4 * i + 2] - back[2])) > 48 ? 1 : 0;
  const sum = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) sum[(y + 1) * (W + 1) + x + 1] = ink[y * W + x] + sum[y * (W + 1) + x + 1] + sum[(y + 1) * (W + 1) + x] - sum[y * (W + 1) + x];
  const within = (r) => {
    const near = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      near[y * W + x] = sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0] > 0 ? 1 : 0;
    }
    const seen = new Uint8Array(W * H), found = [], stack = [];
    for (let start = 0; start < W * H; start++) {
      if (!near[start] || seen[start]) continue;
      seen[start] = 1; stack.push(start);
      let l = W, t = H, rt = -1, b = -1;
      while (stack.length) {
        const i = stack.pop(), x = i % W, y = (i - x) / W;
        if (ink[i]) { if (x < l) l = x; if (x > rt) rt = x; if (y < t) t = y; if (y > b) b = y; }
        for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) if (j >= 0 && near[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
      // Specks and stray numerals are far smaller than any drawing.
      if (rt >= 0 && Math.max(rt - l, b - t) >= W * 0.045) found.push({ l, t, r: rt + 1, b: b + 1 });
    }
    return found;
  };
  const tries = [];
  for (let r = 2; r <= 18; r++) tries.push(within(r));
  const held = new Map();
  for (const t of tries) if (t.length >= 8 && t.length <= 24) held.set(t.length, (held.get(t.length) || 0) + 1);
  let count = 0, best = 1;
  for (const [n, times] of held) if (times > best || (times === best && n > count)) { count = n; best = times; }
  if (!count) return [];
  const found = tries.find((t) => t.length === count);
  // Reading order: rows first, a drawing belonging to a row while its middle is inside it.
  found.sort((a, b) => (a.t + a.b) - (b.t + b.b));
  const rows = [];
  for (const box of found) {
    const row = rows[rows.length - 1];
    if (row && (box.t + box.b) / 2 < row.bottom) { row.boxes.push(box); row.bottom = Math.max(row.bottom, box.b); }
    else rows.push({ bottom: box.b, boxes: [box] });
  }
  const pad = 3;
  return rows.flatMap((row) => row.boxes.sort((a, b) => a.l - b.l)).map((x) => ({ left: Math.max(0, x.l - pad) / W, top: Math.max(0, x.t - pad) / H, right: Math.min(W, x.r + pad) / W, bottom: Math.min(H, x.b + pad) / H }));
}`;

const NUMBERED_IN_PAGE = `async ([src, boxes]) => {
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("picture did not load")); img.src = src; });
  const columns = 5, cell = 400, label = 56, rows = Math.ceil(boxes.length / columns);
  const c = document.createElement("canvas"); c.width = columns * cell; c.height = rows * (cell + label);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.textAlign = "center"; g.textBaseline = "middle"; g.font = "bold 40px sans-serif";
  boxes.forEach((box, i) => {
    const left = (i % columns) * cell, top = Math.floor(i / columns) * (cell + label);
    const x = box.left * img.naturalWidth, y = box.top * img.naturalHeight;
    const w = (box.right - box.left) * img.naturalWidth, h = (box.bottom - box.top) * img.naturalHeight;
    const scale = cell * 0.82 / Math.max(w, h);
    g.drawImage(img, x, y, w, h, left + (cell - w * scale) / 2, top + (cell - h * scale) / 2, w * scale, h * scale);
    g.fillStyle = "#555"; g.fillText(String(i + 1), left + cell / 2, top + cell + label / 2 - 8);
  });
  return c.toDataURL("image/png");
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
    crop: (source, box) => inPage("", async (p) => Buffer.from(String(await p.evaluate(`(${CROP_IN_PAGE})(${JSON.stringify([source, box])})`)).split(",")[1], "base64")),
    find: (source) => inPage("", (p) => p.evaluate(`(${FIND_IN_PAGE})(${JSON.stringify(source)})`)),
    numbered: (source, boxes) => inPage("", async (p) => Buffer.from(String(await p.evaluate(`(${NUMBERED_IN_PAGE})(${JSON.stringify([source, boxes])})`)).split(",")[1], "base64")),
    async close() {
      try {
        await browser.close();
      } catch {
        // already gone
      }
    },
  };
}
