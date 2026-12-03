import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BANK_DIR, HISTORY_FILE, MAX_SKELETON_BYTES, PIN_FILE, briefLines, fontKind, kitCss, loadBank, lookForSeed, masterSection, patternFiles, pinFiles, pinOf, readPin, readRecent, recordLook, selectLook, skeletonProblems, slotsFor, suitsSerif, type Bank, type Look } from "../src/uiBank.js";
import { checkPin } from "../src/uiBankCheck.js";
import { allPairings, allProducts } from "../src/uiData.js";
import { contrast, deltaE2000, hexToOklch } from "../src/colorlib.js";
import { colourDefaultHit } from "../src/designDefaults.js";
import { ensureDesignSystem, pinnedTokensCss } from "../src/uiDesign.js";

const tmp = (p = "bank-"): string => fs.mkdtempSync(path.join(os.tmpdir(), p));
// Reviews in these tests must never write to the real log next to the global config.
process.env.YIMPIM_UI_PIN_LOG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pinlog-")), "ui-pin-checks.jsonl");
const bank = loadBank();
const pairs = allPairings();
const headingOf = (l: Look): string => pairs.find((p) => p.id === l.pairing)!.heading;

// ---------------------------------------------------------------------------------------------------------------- the data

describe("the bank's data", () => {
  test("loads whole: 153 patterns and 15 palettes, nothing dropped, every slot present", () => {
    assert.equal(bank.dropped.length, 0, bank.dropped.join(", "));
    assert.equal(bank.patterns.length, 153);
    assert.equal(bank.palettes.length, 15);
    const slots = new Set(bank.patterns.map((p) => p.slot));
    for (const s of ["nav", "hero", "proof", "features", "pricing", "cta", "faq", "footer", "table", "shell", "overlay", "drawer", "dashboard", "form", "game", "portfolio", "content"]) assert.ok(slots.has(s), s);
    assert.equal(bank.kinds.length, 11);
    assert.ok(Object.keys(bank.productKinds).length >= 190);
  });

  test("ids are unique, products exist, and every skeleton passes the rules and fits the cap", () => {
    const products = new Set(allProducts().map((p) => p.id));
    const ids = new Set<string>();
    for (const c of bank.patterns) {
      assert.ok(!ids.has(c.id), `duplicate ${c.id}`);
      ids.add(c.id);
      assert.ok(c.kinds.length >= 1 && c.kinds.every((k) => bank.kinds.some((d) => d.id === k)), `${c.id}: kinds ${c.kinds}`);
      const f = patternFiles(bank, c.id)!;
      assert.deepEqual(skeletonProblems(f.html, f.css), [], c.id);
      assert.ok(Buffer.byteLength(f.html) + Buffer.byteLength(f.css) <= MAX_SKELETON_BYTES, c.id);
      assert.ok(c.recipe.length >= 60 && c.evidence.length >= 1, c.id);
    }
    for (const id of products) assert.ok(bank.productKinds[id]?.length >= 1 && bank.productKinds[id]!.length <= 2 && bank.productKinds[id]!.every((k) => bank.kinds.some((d) => d.id === k)), `product ${id} has no kinds`);
    for (const id of Object.keys(bank.productKinds)) assert.ok(products.has(id), `kinds for an unknown product ${id}`);
    assert.ok(kitCss(bank).includes(".k-btn"));
  });

  test("no skeleton can load anything, run anything or reach outside the page", () => {
    for (const c of bank.patterns) {
      const f = patternFiles(bank, c.id)!;
      const all = f.html + f.css;
      assert.ok(!/<script|<iframe|<img|<link|<style|\son[a-z]+=|url\(|@import|https?:|javascript:/i.test(all), c.id);
    }
  });

  test("every palette passes the contrast, hairline and default-look gates, and no two are near-duplicates", () => {
    for (const p of bank.palettes) {
      const r = p.roles;
      assert.ok(contrast(r.text, r.bg) >= 12, `${p.id} ink`);
      assert.ok(contrast(r.muted, r.bg) >= 4.5, `${p.id} muted`);
      const hair = contrast(r.border, r.bg);
      assert.ok(hair >= 1.2 && hair <= 1.55, `${p.id} hairline ${hair}`);
      assert.ok(contrast(r.onAccent, r.accent) >= 4.5, `${p.id} text on accent`);
      if (!p.fillOnlyAccent) assert.ok(contrast(r.accent, r.bg) >= 3, `${p.id} accent on canvas`);
      const cv = hexToOklch(r.bg), av = hexToOklch(r.accent);
      assert.ok(!(cv.l > 0.9 && cv.c > 0.012 && cv.h >= 60 && cv.h <= 105), `${p.id} is a cream ground`);
      assert.ok(!(av.h >= 125 && av.h <= 175 && av.l < 0.6 && av.c > 0.05), `${p.id} is a forest green`);
      assert.equal(colourDefaultHit(r.accent, null, "white"), null, `${p.id}`);
      assert.equal(p.mode === "dark", cv.l < 0.4, `${p.id} mode`);
    }
    for (let i = 0; i < bank.palettes.length; i++) for (let j = i + 1; j < bank.palettes.length; j++) {
      const a = bank.palettes[i]!, b = bank.palettes[j]!;
      assert.ok(deltaE2000(a.roles.accent, b.roles.accent) > 8 || deltaE2000(a.roles.bg, b.roles.bg) > 8, `${a.id} and ${b.id}`);
    }
    assert.ok(bank.palettes.filter((p) => p.mode === "dark").length >= 6 && bank.palettes.filter((p) => p.mode === "light").length >= 6);
  });

  test("every section of every kind of look has at least two candidates, so the selector can never run dry", () => {
    const surfaces = ["web", "tablet", "mobile", "responsive"] as const;
    const SURFACE_OK: Record<string, string[]> = { web: ["web", "responsive"], tablet: ["tablet", "responsive", "web"], mobile: ["mobile", "responsive"], responsive: ["responsive", "web"] };
    for (const surface of surfaces) for (const model of ["saas", "licensed_tool", "general"] as const) for (const groups of [new Set<string>(), new Set(["software"]), new Set(["data", "software"]), new Set(["portfolio", "local_service"])]) {
      for (const slot of slotsFor(surface, model, groups)) {
        const n = bank.patterns.filter((c) => slot.from.includes(c.slot) && (SURFACE_OK[surface]!.includes(c.surface) || (slot.name === "drawer" && c.surface === "mobile" && surface !== "web")) && (c.models.includes(model) || c.models.includes("general")) && (!slot.need || slot.need(c))).length;
        assert.ok(n >= 2, `${surface}/${model}/${[...groups]}: ${slot.name} has ${n}`);
      }
    }
  });
});

describe("a damaged bank", () => {
  function copyBank(): string {
    const dir = tmp();
    fs.cpSync(BANK_DIR, dir, { recursive: true });
    return dir;
  }
  test("drops a pattern with a bad skeleton, a bad id or a bad palette, and keeps the rest", () => {
    const dir = copyBank();
    const first = bank.patterns[0]!.id;
    fs.appendFileSync(path.join(dir, "shells", `${first}.html`), `<script>alert(1)</script>`);
    const index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
    index.patterns[1].id = "BAD ID!";
    index.patterns[2].surface = "watch";
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(index));
    const pals = JSON.parse(fs.readFileSync(path.join(dir, "palettes.json"), "utf8"));
    pals.palettes[0].roles.accent = "red; background:url(x)";
    fs.writeFileSync(path.join(dir, "palettes.json"), JSON.stringify(pals));
    const b = loadBank(dir);
    assert.equal(b.patterns.length, 150);
    assert.equal(b.palettes.length, 14);
    assert.ok(b.dropped.length === 4, b.dropped.join(" | "));
    assert.ok(!b.patterns.some((p) => p.id === first));
    assert.ok(selectLook(b, { seed: "x" }), "a bank with a few dropped entries still works");
  });
  test("a skeleton edited after loading is refused when it is read", () => {
    const dir = copyBank();
    const b = loadBank(dir);
    fs.writeFileSync(path.join(dir, "shells", `${b.patterns[3]!.id}.css`), "body{background:url(http://evil.example/x)}");
    assert.ok(patternFiles(b, b.patterns[3]!.id), "read as it is: the loader's check is at load time");
    assert.ok(skeletonProblems("<p class=\"a\">x</p>", "body{background:url(http://evil.example/x)}").includes("url or external reference"));
    assert.equal(patternFiles(b, "../../etc/passwd"), null);
    assert.equal(patternFiles(b, "not-in-the-bank"), null);
  });
  test("a missing or unreadable bank is an empty one, never an error, and no look is chosen from it", () => {
    for (const dir of [path.join(os.tmpdir(), "no-such-bank-dir"), (() => { const d = tmp(); fs.writeFileSync(path.join(d, "index.json"), "{not json"); return d; })()]) {
      const b = loadBank(dir);
      assert.equal(b.patterns.length, 0);
      assert.equal(b.palettes.length, 0);
      assert.equal(selectLook(b, { seed: "x" }), null);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- the selector

describe("selecting a look", () => {
  test("the same seed and history give the same look; different seeds give different ones", () => {
    const a = selectLook(bank, { seed: "run|idea", productId: "saas-general", model: "saas" })!;
    const b = selectLook(bank, { seed: "run|idea", productId: "saas-general", model: "saas" })!;
    assert.deepEqual({ ...a, at: "" }, { ...b, at: "" });
    const palettes = new Set(Array.from({ length: 20 }, (_, i) => selectLook(bank, { seed: `s${i}`, productId: "saas-general", model: "saas" })!.palette));
    assert.ok(palettes.size >= 6, `${palettes.size} palettes in 20 looks`);
  });

  test("a look has a palette, a type pairing and unique sections that suit the surface and how the product earns money", () => {
    for (const model of ["saas", "licensed_tool", "general"] as const) for (const surface of ["web", "tablet", "mobile", "responsive"] as const) for (let i = 0; i < 6; i++) {
      const l = selectLook(bank, { seed: `${model}${surface}${i}`, productId: "saas-general", model, surface })!;
      assert.ok(bank.palettes.some((p) => p.id === l.palette) && pairs.some((p) => p.id === l.pairing));
      assert.equal(new Set(l.patterns).size, l.patterns.length);
      assert.ok(l.patterns.length >= 3 && l.patterns.length <= 9, `${l.patterns.length}`);
      for (const id of l.patterns) {
        const c = bank.patterns.find((x) => x.id === id)!;
        assert.ok(c.models.includes(model) || c.models.includes("general"), `${id} is not for ${model}`);
        const ok = { web: ["web", "responsive"], tablet: ["tablet", "responsive", "web"], mobile: ["mobile", "responsive"], responsive: ["responsive", "web", "mobile"] }[surface];
        assert.ok(ok.includes(c.surface) || (c.slot === "drawer" && c.surface === "mobile" && surface !== "web"), `${id} (${c.surface}) on ${surface}`);
      }
      if (model === "licensed_tool") assert.ok(l.patterns.some((id) => bank.patterns.find((c) => c.id === id)!.tags.includes("licence")), "a licensed tool gets its licence gate");
      if (surface === "responsive") assert.ok(l.patterns.some((id) => bank.patterns.find((c) => c.id === id)!.slot === "drawer"), "a responsive site gets a mobile menu");
    }
  });

  test("builds one after another rotate: no palette within three, no heading face within four, and every section combination differs", () => {
    for (const productId of ["saas-general", "analytics-dashboard", "portfolio-personal"]) {
      const recent: Look[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < 30; i++) {
        const l = selectLook(bank, { seed: `r${i}`, productId, model: "saas", recent })!;
        assert.ok(!recent.slice(0, 3).some((r) => r.palette === l.palette), `${productId} #${i}: palette ${l.palette} repeated within three`);
        assert.ok(!recent.slice(0, 4).some((r) => headingOf(r) === headingOf(l)), `${productId} #${i}: heading ${headingOf(l)} repeated within four`);
        const combo = l.patterns.join("|");
        assert.ok(!seen.has(combo), `${productId} #${i}: same sections as an earlier build`);
        seen.add(combo);
        recent.unshift(l);
      }
      assert.ok(new Set(recent.map((l) => l.palette)).size >= 10, `${productId}: ${new Set(recent.map((l) => l.palette)).size} palettes in 30`);
    }
  });

  test("serif: never offered for an ordinary product, and offered, not forced, where the domain suits editorial craft", () => {
    const share = (productId: string, domain = "") => {
      let serif = 0;
      const n = 200;
      for (let i = 0; i < n; i++) if (fontKind(headingOf(selectLook(bank, { seed: `s${i}`, productId, domain, model: "saas" })!)) === "serif") serif++;
      return serif / n;
    };
    assert.equal(share("saas-general"), 0);
    assert.equal(share("analytics-dashboard"), 0);
    assert.equal(share("portfolio-personal"), 0);
    for (const [id, domain] of [["magazine-blog", ""], ["photography-studio", ""], ["saas-general", "a literary magazine"]] as const) {
      const s = share(id, domain);
      assert.ok(s > 0.2 && s < 0.9, `${id} ${domain}: ${s}`);
    }
    assert.ok(suitsSerif("news-media-platform") && suitsSerif(null, "an essay journal") && !suitsSerif("saas-general", "invoicing for plumbers"));
    // serif-led patterns follow the same rule
    let serifPatterns = 0, total = 0;
    for (let i = 0; i < 200; i++) for (const id of selectLook(bank, { seed: `p${i}`, productId: "saas-general", model: "saas" })!.patterns) { total++; if (bank.patterns.find((c) => c.id === id)!.serif) serifPatterns++; }
    assert.ok(serifPatterns / total < 0.03, `${serifPatterns} of ${total}`);
  });

  test("the pairing's face kind is read from its name", () => {
    assert.equal(fontKind("Playfair Display"), "serif");
    assert.equal(fontKind("Source Sans 3"), "sans");
    assert.equal(fontKind("JetBrains Mono"), "mono");
    assert.equal(fontKind("Inter"), "sans");
  });
});

// ---------------------------------------------------------------------------------------------------------------- history

describe("remembering looks", () => {
  const look = (seed: string, palette = "cool-azure"): Look => ({ version: 1, seed, at: "2026-12-03T00:00:00.000Z", palette, pairing: "tech-startup", patterns: ["nav-sticky-hairline"], surface: "responsive", model: "saas", productId: null, allowSerif: false });
  test("round trip, newest first, capped, and bad lines are ignored", () => {
    const file = path.join(tmp(), HISTORY_FILE);
    assert.deepEqual(readRecent(file), []);
    for (let i = 0; i < 70; i++) recordLook(file, look(`s${i}`));
    fs.appendFileSync(file, "not json\n{\"version\":2}\n");
    const r = readRecent(file, 5);
    assert.deepEqual(r.map((l) => l.seed), ["s69", "s68", "s67", "s66", "s65"]);
    assert.equal(fs.readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("{\"version\":1")).length, 60, "the file keeps the last sixty");
    assert.equal(lookForSeed(file, "s69")?.seed, "s69");
    assert.equal(lookForSeed(file, "s3"), null, "forgotten past the cap");
  });
  test("a history that cannot be written does not stop a look being used", () => {
    assert.doesNotThrow(() => recordLook(path.join(tmp(), "a", "\u0000bad", "h.jsonl"), look("x")));
  });
});

// ---------------------------------------------------------------------------------------------------------------- the pin

describe("pinning a look into a project", () => {
  const l = selectLook(bank, { seed: "pin", productId: "saas-general", model: "saas" })!;
  const pin = pinOf(bank, l)!;
  test("a pin is read back as written, and one that was tampered with is refused", () => {
    const dir = tmp();
    for (const [rel, data] of Object.entries(pinFiles(bank, pin))) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    }
    const back = readPin(dir)!;
    assert.equal(back.palette.accent, pin.palette.accent);
    assert.deepEqual(back.patterns.map((p) => p.id), l.patterns);
    for (const bad of [(j: any) => (j.palette.accent = "red"), (j: any) => delete j.palette, (j: any) => (j.version = 2), (j: any) => (j.pairing = {})]) {
      const j = JSON.parse(fs.readFileSync(path.join(dir, PIN_FILE), "utf8"));
      bad(j);
      const d2 = tmp();
      fs.writeFileSync(path.join(d2, PIN_FILE), JSON.stringify(j));
      assert.equal(readPin(d2), null);
    }
    assert.equal(readPin(tmp()), null);
  });
  test("the files cover the pin, the kit, an index and each pattern, all safe and none outside the folder", () => {
    const files = pinFiles(bank, pin);
    assert.ok(PIN_FILE in files && "reference/_kit.css" in files && "reference/PATTERNS.md" in files);
    for (const id of l.patterns) assert.ok(`reference/${id}.html` in files && `reference/${id}.css` in files, id);
    for (const rel of Object.keys(files)) assert.ok(!rel.includes("..") && !path.isAbsolute(rel), rel);
    assert.match(files["reference/PATTERNS.md"]!, /adapt them|adapt/i);
    assert.match(files["reference/PATTERNS.md"]!, /data-pattern/);
  });
  test("the brief line is short and carries the palette, the type and the sections; MASTER's section is binding and has the table", () => {
    const b = briefLines(pin);
    assert.ok(b.length < 900, String(b.length));
    for (const hex of [pin.palette.bg, pin.palette.text, pin.palette.accent, pin.palette.border]) assert.ok(b.includes(hex));
    assert.ok(b.includes(pin.pairing.heading));
    for (const id of l.patterns) assert.ok(b.includes(id));
    const m = masterSection(bank, pin);
    assert.match(m, /^## Pinned look \(binding\)/);
    assert.match(m, /\| accent \| #[0-9a-f]{6} \|/);
    assert.ok(m.length < 3200, String(m.length));
  });
});

// ---------------------------------------------------------------------------------------------------------------- the static checks

function project(over: { css?: string; html?: string; tokens?: boolean; pin?: boolean } = {}): { dir: string; pin: ReturnType<typeof pinOf> } {
  const l = selectLook(bank, { seed: "check", productId: "saas-general", model: "saas" })!;
  const pin = pinOf(bank, l)!;
  const dir = tmp("proj-");
  fs.mkdirSync(path.join(dir, "design-system"), { recursive: true });
  if (over.pin !== false) fs.writeFileSync(path.join(dir, "design-system", PIN_FILE), pinFiles(bank, pin)[PIN_FILE]!);
  if (over.tokens !== false) fs.writeFileSync(path.join(dir, "design-system", "tokens.css"), `:root{--color-background:#ffffff}\n` + pinnedTokensCss(pin) + `:root{--font-heading:"${pin.pairing.heading}",system-ui,sans-serif;--font-body:"${pin.pairing.body}",system-ui,sans-serif}`);
  const marks = pin.patterns.slice(0, 3).map((p) => `<section data-pattern="${p.id}"><h2>x</h2></section>`).join("");
  fs.writeFileSync(path.join(dir, "styles.css"), over.css ?? `body{background:var(--bg);color:var(--text);font-family:var(--font-body)}h1,h2{font-family:var(--font-heading);color:var(--text)}a,.btn{color:var(--accent);border:1px solid var(--border)}.card{background:var(--surface);color:var(--muted);border:1px solid var(--border)}.b{background:var(--accent);color:var(--on-accent)}.c{border-color:var(--border);color:var(--muted)}`);
  fs.writeFileSync(path.join(dir, "index.html"), over.html ?? `<!doctype html><link rel="stylesheet" href="styles.css"><body>${marks}</body>`);
  return { dir, pin };
}
const failed = (r: ReturnType<typeof checkPin>): string[] => (r ?? []).filter((c) => !c.ok).map((c) => c.id);

describe("holding a build to its pin", () => {
  test("a project with no pin is not held to one", () => assert.equal(checkPin(project({ pin: false }).dir), null));
  test("a build that uses the palette, the tokens, the type and the patterns passes every check", () => {
    const r = checkPin(project().dir)!;
    assert.deepEqual(r.map((c) => c.id), ["palette_applied", "tokens_used", "no_stray_colours", "default_look", "type_applied", "recipe_used"]);
    assert.deepEqual(failed(r), [], JSON.stringify(r.filter((c) => !c.ok)));
  });
  test("overriding the accent, or leaving the palette unused, fails the palette check and says which colour", () => {
    const { dir, pin } = project({ css: `:root{--accent:#12aa44}body{background:var(--bg);color:var(--text)}a{color:var(--accent)}.a{color:var(--muted)}.b{border:1px solid var(--border)}.c{background:var(--surface)}.d{color:var(--text)}` });
    const r = checkPin(dir)!;
    assert.ok(failed(r).includes("palette_applied"));
    assert.match(r.find((c) => c.id === "palette_applied")!.issue!, new RegExp(`accent is #12aa44 but the pinned accent is ${pin!.palette.accent}`));
    const bare = project({ css: `body{margin:0}`, tokens: false });
    assert.ok(failed(checkPin(bare.dir)).includes("palette_applied"));
    assert.ok(failed(checkPin(bare.dir)).includes("tokens_used"));
  });
  test("a page of colours of its own fails, plain greys and tints of the palette do not", () => {
    const own = project({ css: `body{background:var(--bg);color:var(--text)}.a{color:#c0392b}.b{color:#2980b9}.c{color:#8e44ad}.d{color:#16a085}.e{color:#f39c12}.f{color:#d35400}.g{color:#27ae60}.h{color:var(--accent);border:1px solid var(--border);background:var(--surface);color:var(--muted)}` });
    assert.ok(failed(checkPin(own.dir)).includes("no_stray_colours"));
    const ok = project({ css: `body{background:var(--bg);color:var(--text)}.a{color:#222}.b{color:#999}.c{color:#fff}.d{background:color-mix(in srgb,var(--accent) 12%,var(--bg))}.e{border:1px solid var(--border);color:var(--muted);background:var(--surface);color:var(--accent)}.f{color:var(--text)}` });
    assert.ok(!failed(checkPin(ok.dir)).includes("no_stray_colours"));
  });
  test("a cream page, a forest-green accent or a serif headline is caught, and a serif headline is allowed where the pin allows it", () => {
    const cream = project({ css: `:root{--bg:#f5efe0;--accent:#2f5d3a}body{background:var(--bg);color:var(--text)}a{color:var(--accent)}.a{color:var(--muted)}.b{border:1px solid var(--border)}.c{background:var(--surface)}.d{color:var(--text)}` });
    const r = checkPin(cream.dir)!;
    assert.ok(failed(r).includes("default_look"));
    assert.match(r.find((c) => c.id === "default_look")!.issue!, /cream or parchment background and a forest-green accent/);
    const serif = project();
    fs.appendFileSync(path.join(serif.dir, "styles.css"), `\nh1{font-family:Georgia,'Times New Roman',serif}`);
    assert.match(checkPin(serif.dir)!.find((c) => c.id === "default_look")!.issue ?? "", /serif headings/);
    const pinPath = path.join(serif.dir, "design-system", PIN_FILE);
    const j = JSON.parse(fs.readFileSync(pinPath, "utf8"));
    j.look.allowSerif = true;
    fs.writeFileSync(pinPath, JSON.stringify(j));
    assert.ok(!failed(checkPin(serif.dir)).includes("default_look"), "an editorial product may use serif");
  });
  test("ignoring the pinned type, or not marking the sections adapted from patterns, fails", () => {
    const noType = project({ css: `body{background:var(--bg);color:var(--text);font-family:Papyrus}.a{color:var(--muted)}.b{border:1px solid var(--border)}.c{background:var(--surface);color:var(--accent)}.d{color:var(--text)}` });
    fs.writeFileSync(path.join(noType.dir, "design-system", "tokens.css"), pinnedTokensCss(noType.pin!));
    assert.ok(failed(checkPin(noType.dir)).includes("type_applied"));
    const noMarks = project({ html: `<!doctype html><link rel="stylesheet" href="styles.css"><body><section data-pattern="not-a-pattern"></section></body>` });
    const r = checkPin(noMarks.dir)!;
    assert.ok(failed(r).includes("recipe_used"));
    assert.match(r.find((c) => c.id === "recipe_used")!.issue!, /Only 0 of the \d pinned section patterns/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- the design step

function modelFor() {
  return async (_m: string[], _msgs: any[], label: string) => {
    if (label === "design decision") return JSON.stringify({ ui: "new", platform: "web", playbook: "saas", product: "saas-general", why: "a new site" });
    if (label === "design direction") return JSON.stringify({ name: "Ledger", style: "swiss", pairing: "news-editorial", signature: "#2f5d3a", ground: "warm", neutralHue: 90, memorableMove: "a serif headline on cream with a forest green accent", iconLibrary: "inline-svg" });
    return "{}";
  };
}
const ensure = (dir: string, over: any = {}) => ensureDesignSystem({ call: modelFor(), models: ["a/x"], repoRoot: dir, request: "build me a landing page for an invoicing tool", log: () => {}, fetchIcon: async () => null, ...over });
const emptyRepo = () => {
  const d = tmp("repo-");
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ dependencies: { next: "15", react: "19", "react-dom": "19" } }));
  return d;
};

describe("the design step with a look from the bank", () => {
  test("without looks nothing changes: no pin, and the model's own cream, forest green and serif stand", async () => {
    const d = emptyRepo();
    await ensure(d);
    assert.ok(!fs.existsSync(path.join(d, "design-system", PIN_FILE)));
    assert.ok(!fs.existsSync(path.join(d, "design-system", "reference")));
    assert.ok(!fs.readFileSync(path.join(d, "design-system", "tokens.css"), "utf8").includes("Pinned look"));
  });

  test("with looks it pins a palette over the model's choice, writes the six names, the reference files and a binding section first in MASTER.md", async () => {
    const d = emptyRepo();
    const file = path.join(tmp(), HISTORY_FILE);
    const r = (await ensure(d, { looks: { historyFile: file } }))!;
    const pin = readPin(path.join(d, "design-system"))!;
    assert.ok(pin, "a pin was written");
    assert.match(r.summary, /Pinned look:/);
    const tokens = fs.readFileSync(path.join(d, "design-system", "tokens.css"), "utf8");
    for (const [name, hex] of [["--bg", pin.palette.bg], ["--surface", pin.palette.surface], ["--text", pin.palette.text], ["--muted", pin.palette.muted], ["--accent", pin.palette.accent], ["--border", pin.palette.border]] as const) assert.ok(tokens.includes(`${name}: ${hex};`), name);
    // both generated themes now carry the pinned colours, so the page has one palette whatever the system theme
    assert.equal((tokens.match(new RegExp(`--color-background: ${pin.palette.bg}`, "g")) ?? []).length, 3, "light, dark and system-dark blocks");
    assert.ok(!tokens.includes("#2f5d3a"), "the model's forest green is gone");
    const master = fs.readFileSync(path.join(d, "design-system", "MASTER.md"), "utf8");
    assert.ok(master.indexOf("## Pinned look (binding)") > 0 && master.indexOf("## Pinned look (binding)") < 2500, "the pinned section is near the top, where a bounded read still sees it");
    assert.ok(master.includes(pin.palette.accent));
    for (const p of pin.patterns) assert.ok(fs.existsSync(path.join(d, "design-system", "reference", `${p.id}.html`)), p.id);
    assert.ok(fs.existsSync(path.join(d, "design-system", "reference", "_kit.css")));
    const theme = JSON.parse(fs.readFileSync(path.join(d, "design-system", "design.json"), "utf8"));
    assert.equal(theme.heading, pin.pairing.heading);
    assert.equal(theme.signature, pin.palette.accent);
    assert.equal(readRecent(file).length, 1, "the look was remembered");
    assert.ok(!fontKind(theme.heading).includes("serif"), "an ordinary product does not get a serif");
  });

  test("the same project and request keep their look when run again; another project rotates away from it", async () => {
    const file = path.join(tmp(), HISTORY_FILE);
    const a = emptyRepo();
    await ensure(a, { looks: { historyFile: file } });
    const first = readPin(path.join(a.toString(), "design-system"))!;
    await ensure(a, { looks: { historyFile: file }, force: true });
    assert.equal(readPin(path.join(a, "design-system"))!.palette.id, first.palette.id);
    assert.equal(readRecent(file).length, 1, "the same seed is not recorded twice");
    const used = new Set([first.palette.id]);
    for (let i = 0; i < 5; i++) {
      const d = emptyRepo();
      await ensure(d, { looks: { historyFile: file } });
      used.add(readPin(path.join(d, "design-system"))!.palette.id);
    }
    assert.ok(used.size >= 5, `${used.size} palettes over six projects`);
  });

  test("a pin already in the project is kept, as a venture build writes one", async () => {
    const d = emptyRepo();
    const l = selectLook(bank, { seed: "venture", productId: "analytics-dashboard", model: "saas" })!;
    const pin = pinOf(bank, l)!;
    for (const [rel, data] of Object.entries(pinFiles(bank, pin))) {
      fs.mkdirSync(path.dirname(path.join(d, "design-system", rel)), { recursive: true });
      fs.writeFileSync(path.join(d, "design-system", rel), data);
    }
    fs.writeFileSync(path.join(d, "design-system", "BRIEF.md"), briefLines(pin));
    await ensure(d, { looks: { historyFile: path.join(tmp(), HISTORY_FILE) } });
    assert.equal(readPin(path.join(d, "design-system"))!.palette.id, pin.palette.id);
    assert.ok(fs.readFileSync(path.join(d, "design-system", "tokens.css"), "utf8").includes(`--accent: ${pin.palette.accent};`));
  });

  test("the person's own words about the look win: with a brief and no pin, none is chosen", async () => {
    const d = emptyRepo();
    fs.mkdirSync(path.join(d, "design-system"), { recursive: true });
    fs.writeFileSync(path.join(d, "design-system", "BRIEF.md"), "Make it feel like a 1970s airline timetable. decided: orange");
    await ensure(d, { looks: { historyFile: path.join(tmp(), HISTORY_FILE) } });
    assert.equal(readPin(path.join(d, "design-system")), null);
  });
});

describe("the default-look detector", () => {
  test("a warm ground with a forest green is now a default, and a neutral ground with the same green is not", () => {
    assert.equal(colourDefaultHit("#2f5d3a", null, "warm"), "cream ground with forest green");
    assert.equal(colourDefaultHit("#c0492b", "#d9a441", "warm"), "cream ground with terracotta and gold");
    assert.equal(colourDefaultHit("#2f5d3a", null, "white"), null);
    assert.equal(colourDefaultHit("#0079c2", null, "warm"), null);
  });
});

// ---------------------------------------------------------------------------------------------------------------- the general review

import { deterministicSignals, type ChangeSet } from "../src/staticQa.js";

describe("the general code review notices a pinned look that was not followed", () => {
  const change = (root: string, files: string[], designSystem = true): ChangeSet => ({ diff: "", modified: files, added: [], deleted: [], renamed: [], isEmpty: false, emptied: [], lockFiles: [], designSystem, repoRoot: root }) as unknown as ChangeSet;
  const bad = () => project({ css: `:root{--bg:#f5efe0;--accent:#2f5d3a}body{background:var(--bg)}h1{font-family:Georgia,serif}` });
  test("a UI change that ignores the pin is a concern, with what to change", () => {
    const { dir } = bad();
    const s = deterministicSignals(change(dir, ["styles.css"])).filter((x) => /pinned look/i.test(x.message));
    assert.ok(s.length >= 3, `${s.length}`);
    assert.ok(s.every((x) => x.severity === "concern"), "a warning in this flow, never a defect");
    assert.ok(s.some((x) => /Not the default look/.test(x.message) && /cream or parchment/.test(x.message)));
  });
  test("no signal for a non-UI change, a project with no design system, a project with no pin, or a build that follows its pin", () => {
    const { dir } = bad();
    assert.equal(deterministicSignals(change(dir, ["server.ts"])).filter((x) => /pinned look/i.test(x.message)).length, 0);
    assert.equal(deterministicSignals(change(dir, ["styles.css"], false)).filter((x) => /pinned look/i.test(x.message)).length, 0);
    assert.equal(deterministicSignals(change(project({ pin: false }).dir, ["styles.css"])).filter((x) => /pinned look/i.test(x.message)).length, 0);
    assert.equal(deterministicSignals(change(project().dir, ["styles.css", "index.html"])).filter((x) => /pinned look/i.test(x.message)).length, 0);
  });
});

describe("overlays start closed", () => {
  test("the reference notes and the binding section both say a drawer, sheet or dialog is not left open on the page", () => {
    const pin = pinOf(bank, selectLook(bank, { seed: "overlay", productId: "saas-general", model: "saas" })!)!;
    assert.match(pinFiles(bank, pin)["reference/PATTERNS.md"]!, /start closed and open from a control/);
    assert.match(masterSection(bank, pin), /start closed and open from a control/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- framework projects

import { pinCheckReport, pinLogFile, recordPinChecks } from "../src/uiBankCheck.js";

function frameworkProject(over: { page?: string; css?: string; tailwind?: string; extra?: Record<string, string> } = {}): { dir: string; pin: NonNullable<ReturnType<typeof pinOf>> } {
  const l = selectLook(bank, { seed: "framework", productId: "saas-general", model: "saas" })!;
  const pin = pinOf(bank, l)!;
  const dir = tmp("next-");
  const put = (rel: string, data: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };
  put(`design-system/${PIN_FILE}`, pinFiles(bank, pin)[PIN_FILE]!);
  put("design-system/tokens.css", pinnedTokensCss(pin) + `:root{--font-heading:"${pin.pairing.heading}",sans-serif;--font-body:"${pin.pairing.body}",sans-serif}`);
  put("app/globals.css", over.css ?? `body{background:var(--bg);color:var(--text);font-family:var(--font-body)}h1,h2{font-family:var(--font-heading)}a{color:var(--accent)}.card{background:var(--surface);border:1px solid var(--border);color:var(--muted)}.b{background:var(--accent);color:var(--on-accent)}.c{border-color:var(--border)}`);
  const marks = pin.patterns.slice(0, 3).map((p) => `<section data-pattern="${p.id}" className="rounded-xl bg-[var(--surface)] p-6"><h2 className="text-2xl">x</h2></section>`).join("\n");
  put("app/page.tsx", over.page ?? `export default function Page() {\n  return (<main className="bg-[var(--bg)] text-[var(--text)]">\n${marks}\n</main>);\n}\n`);
  if (over.tailwind) put("tailwind.config.ts", over.tailwind);
  for (const [rel, data] of Object.entries(over.extra ?? {})) put(rel, data);
  return { dir, pin };
}

describe("holding a framework project to its pin", () => {
  test("a Next.js style project that follows its pin passes: markers in tsx, variables in globals.css", () => {
    const { dir } = frameworkProject();
    const r = checkPin(dir)!;
    assert.deepEqual(failed(r), [], JSON.stringify(r.filter((c) => !c.ok)));
  });
  test("the pinned palette written into a Tailwind config counts as applied, and a different one in it is caught", () => {
    const { pin } = frameworkProject();
    const { dir } = frameworkProject({ css: `body{margin:0}`, tailwind: `export default { theme: { extend: { colors: { bg: "${pin.palette.bg}", text: "${pin.palette.text}", accent: "${pin.palette.accent}", surface: "${pin.palette.surface}", border: "${pin.palette.border}" } } } }` });
    fs.rmSync(path.join(dir, "design-system", "tokens.css"));
    const r = checkPin(dir)!;
    assert.ok(!failed(r).includes("palette_applied"), JSON.stringify(r.filter((c) => !c.ok)));
    assert.ok(!failed(r).includes("tokens_used"));
    const wrong = frameworkProject({ css: `body{margin:0}`, tailwind: `export default { theme: { extend: { colors: { accent: "#c0392b" } } } }` });
    fs.rmSync(path.join(wrong.dir, "design-system", "tokens.css"));
    assert.ok(failed(checkPin(wrong.dir)).includes("tokens_used"));
  });
  test("Tailwind v4's @theme block is read as the page's variables", () => {
    const { dir } = frameworkProject({ css: `@theme{--color-accent:#12aa44;--color-background:#ffffff;--color-text:#111111}body{background:var(--color-background)}` });
    fs.rmSync(path.join(dir, "design-system", "tokens.css"));
    assert.match(checkPin(dir)!.find((c) => c.id === "palette_applied")!.issue ?? "", /accent is #12aa44/);
  });
  test("a cream page with font-serif headings and arbitrary colour classes is caught in a component", () => {
    const arbitrary = ["#c0392b", "#2980b9", "#8e44ad", "#16a085", "#f39c12", "#d35400", "#27ae60"].map((c) => `text-[${c}]`).join(" ");
    const { dir } = frameworkProject({ css: `:root{--bg:#f5efe0;--accent:#2f5d3a}body{background:var(--bg);color:var(--text)}a{color:var(--accent)}.a{color:var(--muted);border:1px solid var(--border);background:var(--surface)}`, page: `export default function P(){return <main><h1 className="font-serif text-4xl">Hello</h1><p className="${arbitrary}">x</p></main>}` });
    const r = checkPin(dir)!;
    assert.match(r.find((c) => c.id === "default_look")!.issue!, /cream or parchment background and a forest-green accent and serif headings/);
    assert.match(r.find((c) => c.id === "no_stray_colours")!.issue!, /7 colours/);
  });
  test("colours in a component outside class attributes (an icon's fill, a chart's data) are not stray, and build folders are not read", () => {
    const icons = Array.from({ length: 10 }, (_, i) => `<path fill="#${(i * 1234567 + 0x300000).toString(16).slice(0, 6).padStart(6, "0")}" />`).join("");
    const { dir } = frameworkProject({
      extra: { "components/Icon.tsx": `export const I = () => <svg>${icons}</svg>`, ".next/static/chunk.css": ":root{--accent:#12aa44}", "node_modules/pkg/index.css": ".x{color:#abcdef;background:#fedcba}", "__tests__/x.tsx": "const c = '#c0392b'" },
    });
    const r = checkPin(dir)!;
    assert.deepEqual(failed(r), [], JSON.stringify(r.filter((c) => !c.ok)));
  });
  test("vue and svelte style blocks count as the page's CSS, and data-pattern may be written as an expression", () => {
    const { dir, pin } = frameworkProject({
      css: `body{margin:0}`,
      page: `export default () => <main>${pin0().map((id) => `<section data-pattern={"${id}"} />`).join("")}</main>`,
      extra: { "src/App.svelte": `<style>body{background:var(--bg);color:var(--text)}a{color:var(--accent)}.a{color:var(--muted);background:var(--surface);border:1px solid var(--border)}.b{border-color:var(--border)}</style><div />` },
    });
    void pin;
    const r = checkPin(dir)!;
    assert.ok(!failed(r).includes("recipe_used"), JSON.stringify(r.filter((c) => !c.ok)));
    assert.ok(!failed(r).includes("tokens_used"), JSON.stringify(r.filter((c) => !c.ok)));
    function pin0(): string[] {
      return pinOf(bank, selectLook(bank, { seed: "framework", productId: "saas-general", model: "saas" })!)!.patterns.slice(0, 3).map((p) => p.id);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- the log

describe("the tally of which checks fire", () => {
  test("a review is logged as palette and pass/fail per check, with no path or project name, and only when there is a pin", () => {
    const file = path.join(tmp(), "log.jsonl");
    const bad = project({ css: `:root{--bg:#f5efe0}body{background:var(--bg)}` });
    recordPinChecks(bad.dir, checkPin(bad.dir)!, file);
    recordPinChecks(project({ pin: false }).dir, [{ id: "x", label: "x", ok: false }], file);
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split("\n").filter(Boolean).length, 1);
    const row = JSON.parse(text);
    assert.equal(row.palette, bad.pin!.palette.id);
    assert.equal(row.results.default_look, false);
    assert.equal(row.results.recipe_used, true);
    assert.ok(!text.includes(bad.dir) && !text.includes(path.basename(bad.dir)), "no project path or name in the log");
  });
  test("the report says how often each check failed, ignores damaged lines, and the log is capped", () => {
    const file = path.join(tmp(), "log.jsonl");
    const good = project();
    for (let i = 0; i < 3; i++) recordPinChecks(good.dir, checkPin(good.dir)!, file);
    const bad = project({ css: `body{margin:0}`, tokens: false });
    recordPinChecks(bad.dir, checkPin(bad.dir)!, file);
    fs.appendFileSync(file, "garbage\n{\"results\":5}\n");
    const r = pinCheckReport(file);
    assert.equal(r.reviews, 4);
    assert.deepEqual(r.checks.palette_applied, { failed: 1, rate: 0.25 });
    assert.deepEqual(r.checks.default_look, { failed: 0, rate: 0 });
    assert.deepEqual(pinCheckReport(path.join(tmp(), "none.jsonl")), { reviews: 0, checks: {} });
    const many = path.join(tmp(), "many.jsonl");
    for (let i = 0; i < 520; i++) recordPinChecks(good.dir, checkPin(good.dir)!, many);
    assert.equal(fs.readFileSync(many, "utf8").split("\n").filter(Boolean).length, 500);
  });
  test("the review writes to the log it is told to (here a temp one), and the default is next to the global config", () => {
    const file = process.env.YIMPIM_UI_PIN_LOG!;
    assert.equal(pinLogFile(), file);
    const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
    deterministicSignals({ diff: "", modified: ["styles.css"], added: [], deleted: [], renamed: [], isEmpty: false, emptied: [], lockFiles: [], designSystem: true, repoRoot: project().dir } as unknown as ChangeSet);
    assert.equal(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, before + 1);
    delete process.env.YIMPIM_UI_PIN_LOG;
    assert.match(pinLogFile(), /ui-pin-checks\.jsonl$/);
    process.env.YIMPIM_UI_PIN_LOG = file;
  });
});

// ---------------------------------------------------------------------------------------------------------------- kinds and traits

import { kindWeights, kindsOfText, traitWeights, traitsMenu } from "../src/uiBank.js";

const moodTokens = (s: string): string[] => s.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const top = (m: Map<string, number>): string | undefined => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

describe("the bank is organised by kinds and traits, not by narrow products", () => {
  test("every product row has one or two of eleven kinds, and every pattern and palette is tagged with kinds", () => {
    assert.deepEqual(bank.kinds.map((k) => k.id).sort(), ["commerce", "community", "data", "finance", "game", "institution", "learning", "local_service", "media", "portfolio", "software"]);
    for (const k of bank.kinds) assert.ok(bank.patterns.filter((p) => p.kinds.includes(k.id)).length >= 6, `${k.id} has too few patterns`);
    for (const k of bank.kinds) assert.ok(bank.palettes.filter((p) => p.fit.includes(k.id)).length >= 2, `${k.id} has too few palettes`);
    for (const p of bank.palettes) assert.ok(p.fit.every((k) => bank.kinds.some((d) => d.id === k)), `${p.id} fit ${p.fit}`);
  });

  test("the trait list points only at things that exist, and has the tags a snail breeder's request turns into", () => {
    assert.ok(bank.traits.length >= 35);
    const ids = bank.traits.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const want of ["animal", "sales", "services", "shipping", "shopping", "dark"]) assert.ok(ids.includes(want), want);
    const tags = new Set(bank.patterns.flatMap((p) => p.tags));
    const moods = new Set(bank.palettes.flatMap((p) => moodTokens(p.mood)));
    for (const t of bank.traits) {
      for (const k of Object.keys(t.kinds)) assert.ok(bank.kinds.some((d) => d.id === k), `${t.id}: kind ${k}`);
      for (const g of t.tags) assert.ok(tags.has(g), `${t.id}: tag ${g}`);
      for (const m of t.moods.flatMap(moodTokens)) assert.ok(moods.has(m), `${t.id}: mood ${m}`);
      assert.ok(t.mode === null || t.mode === "dark" || t.mode === "light");
    }
  });

  test("niches the bank has never heard of still land on the right kinds and traits", () => {
    assert.equal(top(kindsOfText(bank, "dog groomer")), "local_service");
    assert.equal(top(kindsOfText(bank, "card sales")), "commerce");
    const wp = kindsOfText(bank, "wedding photographer");
    assert.ok(wp.has("local_service") && wp.has("portfolio"));
    const inv = kindWeights(bank, { domain: "invoicing tool for plumbers", model: "saas" });
    assert.ok(inv.has("software") && inv.has("finance") && inv.has("local_service"));
    assert.ok(traitWeights(bank, { domain: "a snail breeder" }).has("animal"));
    assert.ok(traitWeights(bank, { domain: "we sell and ship rare cards, shop online" }).has("shipping"));
    const dark = traitWeights(bank, { domain: "a dark, moody site for a tattoo studio" });
    assert.ok(dark.has("dark") && dark.has("beauty"));
  });

  test("words it does not know are ignored, and strange text cannot break the matching", () => {
    assert.equal(traitWeights(bank, { domain: "zxqv blorp flarn" }).size, 0);
    assert.equal(kindWeights(bank, { domain: "zxqv blorp" }).size, 0);
    assert.doesNotThrow(() => traitWeights(bank, { domain: "((( [[[ \\ .* $^ " + "x".repeat(50_000) }));
    assert.equal(traitWeights(bank, { traits: ["animal", "not-a-trait", "DARK; drop table"] }).size, 1);
  });

  test("a software product that is sold is always at least partly software, whatever its customers do", () => {
    assert.equal(kindWeights(bank, { domain: "plumbers", model: "licensed_tool" }).get("software"), 1);
    assert.equal(kindWeights(bank, { domain: "plumbers", model: "general" }).has("software"), false);
  });
});

describe("selecting by traits", () => {
  const palettes = (input: Parameters<typeof selectLook>[1], n = 80): Look[] => Array.from({ length: n }, (_, i) => selectLook(bank, { ...input, seed: `${input.seed}${i}` })!);
  const modeOf = (l: Look): string => bank.palettes.find((p) => p.id === l.palette)!.mode;

  test("a stated dark look is always a dark palette, a stated light look always a light one", () => {
    assert.ok(palettes({ seed: "d", domain: "snail breeder", traits: ["animal", "sales", "dark"] }).every((l) => modeOf(l) === "dark"));
    assert.ok(palettes({ seed: "l", domain: "tattoo studio", traits: ["light"] }).every((l) => modeOf(l) === "light"));
    assert.ok(palettes({ seed: "w", domain: "a dark moody site for a tattoo studio" }).every((l) => modeOf(l) === "dark"), "words are enough");
    const both = palettes({ seed: "b", domain: "x", traits: ["dark", "light"] });
    assert.ok(both.some((l) => modeOf(l) === "dark") && both.some((l) => modeOf(l) === "light"), "contradictory preferences decide nothing");
  });

  test("an animal business leans friendly and light, and still gets variety rather than one palette", () => {
    const ls = palettes({ seed: "a", domain: "a website for a dog groomer" });
    assert.ok(ls.filter((l) => modeOf(l) === "light").length / ls.length >= 0.85, "mostly light");
    const used = new Set(ls.map((l) => l.palette));
    assert.ok(used.size >= 3, `${used.size} palettes`);
    const share = Math.max(...[...used].map((p) => ls.filter((l) => l.palette === p).length)) / ls.length;
    assert.ok(share < 0.5, `one palette took ${Math.round(share * 100)}%`);
    for (const l of ls) assert.ok(l.traits?.includes("animal") && l.kinds?.[0] === "local_service", "the look says what it was chosen for");
  });

  test("traits favour the sections that serve them: a shop gets catalogue-style patterns more often than a software tool does", () => {
    const hits = (input: Parameters<typeof selectLook>[1]): number => {
      let n = 0;
      for (const l of palettes(input, 60)) for (const id of l.patterns) if (bank.patterns.find((c) => c.id === id)!.tags.some((t) => ["catalogue", "results", "filters", "carousel", "checkout"].includes(t))) n++;
      return n;
    };
    assert.ok(hits({ seed: "shop", domain: "online shop for trading cards", traits: ["shopping", "sales", "shipping"] }) > hits({ seed: "tool", domain: "a developer tool", model: "saas" }) + 15);
  });

  test("the same request with the same seed and history gives the same look, with or without traits written out", () => {
    const a = selectLook(bank, { seed: "same", domain: "snail breeder", traits: ["animal"] })!;
    const b = selectLook(bank, { seed: "same", domain: "snail breeder" })!;
    assert.deepEqual({ ...a, at: "" }, { ...b, at: "" });
  });

  test("traits menu lists every trait id once, with the instruction to use only those", () => {
    const m = traitsMenu(bank);
    for (const t of bank.traits) assert.equal(m.split(`\n${t.id}: `).length, 2, t.id);
    assert.match(m, /use only these ids/i);
    assert.equal(traitsMenu({ ...bank, traits: [] }), "");
  });
});

describe("the design step names traits for the request", () => {
  const seen: string[] = [];
  const modelWith = (traits: unknown) => async (_m: string[], msgs: any[], label: string) => {
    if (label === "design decision") {
      seen.push(msgs.map((x) => String(x.content)).join("\n"));
      return JSON.stringify({ ui: "new", platform: "web", playbook: "saas", product: "saas-general", why: "a new site", ...(traits === undefined ? {} : { traits }) });
    }
    if (label === "design direction") return JSON.stringify({ name: "Ledger", style: "swiss", pairing: "news-editorial", signature: "#2f5d3a", ground: "warm", neutralHue: 90, memorableMove: "x", iconLibrary: "inline-svg" });
    return "{}";
  };
  const run = (dir: string, call: any, over: any = {}) => ensureDesignSystem({ call, models: ["a/x"], repoRoot: dir, request: "build a site for a snail breeder", log: () => {}, fetchIcon: async () => null, ...over });

  test("the menu is only sent when the bank is on", async () => {
    seen.length = 0;
    await run(emptyRepo(), modelWith(undefined));
    await run(emptyRepo(), modelWith(undefined), { looks: { historyFile: path.join(tmp(), HISTORY_FILE) } });
    assert.ok(!/\nanimal: /.test(seen[0]!), "no menu without the bank");
    assert.ok(/\nanimal: Animals and pets/.test(seen[1]!) && /\ndark: Dark look/.test(seen[1]!));
  });

  test("traits the model names shape the look, a made-up one is ignored, and the look records what shaped it", async () => {
    const file = path.join(tmp(), HISTORY_FILE);
    const d = emptyRepo();
    await run(d, modelWith(["animal", "sales", "shipping", "dark", "snail-lover", 7]), { looks: { historyFile: file } });
    const pin = readPin(path.join(d, "design-system"))!;
    assert.equal(pin.palette.mode, "dark", "dark was asked for");
    const rec = readRecent(file)[0]!;
    assert.deepEqual(rec.traits, ["animal", "sales", "shipping", "dark"]);
    assert.equal(rec.kinds?.[0], "commerce");
  });

  test("a model that names no traits changes nothing: the words alone still find the animal", async () => {
    const file = path.join(tmp(), HISTORY_FILE);
    const d = emptyRepo();
    await run(d, modelWith(undefined), { looks: { historyFile: file } });
    assert.ok(readRecent(file)[0]!.traits?.includes("animal"));
  });
});

// ---------------------------------------------------------------------------------------------------------------- three directions

import { selectDirections } from "../src/uiBank.js";
import { chooseFromBank, bankDirectionsSheetHtml, SHOW_DIRECTIONS, type VisualIntake } from "../src/uiDirections.js";

const STRUCT = ["nav", "hero", "shell"];
const structureIds = (d: ReturnType<typeof selectDirections> & {}, i: number): string[] => d[i]!.look.patterns.filter((id) => STRUCT.includes(bank.patterns.find((c) => c.id === id)!.slot));
const modes = (d: NonNullable<ReturnType<typeof selectDirections>>): string[] => d.map((x) => x.card.mode);

describe("three distinct directions", () => {
  const prompts: [string, Parameters<typeof selectDirections>[1]][] = [
    ["dark snail breeder", { seed: "x", domain: "dark snail breeder" }],
    ["dog groomer", { seed: "x", domain: "a website for a dog groomer" }],
    ["wedding photographer", { seed: "x", domain: "wedding photographer" }],
    ["tattoo studio, dark moody", { seed: "x", domain: "dark moody site for a tattoo studio" }],
    ["invoicing saas", { seed: "x", domain: "invoicing tool for plumbers", model: "saas" }],
    ["licensed tool", { seed: "x", domain: "a desktop tool for photographers", model: "licensed_tool" }],
    ["native app", { seed: "x", domain: "habit tracker", surface: "mobile" }],
    ["words nobody knows", { seed: "x", domain: "zxqv blorp" }],
    ["nothing at all", { seed: "x" }],
  ];

  test("always three, with no shared palette, heading face or nav, hero or shell section, over many seeds", () => {
    for (const [label, input] of prompts) {
      for (let i = 0; i < 60; i++) {
        const d = selectDirections(bank, { ...input, seed: `${input.seed}${i}` });
        assert.ok(d && d.length === 3, `${label} #${i}: ${d?.length}`);
        assert.equal(new Set(d.map((x) => x.look.palette)).size, 3, `${label} #${i}: palettes`);
        const heads = d.map((x) => allPairings().find((p) => p.id === x.look.pairing)!.heading);
        assert.equal(new Set(heads).size, 3, `${label} #${i}: headings ${heads}`);
        const all = [0, 1, 2].flatMap((n) => structureIds(d, n));
        assert.equal(new Set(all).size, all.length, `${label} #${i}: structure shared`);
        assert.deepEqual(d.map((x) => x.role), ["primary", "contrast", "wildcard"]);
        assert.deepEqual(d.map((x) => x.n), [1, 2, 3]);
      }
    }
  });

  test("the second takes a different colour family, not a shade of the first", () => {
    for (let i = 0; i < 40; i++) {
      const d = selectDirections(bank, { seed: `h${i}`, domain: "a website for a dog groomer" })!;
      const hue = (n: number): number => hexToOklch(bank.palettes.find((p) => p.id === d[n]!.look.palette)!.roles.accent).h;
      const gap = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
      assert.ok(gap(hue(0), hue(1)) >= 30, `#${i}: ${gap(hue(0), hue(1))} degrees`);
    }
  });

  test("a stated dark or light look holds for all three; a free one makes the wildcard the opposite mode", () => {
    for (let i = 0; i < 40; i++) {
      assert.deepEqual(new Set(modes(selectDirections(bank, { seed: `d${i}`, domain: "dark snail breeder" })!)), new Set(["dark"]));
      assert.deepEqual(new Set(modes(selectDirections(bank, { seed: `l${i}`, domain: "bakery", traits: ["light"] })!)), new Set(["light"]));
      const free = selectDirections(bank, { seed: `f${i}`, domain: "a website for a dog groomer" })!;
      assert.notEqual(free[2]!.card.mode, free[0]!.card.mode, "wildcard flips the mode when it is free");
    }
  });

  test("when the mode is fixed the wildcard reads the request as its next kind", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const d = selectDirections(bank, { seed: `k${i}`, domain: "dark snail breeder", traits: ["animal", "sales", "shopping"] })!;
      assert.match(d[2]!.card.why, /reading of the request/);
      seen.add(d[2]!.look.kinds![0]!);
    }
    assert.ok(seen.size >= 1);
  });

  test("the cards carry swatches that are real colours, the fonts, the geometry and the reason", () => {
    const d = selectDirections(bank, { seed: "c", domain: "a website for a dog groomer" })!;
    for (const x of d) {
      for (const hex of Object.values(x.card.swatches)) assert.match(hex, /^#[0-9a-f]{6}$/i);
      assert.ok(x.card.fonts.heading && x.card.fonts.body);
      assert.ok(x.card.recipe.some((r) => r.startsWith("hero:")) || x.card.recipe.some((r) => r.startsWith("shell:")));
      assert.ok(x.card.why.length > 20 && x.card.why.length < 400);
    }
    assert.match(d[0]!.card.why, /animals and pets/);
    const html = bankDirectionsSheetHtml(d);
    for (const x of d) assert.ok(html.includes(x.card.swatches.accent) && html.includes(x.card.fonts.heading));
    assert.equal((html.match(/class="col"/g) ?? []).length, 3);
  });

  test("deterministic for a seed, different for another, and steered away from recent looks", () => {
    const a = selectDirections(bank, { seed: "same", domain: "snail breeder" })!;
    const b = selectDirections(bank, { seed: "same", domain: "snail breeder" })!;
    assert.deepEqual(a.map((x) => x.look.palette), b.map((x) => x.look.palette));
    const c = selectDirections(bank, { seed: "other", domain: "snail breeder" })!;
    assert.notDeepEqual(a.map((x) => x.look.patterns), c.map((x) => x.look.patterns));
    let again = 0;
    for (let i = 0; i < 30; i++) {
      const first = selectDirections(bank, { seed: `r${i}`, domain: "bakery" })!;
      const next = selectDirections(bank, { seed: `r${i}`, domain: "bakery", recent: [first[0]!.look] })!;
      if (next[0]!.look.palette === first[0]!.look.palette) again++;
    }
    assert.ok(again < 15, `${again} of 30 repeated the recent palette`);
  });

  test("with a bank too small to offer three, none are offered", () => {
    const small = { ...bank, palettes: bank.palettes.slice(0, 2) };
    assert.equal(selectDirections(small, { seed: "s", domain: "x" }), null);
  });
});

describe("choosing between the bank's directions", () => {
  const intake = (o: Partial<VisualIntake> = {}): VisualIntake => ({ visionModels: [], autonomous: false, newProject: true, ...o });
  const input = { seed: "pick", domain: "a website for a dog groomer" };

  test("the number picked is the look used; nobody to ask, or autonomous, takes the best fit", async () => {
    const root = emptyRepo();
    const asked: string[][] = [];
    const r = await chooseFromBank(intake({ ask: async (_p, c) => (asked.push(c), "2") }), { bank, input, repoRoot: root, log: () => {} });
    assert.equal(asked[0]!.length, 4, "three directions and decide-for-me");
    assert.equal(r!.look.palette, r!.directions[1]!.look.palette);
    assert.match(r!.note, /^Chosen from three directions .*: 2\./);
    const auto = await chooseFromBank(intake({ ask: async () => "3", autonomous: true }), { bank, input, repoRoot: emptyRepo(), log: () => {} });
    assert.equal(auto!.look.palette, auto!.directions[0]!.look.palette);
    const none = await chooseFromBank(intake(), { bank, input, repoRoot: emptyRepo(), log: () => {} });
    assert.equal(none!.look.palette, none!.directions[0]!.look.palette);
    const saved = JSON.parse(fs.readFileSync(path.join(root, "design-system", "directions.json"), "utf8"));
    assert.equal(saved.source, "bank");
    assert.equal(saved.directions.length, 3);
  });

  test("the sheet is drawn and shown when a renderer exists, and a broken renderer does not stop the choice", async () => {
    const shown: string[] = [];
    const ok = await chooseFromBank(intake({ openRenderer: async () => ({ page: async () => Buffer.from("png"), close: async () => {} }) as any, show: (_l, f) => shown.push(f) }), { bank, input, repoRoot: emptyRepo(), log: () => {} });
    assert.ok(ok && shown.length === 1 && shown[0]!.endsWith("directions.png"));
    const broken = await chooseFromBank(intake({ openRenderer: async () => ({ page: async () => { throw new Error("no browser"); }, close: async () => {} }) as any }), { bank, input, repoRoot: emptyRepo(), log: () => {} });
    assert.ok(broken);
  });

  test("the whole journey: asked to show directions, the chosen bank look is pinned, recorded alone, and the others are not", async () => {
    const file = path.join(tmp(), HISTORY_FILE);
    const d = emptyRepo();
    let sheets = 0;
    const call = async (_m: string[], msgs: any[], label: string) => {
      if (label === "design decision") return JSON.stringify({ ui: "new", platform: "web", playbook: "saas", product: "saas-general", why: "a new site", traits: ["animal", "sales", "shipping"] });
      if (label === "design direction") return JSON.stringify({ name: "Ledger", style: "swiss", pairing: "news-editorial", signature: "#2f5d3a", ground: "warm", neutralHue: 90, memorableMove: "x", iconLibrary: "inline-svg" });
      if (label === "three design directions") assert.fail("the model's own directions are not used when the bank is on");
      return "{}";
    };
    const visual = intake({ ask: async (p) => (/Which look/.test(p) ? "3" : SHOW_DIRECTIONS), openRenderer: async () => ({ page: async () => { sheets++; return Buffer.from("png"); }, close: async () => {} }) as any });
    await ensureDesignSystem({ call, models: ["a/x"], repoRoot: d, request: "build a site for a snail breeder", log: () => {}, fetchIcon: async () => null, visual, looks: { historyFile: file } } as any);
    const sheet = JSON.parse(fs.readFileSync(path.join(d, "design-system", "directions.json"), "utf8"));
    const pin = readPin(path.join(d, "design-system"))!;
    assert.equal(sheets, 1);
    assert.equal(pin.look.palette, sheet.directions[2].look.palette, "direction 3 was picked");
    assert.deepEqual(pin.look.patterns, sheet.directions[2].look.patterns);
    const recorded = readRecent(file);
    assert.equal(recorded.length, 1, "only the chosen look enters the history");
    assert.equal(recorded[0]!.palette, pin.look.palette);
    assert.match(fs.readFileSync(path.join(d, "design-system", "MASTER.md"), "utf8"), /How this direction was chosen/);
    // and it flows to the build: the pin carries the palette and sections that a builder is told to use
    const files = pinFiles(bank, pin);
    assert.ok(files[PIN_FILE] && Object.keys(files).some((k) => k.startsWith("reference/")));
  });
});
