/** Documents this program wrote are not the person's specification, and a new look is not looked for in the code. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { asksForNewLook, isOwnDocument } from "../src/requestScope.js";
import { userNamedFiles } from "../src/userFiles.js";

test("the program's own documents are told apart from the person's", () => {
  for (const own of ["design-system/MASTER.md", "design-system/screens.md", "security/SECURITY.md", "PROGRESS.md", "YIMPIM.md", "QA_REVIEW.md", ".\\design-system\\style.md"]) {
    assert.equal(isOwnDocument(own), true, own);
  }
  for (const theirs of ["BRIEF.md", "docs/spec.md", "README.md", "ROADMAP.md"]) assert.equal(isOwnDocument(theirs), false, theirs);
});

test("the request that went wrong asks for a new look; ordinary additions do not", () => {
  assert.ok(asksForNewLook("I am not a fan of the current design please redesign it better"));
  for (const yes of ["restyle the page", "give it a new look", "modernise the header", "please change the design"]) assert.ok(asksForNewLook(yes), yes);
  for (const no of ["add a contact form", "add skeleton screenshots", "fix the design system link", "make the header smaller on phones"]) assert.ok(!asksForNewLook(no), no);
});

test("it is wired in, and naming a file still reads it", () => {
  const src = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.ok(src.includes(".filter((d) => !isOwnDocument(d));"));
  assert.ok(src.includes("if (!reportOnly && !docs && asksForNewLook(text)) {"));
  assert.deepEqual(userNamedFiles("follow package.json", process.cwd()), ["package.json"]);
});
