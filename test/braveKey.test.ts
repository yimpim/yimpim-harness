/**
 * The Brave Search key: kept apart from the OpenRouter key, checked live without showing it, and asked for like the OpenRouter key is.
 * Nothing here touches the real saved keys: the stores are exercised with a throwaway slot under a temporary home folder.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BRAVE_SLOT,
  OPENROUTER_SLOT,
  clearSecret,
  loadSecret,
  loadStoredSecret,
  readCredentialLines,
  storeSecret,
  withoutVariable,
  writeCredentialLines,
  type SecretSlot,
} from "../src/secrets.js";
import { BRAVE_SEARCH_URL, checkBraveKey, looksLikeBraveKey, maskBraveKey, sanitizeBrave } from "../src/venture/braveKey.js";
import { braveKeyCommand, offerBraveKey, BRAVE_PITCH } from "../src/venture/setup.js";
import { parseArgs } from "../src/cli.js";
import { DESKTOP_SLASH_COMMANDS } from "../src/slashCommands.js";
import { readPreferences } from "../src/venture/preferences.js";

/** Runs `fn` with a temporary home folder, so a saved key never lands in the real one. */
async function inTempHome<T>(fn: (home: string) => Promise<T> | T): Promise<T> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-brave-"));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    return await fn(home);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const KEY = "BSA" + "x".repeat(28);

test("the Brave key has a slot of its own, apart from the OpenRouter key's in every store", () => {
  assert.notEqual(BRAVE_SLOT.service, OPENROUTER_SLOT.service);
  assert.notEqual(BRAVE_SLOT.dpapiFile, OPENROUTER_SLOT.dpapiFile);
  assert.notEqual(BRAVE_SLOT.variable, OPENROUTER_SLOT.variable);
  assert.equal(BRAVE_SLOT.variable, "BRAVE_API_KEY");
  assert.equal(OPENROUTER_SLOT.service, "yimpim-openrouter", "the OpenRouter key stays where it always was");
  assert.equal(OPENROUTER_SLOT.dpapiFile, "credential.dpapi");
});

test("two keys in the owner-only file never overwrite or remove each other", async () => {
  await inTempHome(() => {
    writeCredentialLines([...withoutVariable(readCredentialLines(), "OPENROUTER_API_KEY"), "OPENROUTER_API_KEY=sk-or-one"]);
    writeCredentialLines([...withoutVariable(readCredentialLines(), "BRAVE_API_KEY"), `BRAVE_API_KEY=${KEY}`]);
    assert.deepEqual(readCredentialLines(), ["OPENROUTER_API_KEY=sk-or-one", `BRAVE_API_KEY=${KEY}`]);
    writeCredentialLines([...withoutVariable(readCredentialLines(), "OPENROUTER_API_KEY"), "OPENROUTER_API_KEY=sk-or-two"]);
    assert.deepEqual(readCredentialLines().sort(), [`BRAVE_API_KEY=${KEY}`, "OPENROUTER_API_KEY=sk-or-two"].sort(), "rotating one leaves the other");
    writeCredentialLines(withoutVariable(readCredentialLines(), "BRAVE_API_KEY"));
    assert.deepEqual(readCredentialLines(), ["OPENROUTER_API_KEY=sk-or-two"], "removing one leaves the other");
    writeCredentialLines(withoutVariable(readCredentialLines(), "OPENROUTER_API_KEY"));
    assert.equal(fs.existsSync(path.join(os.homedir(), ".yimpim", "credentials")), false, "the file goes when nothing is left in it");
  });
});

test("a key is saved, read back, overridden by its environment variable, and removed, in a slot made for the test", async () => {
  const slot: SecretSlot = { service: `yimpim-test-${process.pid}-${Date.now()}`, dpapiFile: `credential-test-${process.pid}.dpapi`, variable: `YIMPIM_TEST_KEY_${process.pid}`, label: "YIMPIM test key", name: "test key" };
  await inTempHome(() => {
    try {
      const backend = storeSecret(slot, "first-value");
      assert.ok(["keychain", "credential-manager", "secret-service", "file"].includes(backend));
      assert.equal(loadStoredSecret(slot).key, "first-value");
      storeSecret(slot, "second-value");
      assert.equal(loadStoredSecret(slot).key, "second-value", "saving again replaces it");
      process.env[slot.variable] = "from-the-shell";
      assert.deepEqual(loadSecret(slot), { key: "from-the-shell", backend: "env" }, "the environment variable wins");
      delete process.env[slot.variable];
      assert.equal(loadSecret(slot).key, "second-value");
    } finally {
      delete process.env[slot.variable];
      clearSecret(slot);
    }
    assert.equal(loadStoredSecret(slot).key, undefined, "removed from every store");
  });
});

test("a Brave key is recognised by its shape, shown masked, and never left in a message", () => {
  assert.equal(looksLikeBraveKey(KEY), true);
  assert.equal(looksLikeBraveKey("sk-or-v1-abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(looksLikeBraveKey("BSshort"), false);
  assert.equal(maskBraveKey(KEY), "BS••••xxxx");
  assert.equal(maskBraveKey("short"), "••••");
  assert.ok(!sanitizeBrave(`failed with ${KEY} in the header`, KEY).includes(KEY));
});

test("the live check says ok, rejected, out of quota or unreachable, sends the key only to Brave, and never returns it", async () => {
  const seen: { url: string; token: string | null }[] = [];
  const reply = (status: number, body = "") => (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), token: new Headers(init?.headers).get("X-Subscription-Token") });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  assert.deepEqual(await checkBraveKey(KEY, reply(200, "{}")), { status: "ok" });
  assert.equal(seen[0]!.url.startsWith(BRAVE_SEARCH_URL), true);
  assert.equal(seen[0]!.token, KEY);
  assert.equal((await checkBraveKey(KEY, reply(401))).status, "rejected");
  assert.equal((await checkBraveKey(KEY, reply(403))).status, "rejected");
  assert.equal((await checkBraveKey(KEY, reply(422, '{"error":{"code":"SUBSCRIPTION_TOKEN_INVALID"}}'))).status, "rejected");
  assert.equal((await checkBraveKey(KEY, reply(429, '{"error":{"code":"QUOTA_LIMITED"}}'))).status, "quota");
  assert.equal((await checkBraveKey(KEY, reply(429, "slow down"))).status, "ok", "a busy moment is not a bad key");
  const down = await checkBraveKey(KEY, (async () => {
    throw new Error(`connect failed for token ${KEY}`);
  }) as unknown as typeof fetch);
  assert.equal(down.status, "unreachable");
  assert.ok(!JSON.stringify(down).includes(KEY), "the key is not in what comes back");
  const odd = await checkBraveKey(KEY, reply(500));
  assert.equal(odd.status, "unreachable");
});

test("the first-time question does nothing where nobody can answer it, and writes nothing", async () => {
  await inTempHome(async (home) => {
    const out = path.join(home, "ventures");
    await offerBraveKey(out);
    assert.equal(fs.existsSync(out), false, "no preference file and no key: it never prompted");
    assert.deepEqual(readPreferences(out), {});
  });
  assert.match(BRAVE_PITCH, /\$5 a month in free credits/);
  assert.match(BRAVE_PITCH, /card is required at sign-up/);
});

test("`yimpim brave-key status` says whether a key is saved, masked, and where it comes from", async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  const saved = process.env.BRAVE_API_KEY;
  try {
    await inTempHome(async () => {
      delete process.env.BRAVE_API_KEY;
      assert.equal(await braveKeyCommand("status"), 0);
      process.env.BRAVE_API_KEY = KEY;
      assert.equal(await braveKeyCommand("status"), 0);
    });
  } finally {
    console.log = log;
    if (saved === undefined) delete process.env.BRAVE_API_KEY;
    else process.env.BRAVE_API_KEY = saved;
  }
  assert.match(lines[0]!, /No Brave Search key saved/);
  assert.match(lines[1]!, /BS••••xxxx \(BRAVE_API_KEY environment variable\)/);
  assert.ok(!lines.join("\n").includes(KEY), "the key itself is never printed");
  assert.equal(await braveKeyCommand("nonsense"), 1);
});

test("brave-key is a command, with help text, a slash command, and a place in the session", () => {
  const parsed = parseArgs(["brave-key", "status"]);
  assert.equal(parsed.command, "brave-key");
  assert.equal(parsed.sub, "status");
  assert.equal(parseArgs(["brave-key"]).command, "brave-key");
  assert.ok(DESKTOP_SLASH_COMMANDS.some((c) => c.cmd === "/brave-key"));
  const index = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /trimmed === "\/brave-key" \|\| trimmed\.startsWith\("\/brave-key "\)/);
  assert.match(index, /args\.command === "brave-key"/);
  const cli = fs.readFileSync("src/venture/cli.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(cli, /if \(!args\.buildFrom && !args\.noBrave\) await offerBraveKey\(args\.outDir\);/, "a run asks once, and a build from saved candidates never does");
  assert.doesNotMatch(cli.replace(/Brave key saved[^\n]*/g, ""), /process\.env\.BRAVE_API_KEY/, "the run reads the saved key, with the environment variable still first");
  assert.match(cli, /if \(!\(await enableVenture\(\)\)\)/);
});
