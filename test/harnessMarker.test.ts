/**
 * What a model sees where the harness took a credential out must be unmistakably the harness's doing, never what an application's own masking prints, and the model is told so.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { HARNESS_MARKER_NOTE, MARK, redactForModel } from "../src/outputRedaction.js";
import { scrubCredentials } from "../src/redact.js";

// built at run time, as the note itself tells a model to do
const KEY = "sk-or-" + "v1-" + "0123456789abcdef".repeat(2);

describe("the marker is the harness's own", () => {
  test("a file's credential-shaped literal is replaced with a named harness marker", () => {
    const r = scrubCredentials(`secret = "${KEY}"`);
    assert.equal(r.text, 'secret = "[HIDDEN BY HARNESS: OpenRouter key]"');
    assert.ok(!r.text.includes("[REDACTED"));
  });
  test("command output carries the same kind of marker, and a plain [REDACTED] the program printed is left alone", () => {
    const out = redactForModel(`leaked ${KEY}\nmasked by the app: [REDACTED]\n`, {}, []);
    assert.ok(out.includes(MARK));
    assert.ok(!out.includes(KEY));
    assert.ok(out.includes("masked by the app: [REDACTED]"));
  });
  test("a key format the lint knows is marked with the harness's marker too", () => {
    const out = redactForModel("token " + "gh" + "p_" + "a".repeat(36), {}, []);
    assert.ok(out.includes(MARK), out);
    assert.ok(!out.includes("[REDACTED]"));
  });
});

describe("the model is told what the marker means", () => {
  test("the note says it is not broken data, not to copy it, to build values at run time, and what a plain [REDACTED] is", () => {
    for (const part of [/removed a credential/, /never treat a marker as missing or broken/i, /patch's search text/, /at run time/, /plain \[REDACTED\]/]) assert.match(HARNESS_MARKER_NOTE, part);
  });
});

describe("the Editor is told to prefer one script file over repeated inline programs", () => {
  test("the instruction is in the Editor's prompt", async () => {
    const { EDITOR_SYSTEM } = await import("../src/prompts.js");
    assert.match(EDITOR_SYSTEM, /belong in ONE\s+script file in the project/);
    assert.match(EDITOR_SYSTEM, /not a separate inline program/);
    assert.match(EDITOR_SYSTEM, /keep it OUTSIDE the tests folder/);
  });
});
