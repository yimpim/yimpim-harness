import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initCommand, inspectFolder, preflight, slug, starterManifest } from "../src/studio/init.js";
import { readManifest } from "../src/studio/package.js";

function folder(files: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "init-"));
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), t);
  }
  return d;
}

const DOODLE = `<!doctype html><html><head><title>Doodle Magnet Maker - turn a drawing into a keychain</title><link rel="stylesheet" href="app.css"></head>
<body><h1>Doodle Magnet Maker</h1><canvas id="pad"></canvas>
<button id="clear">Clear</button><button id="export-stl" class="btn">Download STL</button><a class="btn-print" href="#">Print sheet</a>
<script src="app.js"></script></body></html>`;

function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  return fn().then(
    (code) => ((console.log = log), { code, out: lines.join("\n") }),
    (e) => ((console.log = log), Promise.reject(e)),
  );
}

test("inspect reads the title, entry and export-looking buttons; a name is a valid slug", () => {
  const d = folder({ "index.html": DOODLE, "app.js": "x", "app.css": "x" });
  const i = inspectFolder(d);
  assert.equal(i.entry, "index.html");
  assert.equal(i.productName, "Doodle Magnet Maker");
  assert.equal(i.name, "doodle-magnet-maker");
  assert.deepEqual(i.candidates.map((c) => c.selector), ["#export-stl", ".btn-print"]);
  assert.equal(i.marked, 0);
  assert.equal(slug("3D!"), "");
  assert.equal(slug("  My Cool App  "), "my-cool-app");
});

test("a folder with no page, or several pages and no index, is explained", () => {
  assert.throws(() => inspectFolder(folder({ "a.txt": "x" })), /no .html page/);
  assert.throws(() => inspectFolder(folder({ "a.html": "x", "b.html": "y" })), /several pages/);
  assert.equal(inspectFolder(folder({ "only.html": "<title>Only One</title>" })).entry, "only.html");
});

test("the starter manifest passes the real validator, and placeholders are named", () => {
  const d = folder({ "index.html": DOODLE, "app.js": "x", "app.css": "x" });
  const { manifest, placeholders } = starterManifest(inspectFolder(d));
  fs.writeFileSync(path.join(d, "studio.json"), JSON.stringify(manifest));
  const m = readManifest(d);
  assert.equal(m.name, "doodle-magnet-maker");
  assert.deepEqual(placeholders, ["email.domain", "priceUsd"]);
  assert.deepEqual(m.lock, [{ selector: "#export-stl", mode: "disable" }, { selector: ".btn-print", mode: "disable" }]);
  assert.match(m.licence!.keyPrefix!, /^DOODL1$/);
  const given = starterManifest(inspectFolder(d), { priceUsd: 25, domain: "mail.kids.example", zone: "kids.example" });
  assert.deepEqual(given.placeholders, []);
  assert.equal(given.manifest.email.zone, "kids.example");
});

test("a page with data-paid marks needs no lock in the starter", () => {
  const d = folder({ "index.html": DOODLE.replace('id="export-stl"', 'id="export-stl" data-paid="stl"'), "app.js": "x", "app.css": "x" });
  const i = inspectFolder(d);
  assert.equal(i.marked, 1);
  assert.equal(starterManifest(i).manifest.lock, undefined);
});

test("pre-flight lists blockers and warnings without changing any file", () => {
  const dirty = `<!doctype html><html><head><title>T</title><style>b{}</style><script src="https://cdn.example.com/three.js"></script><link rel="stylesheet" href="gone.css"></head>
<body><button onclick="x()">Download</button><script>var a=1</script></body></html>`;
  const d = folder({ "index.html": dirty });
  const before = fs.readFileSync(path.join(d, "index.html"), "utf8");
  const text = preflight(d, "index.html").map((c) => `${c.level}: ${c.text}`).join("\n");
  assert.match(text, /fail: .*<style> block/);
  assert.match(text, /fail: .*inline <script> block/);
  assert.match(text, /fail: .*inline event handler onclick/);
  assert.match(text, /fail: .*cdn.example.com.* another site/);
  assert.match(text, /fail: .*gone.css/);
  assert.match(text, /warn: "Download" looks like an export/);
  assert.equal(fs.readFileSync(path.join(d, "index.html"), "utf8"), before);
  assert.deepEqual(fs.readdirSync(d), ["index.html"]);
});

test("pre-flight on a clean page with a marked paid control is ok; an old gate needs replace_gate", () => {
  const clean = folder({ "index.html": DOODLE.replace('id="export-stl"', 'id="export-stl" data-paid="stl"').replace("<a class=", "<a data-paid=\"print\" class="), "app.js": "x", "app.css": "x" });
  const ok = preflight(clean, "index.html");
  assert.equal(ok[0]!.level, "ok");
  assert.ok(!ok.some((c) => c.level === "fail"));
  const old = folder({ "index.html": '<title>Old</title><section id="license-gate"><input id="license-key" placeholder="License key"></section><button data-paid="x">Export</button>' });
  assert.match(preflight(old, "index.html").map((c) => c.text).join("\n"), /replace_gate/);
  assert.ok(!preflight(old, "index.html", { name: "old-one", productName: "Old", priceUsd: 5, email: { domain: "mail.a.com" }, replace_gate: { remove: ["#license-gate"] } }).some((c) => c.level === "fail"));
});

test("initCommand writes only studio.json, never over an existing one, and lists questions when nobody can answer", async () => {
  const d = folder({ "index.html": DOODLE, "app.js": "x", "app.css": "x" });
  const first = await capture(() => initCommand([d, "--yes"]));
  assert.equal(first.code, 0);
  assert.deepEqual(fs.readdirSync(d).sort(), ["app.css", "app.js", "index.html", "studio.json"]);
  assert.match(first.out, /Wrote studio.json/);
  assert.match(first.out, /Questions for you/);
  assert.match(first.out, /placeholder/);
  const written = fs.readFileSync(path.join(d, "studio.json"), "utf8");
  const again = await capture(() => initCommand([d, "--yes", "--price", "40"]));
  assert.match(again.out, /already exists and is valid; it was not changed/);
  assert.equal(fs.readFileSync(path.join(d, "studio.json"), "utf8"), written);
  const forced = await capture(() => initCommand([d, "--yes", "--force", "--price", "40", "--domain", "mail.kids.example"]));
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, "studio.json"), "utf8")).priceUsd, 40);
  assert.doesNotMatch(forced.out, /Questions for you/);
});

test("init exits 1 with the problems named when the folder is not ready, and --json is machine readable", async () => {
  const d = folder({ "index.html": "<title>Bad</title><script>alert(1)</script>" });
  const r = await capture(() => initCommand([d, "--json"]));
  assert.equal(r.code, 1);
  const j = JSON.parse(r.out);
  assert.equal(j.ready, false);
  assert.ok(j.checks.some((c: { level: string; text: string }) => c.level === "fail" && /inline <script>/.test(c.text)));
  assert.ok(Array.isArray(j.questions));
});

test("mailto and external links are not export buttons; a gate and its inner inputs are one finding", () => {
  const d = folder({ "index.html": '<title>X</title><a href="mailto:support@x.com">support@x.com svg</a><section id="license-gate"><form id="license-form"><input id="license-key" placeholder="License key"></form></section>' });
  assert.deepEqual(inspectFolder(d).candidates, []);
  const fails = preflight(d, "index.html").filter((c) => c.level === "fail");
  assert.equal(fails.length, 1);
  assert.match(fails[0]!.text, /"#license-gate"/);
});
