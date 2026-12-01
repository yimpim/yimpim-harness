/** A key must not reach a model provider, a command must not see this tool's keys, and calls go only to providers that keep no prompts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { redactForModel } from "../src/outputRedaction.js";
import { scrubbedEnv } from "../src/sandboxRunTest.js";
import { isDataPolicyMiss, tuneRequest } from "../src/requestTuning.js";

const ENV = { PATH: "/bin", OPENROUTER_API_KEY: "or-held-value-12345", GITHUB_TOKEN: "ghx-held-value-98765", NODE_ENV: "test" } as NodeJS.ProcessEnv;

test("a command's environment has none of this tool's keys or tokens", () => {
  const env = scrubbedEnv(ENV);
  assert.equal(env.OPENROUTER_API_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.PATH, "/bin");
});

test("command output loses every held secret, known key format and secret-named value", () => {
  const out = redactForModel(
    [
      "using or-held-value-12345 and ghx-held-value-98765",
      "sk-or-" + "v1-" + "abcdefghijklmnop1234567890",
      "DB_PASSWORD=hunter2hunter2",
      'export API_TOKEN="abcdefgh12345678"',
      "-----BEGIN " + "PRIVATE KEY-----\nMIIEvQ\n-----END " + "PRIVATE KEY-----",
      "build ok: 12 files",
    ].join("\n"),
    ENV
  );
  for (const leaked of ["or-held-value-12345", "ghx-held-value-98765", "abcdefghijklmnop1234567890", "hunter2hunter2", "abcdefgh12345678", "MIIEvQ"]) {
    assert.ok(!out.includes(leaked), `${leaked} is still there`);
  }
  assert.ok(out.includes("build ok: 12 files"), "ordinary output is untouched");
});

test("calls ask for providers that keep no prompts, unless that is turned off, and a miss is recognised", () => {
  assert.equal((tuneRequest("deepseek/deepseek-chat", "BUILDER", { safety: { denyDataCollection: true } }).provider as any).data_collection, "deny");
  assert.equal(tuneRequest("deepseek/deepseek-chat", "BUILDER", { safety: { denyDataCollection: false } }).provider, undefined);
  assert.ok(isDataPolicyMiss(404, '{"error":{"message":"No endpoints found matching your data policy"}}', true));
  assert.ok(!isDataPolicyMiss(404, "No endpoints found", false));
});

test("it is wired in: commands get the scrubbed environment and redacted output, and the setting defaults on", () => {
  const tools = fs.readFileSync("src/agentTools.ts", "utf8");
  assert.ok(tools.includes("scrubbedEnv(javaAwareEnv(probeJava()), passEnv)"));
  assert.ok(tools.includes("redactForModel(result.output, process.env, passEnv)"));
  assert.ok(fs.readFileSync("src/config.ts", "utf8").includes("denyDataCollection: z.boolean().default(true)"));
});

test("a name the person allowed is passed to commands and left in the output; the rest stays hidden", () => {
  const env = scrubbedEnv(ENV, ["github_token"]);
  assert.equal(env.GITHUB_TOKEN, "ghx-held-value-98765");
  assert.equal(env.OPENROUTER_API_KEY, undefined);
  const out = redactForModel("a ghx-held-value-98765 b or-held-value-12345", ENV, ["GITHUB_TOKEN"]);
  assert.ok(out.includes("ghx-held-value-98765") && !out.includes("or-held-value-12345"));
});

test("outbound events and logs lose keys, Bearer tokens and secret-named values, but keep ordinary words", async () => {
  const { redactDeep, redactOutbound } = await import("../src/outputRedaction.js");
  const google = "AIza" + "a".repeat(35);
  const proj = "sk-proj-" + "b".repeat(30);
  const supa = "sbp_" + "c".repeat(40);
  const out = redactDeep(
    { kind: "log", line: `Authorization: Bearer ${"d".repeat(30)} ${google} ${proj} ${supa}`, nested: ["DB_PASSWORD=hunter2hunter2", "or-held-value-12345"], n: 3 },
    ENV
  );
  const text = JSON.stringify(out);
  for (const leaked of [google, proj, supa, "d".repeat(30), "hunter2hunter2", "or-held-value-12345"]) assert.ok(!text.includes(leaked), `${leaked} is still there`);
  assert.equal(out.n, 3);
  assert.equal(redactOutbound("I forgot my password: please reset it", ENV), "I forgot my password: please reset it");
  const picture = "data:image/png;base64," + "QUJD".repeat(100_000);
  assert.equal(redactOutbound(picture, ENV), picture, "a picture is not searched");
  const blob = "iVBORw0KGgo".repeat(40_000);
  assert.equal(redactOutbound(blob, ENV), blob, "a long run of base64 is not searched");
  const trace = "Error: boom at app.js\n".repeat(30_000) + "token leaked: " + google + "\n" + "more output here\n".repeat(30_000);
  assert.ok(trace.length > 1_000_000);
  const cleaned = redactOutbound(trace, ENV);
  assert.ok(!cleaned.includes(google), "a huge log is still cleaned");
  assert.ok(cleaned.length > 1_000_000 - 100);
});

test("the extra secret files are on the denylist, and events and logs go through the sanitizer", async () => {
  const { isSensitiveName } = await import("../src/sensitivePaths.js");
  for (const p of [".dev.vars", "worker/.dev.vars.production", "supabase/.env"]) assert.ok(isSensitiveName(p), p);
  assert.ok(fs.readFileSync("src/remote/client.ts", "utf8").includes("payload = redactDeep(payload);"));
  for (const f of ["src/commandPanel.ts", "src/agentLoop.ts", "src/remote/control.ts"]) assert.match(fs.readFileSync(f, "utf8"), /redact(Deep|Outbound)\(/, f);
});
