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
  assert.match(cli, /if \(!args\.buildFrom && !args\.noBrave && !hooks\.unattended\) await offerBraveKey\(args\.outDir\);/, "a run asks once, and a build from saved candidates or a run started from a phone never does");
  assert.doesNotMatch(cli.replace(/Brave key saved[^\n]*/g, ""), /process\.env\.BRAVE_API_KEY/, "the run reads the saved key, with the environment variable still first");
  assert.match(cli, /if \(hooks\.unattended \|\| !\(await enableVenture\(\)\)\)/);
});

// ------------------------------------------------------------------------------------------------ /venture

import { ventureCommand, ventureEnabled } from "../src/venture/setup.js";

/** Runs `fn` in a temporary home and a temporary working folder (so no project settings file is found), and returns what it printed. */
async function venture(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  const cwd = process.cwd();
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  console.error = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await inTempHome(async (home) => {
      const work = path.join(home, "work");
      fs.mkdirSync(work);
      process.chdir(work);
      try {
        await fn();
      } finally {
        process.chdir(cwd);
      }
    });
  } finally {
    console.log = log;
    console.error = err;
  }
  return lines.join("\n");
}

test("/venture on and off switch it, status says where it stands, and the setting is the one `config set` writes", async () => {
  const saved = process.env.BRAVE_API_KEY;
  delete process.env.BRAVE_API_KEY;
  try {
    const out = await venture(async () => {
      assert.equal(ventureEnabled(), false);
      assert.equal(await ventureCommand(["status"]), 0);
      assert.equal(await ventureCommand(["on"]), 0);
      assert.equal(ventureEnabled(), true);
      const written = path.join(os.homedir(), ".yimpim", "config.yaml");
      assert.match(fs.readFileSync(written, "utf8"), /venture:\s*\n\s+enabled: true/);
      assert.equal(await ventureCommand(["status"]), 0);
      assert.equal(await ventureCommand(["off"]), 0);
      assert.equal(ventureEnabled(), false);
    });
    assert.match(out, /Venture Studio is off\.\nSpending cap: \$6\.00 a run \(\$5\.00 for building\)\. Change it with \/venture\.\nBrave Search key: none saved/);
    assert.match(out, /Venture Studio is on\. \(written to [^)]*config\.yaml\)/);
    assert.match(out, /Venture Studio is on\.\nSpending cap/);
    assert.match(out, /Venture Studio is off\. \(written/);
  } finally {
    if (saved !== undefined) process.env.BRAVE_API_KEY = saved;
  }
});

test("/venture with nothing after it asks for what is missing, and where nobody can answer it just lists what it can do", async () => {
  const out = await venture(async () => {
    assert.equal(await ventureCommand([]), 0);
    assert.equal(ventureEnabled(), false, "nothing was switched on without being asked");
    assert.equal(await ventureCommand(["help"]), 0);
    assert.equal(await ventureCommand(["nonsense"]), 1);
  });
  assert.match(out, /\/venture run \[flags\]\s+Start a run/);
  assert.match(out, /Unknown option "nonsense"/);
});

test("/venture run hands the rest to the venture runner, and its flags work the same either way", async () => {
  const out = await venture(async () => {
    assert.equal(await ventureCommand(["run", "--help"]), 0);
    assert.equal(await ventureCommand(["--help"]), 0, "flags alone start a run too");
    assert.equal(await ventureCommand(["run", "--budget", "0"]), 1);
  });
  assert.match(out, /Usage: npm run venture/);
  assert.match(out, /--budget must be a number of dollars/);
});

test("/venture is a slash command, a shell command with its own flags, and the off message points at it", () => {
  assert.ok(DESKTOP_SLASH_COMMANDS.some((c) => c.cmd === "/venture"));
  const index = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /trimmed === "\/venture" \|\| trimmed\.startsWith\("\/venture "\)/);
  assert.match(index, /if \(process\.argv\[2\] === "venture"\) \{\n\s+const \{ ventureCommand \} = await import\("\.\/venture\/setup\.js"\);/);
  const cli = fs.readFileSync("src/venture/cli.ts", "utf8");
  assert.match(cli, /Turn it on with: \/venture in a session, yimpim venture on, or yimpim config set venture\.enabled true/);
});

// ------------------------------------------------------------------------------------------------ the spending cap

import { COST_EXAMPLES, describeBudget, parseBudgetInput, phoneMayRun, savedBudget } from "../src/venture/setup.js";
import { parseVentureArgs } from "../src/venture/cli.js";
import { ConfigSchema } from "../src/config.js";
import { availableSettings, findSetting, writeSetting } from "../src/settings.js";

test("the split is explained in percentages that add up, with real figures from our runs", () => {
  const six = describeBudget(6, 5);
  assert.match(six, /capped at \$6\.00/);
  assert.match(six, /Building\s+\$5\.00\s+\(83%\)/);
  assert.match(six, /Finding ideas\s+\$0\.75\s+\(13%\)/);
  assert.match(six, /Launch kits\s+\$0\.25\s+\( 4%\)/);
  assert.match(six, /\$0\.19-\$0\.40/);
  assert.match(six, /\$0\.76 \(a one-page checker\) to \$2\.03 \(a larger tool\)/);
  assert.match(six, /never goes over/);
  assert.deepEqual([COST_EXAMPLES.discovery, COST_EXAMPLES.build], [[0.19, 0.4], [0.76, 2.03]]);
  const small = describeBudget(3);
  assert.match(small, /Building\s+\$1\.20\s+\(40%\)/);
  assert.match(small, /Finding ideas\s+\$1\.20\s+\(40%\)/);
  assert.match(small, /Launch kits\s+\$0\.60\s+\(20%\)/);
  assert.match(small, /under \$6 is split in proportion/);
  for (const [t, b] of [[6, 5], [10, 7], [20, 12], [3, undefined], [2.5, undefined]] as const) {
    const text = describeBudget(t, b);
    const amounts = [...text.matchAll(/(?:Building|Finding ideas|Launch kits)\s+\$([0-9.]+)/g)].map((m) => Number(m[1]));
    assert.equal(amounts.length, 3);
    assert.ok(Math.abs(amounts.reduce((a, c) => a + c, 0) - t) < 0.02, `${t}/${b}: ${amounts}`);
  }
  assert.match(describeBudget(7, 1.5), /may be too small for a larger build/);
  assert.match(describeBudget(7, 3), /covers one build of either kind/);
});

test("a typed cap is checked: from $2 to $500, and the build allowance must leave a dollar for the rest", () => {
  assert.deepEqual(parseBudgetInput("6", "5"), { ok: true, total: 6, build: 5 });
  assert.deepEqual(parseBudgetInput("$12", "$8.5"), { ok: true, total: 12, build: 8.5 });
  assert.deepEqual(parseBudgetInput("3"), { ok: true, total: 3 });
  for (const bad of ["1", "0", "-5", "501", "abc", ""]) assert.equal(parseBudgetInput(bad).ok, false, bad);
  const tight = parseBudgetInput("6", "5.5");
  assert.equal(tight.ok, false);
  assert.match((tight as { reason: string }).reason, /at least \$1\.00 outside the build allowance[^]*\$5\.00 at most/);
  assert.equal(parseBudgetInput("6", "0").ok, false);
  assert.equal(parseBudgetInput("6", "x").ok, false);
});

test("the cap and the build allowance are settings, offered once Venture Studio is on, and the run takes them as its defaults", () => {
  assert.deepEqual([ConfigSchema.parse({}).venture.budget, ConfigSchema.parse({}).venture.buildBudget], [6, 5]);
  assert.throws(() => ConfigSchema.parse({ venture: { budget: 1 } }));
  assert.ok(findSetting("venture.budget") && findSetting("venture.buildBudget"));
  const keys = (on: boolean) => availableSettings(ConfigSchema.parse({ venture: { enabled: on } })).map((s) => s.key);
  assert.ok(!keys(false).includes("venture.budget") && keys(true).includes("venture.budget") && keys(true).includes("venture.buildBudget"));
  const mine = parseVentureArgs([], { budget: 10, buildBudget: 7 });
  assert.ok(typeof mine === "object" && mine.budget === 10 && mine.buildBudget === 7);
  const flag = parseVentureArgs(["--budget", "20"], { budget: 10, buildBudget: 7 });
  assert.ok(typeof flag === "object" && flag.budget === 20 && flag.buildBudget === 7, "a run's own cap keeps the saved allowance");
  const small = parseVentureArgs(["--budget", "3"], { budget: 10, buildBudget: 7 });
  assert.ok(typeof small === "object" && small.budget === 3 && small.buildBudget === undefined, "too small for it: split in proportion");
  const own = parseVentureArgs(["--budget", "8", "--build-budget", "6"], { budget: 10, buildBudget: 7 });
  assert.ok(typeof own === "object" && own.budget === 8 && own.buildBudget === 6);
  const plain = parseVentureArgs([]);
  assert.ok(typeof plain === "object" && plain.budget === 6 && plain.buildBudget === 5, "with nothing saved, the same defaults as before");
});

test("a saved cap is read back, and /venture status says what it is", async () => {
  const saved = process.env.BRAVE_API_KEY;
  delete process.env.BRAVE_API_KEY;
  try {
    const out = await venture(async () => {
      assert.deepEqual(savedBudget(), { total: 6, build: 5 });
      assert.equal(await ventureCommand(["on"]), 0);
      const written = path.join(os.homedir(), ".yimpim", "config.yaml");
      writeSetting(written, "venture.budget", 12);
      writeSetting(written, "venture.buildBudget", 9);
      assert.deepEqual(savedBudget(), { total: 12, build: 9 });
      assert.equal(await ventureCommand(["status"]), 0);
      writeSetting(written, "venture.budget", 4);
      assert.deepEqual(savedBudget(), { total: 4, build: undefined }, "a cap that leaves less than a dollar beyond the allowance is split in proportion");
    });
    assert.match(out, /Spending cap: \$12\.00 a run \(\$9\.00 for building\)\. Change it with \/venture\./);
  } finally {
    if (saved !== undefined) process.env.BRAVE_API_KEY = saved;
  }
});

test("from the phone, /venture may only say status, on, off or help: anything that asks at the terminal or starts a run waits for the computer", () => {
  for (const ok of [["status"], ["on"], ["OFF"], ["help"], ["topic", "list", "--json"], ["topic", "add", "x"]]) assert.equal(phoneMayRun(ok), true, ok.join(" "));
  for (const no of [[], ["setup"], ["run"], ["run", "--budget", "6"], ["--remote"], ["topic"], ["topic", "delete"], ["nonsense"]]) assert.equal(phoneMayRun(no), false, no.join(" "));
  const index = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /if \(cameFromPhone\(\) && !phoneMayRun\(words\)\)/);
  assert.match(index, /if \(cameFromPhone\(\) && sub !== "status"\)/, "a Brave key is never typed over the phone link");
  assert.match(index, /runControl\.onQuestionAnswered\(\(q, _answer, by\) => \{\n\s+if \(q\.idle\) idleAnswerSource = by;/);
});
