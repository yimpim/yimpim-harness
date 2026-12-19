/** The QA gate names the missing asset, a first web scaffold gets pins and an icon link, and coverage stays short. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { consoleDefect } from "../src/visualProbes.js";
import { faviconNote, isWebProject, pinnedLibrariesSection } from "../src/webScaffold.js";
import { isGeneratedDocPath, isHarnessArtifactPath } from "../src/staticQa.js";

const src = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const NOT_FOUND = "Failed to load resource: the server responded with a status of 404 (Not Found)";

test("a 404 console error names the missing URL", () => {
  assert.equal(consoleDefect(NOT_FOUND, "http://localhost:4173/favicon.ico", "http://localhost:4173/"), "Console error: 404 Not Found for /favicon.ico");
  assert.equal(consoleDefect(NOT_FOUND, "https://cdn.example.com/a.js", "http://localhost:4173/"), "Console error: 404 Not Found for https://cdn.example.com/a.js");
  assert.equal(consoleDefect("TypeError: x is undefined", "http://localhost/app.js"), "Console error: TypeError: x is undefined");
  assert.equal(consoleDefect(NOT_FOUND), `Console error: ${NOT_FOUND}`);
});

test("pinned versions are read from YIMPIM.md for the Planner", () => {
  const md = "# YIMPIM\n\nPre-verified libraries (use exactly these versions):\n- npm:react 19.3.1\n- npm:vite 8.3.8\nTools missing on this machine: x\n";
  const section = pinnedLibrariesSection(md);
  assert.match(section, /- npm:react 19\.3\.1\n- npm:vite 8\.3\.8/);
  assert.doesNotMatch(section, /Tools missing/);
  assert.equal(pinnedLibrariesSection("# nothing here"), "");
  assert.equal(pinnedLibrariesSection(undefined), "");
});

test("only web projects get the icon rule, and only until index.html has an icon link", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-web-"));
  try {
    assert.match(faviconNote(dir, "Scaffold a Vite + React portfolio website"), /<link rel="icon" href="data:," \/>/);
    assert.equal(faviconNote(dir, "Add a Rust CLI command"), "");
    assert.equal(faviconNote(dir, "Add a screen to the React Native app"), "");
    fs.writeFileSync(path.join(dir, "index.html"), "<head></head>");
    assert.equal(isWebProject(dir, "tidy up"), true);
    assert.notEqual(faviconNote(dir, "tidy up"), "");
    fs.writeFileSync(path.join(dir, "index.html"), '<head><link rel="icon" href="/logo.svg" /></head>');
    assert.equal(faviconNote(dir, "tidy up"), "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("generated and design documents are not reviewed as code, but are still part of commits", () => {
  for (const p of ["YIMPIM.md", "QA_REVIEW.md", "design-system/MASTER.md", "design-system\\tokens.json"]) assert.equal(isGeneratedDocPath(p), true, p);
  for (const p of ["README.md", "src/design-system.ts", "package.json"]) assert.equal(isGeneratedDocPath(p), false, p);
  assert.equal(isHarnessArtifactPath("design-system/MASTER.md"), false, "the commit rules are unchanged");
});

test("the coverage line is counts only, the full review stays off the phone, and both prompts carry the rules", () => {
  const vt = src("src/verifierTools.ts");
  assert.match(vt, /detail: coverageCounts\(review\.findings\)( [+] looked)?,/);
  assert.match(vt, /logLocal\(\`\[QA\] Static review \(full\):/);
  const idx = src("src/index.ts");
  assert.match(idx, /pinnedLibrariesSection\(readContextFile\(repoRoot\)\)\}\$\{faviconNote\(repoRoot, instructions\)\}/);
  assert.match(idx, /\$\{instructions\}\$\{faviconNote\(repoRoot, instructions\)\}\`;/);
});
