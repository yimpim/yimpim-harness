import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AuditLog } from "../src/studio/audit.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { rdapProvider } from "../src/studio/rdap.js";
import { SecretStore } from "../src/studio/secrets.js";
import { chooseNames, checkDomains, type DomainLookup } from "../src/venture/domains.js";
import { checkName, readIdentity, writeNameCheck } from "../src/venture/identity.js";
import { addIdea, findIdea, ideaCommand, listIdeas, readBacklog, recordRun } from "../src/venture/ideas.js";
import { conventionProblems, DEFAULT_CONVENTIONS, namingProblems, namingPrompt, readNaming } from "../src/venture/naming.js";
import { parseVentureArgs } from "../src/venture/cli.js";
import { parseIdeas } from "../src/venture/funnel.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "naming-"));
const capture = (fn: () => number): { code: number; out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    return { code: fn(), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
};

// ---------------------------------------------------------------------------------------------------------------- backlog

test("the backlog adds, lists, filters and marks ideas built, with ids that are never reused", () => {
  const file = path.join(tmp(), ".yimpim", "ideas.json");
  assert.deepEqual(readBacklog(file).ideas, []);
  const a = addIdea("  a tool that   tidies print plates ", ["Print", "b2b", "print"], file, () => new Date("2026-12-06T00:00:00Z"));
  assert.deepEqual({ id: a.id, text: a.text, tags: a.tags, status: a.status }, { id: "i1", text: "a tool that tidies print plates", tags: ["print", "b2b"], status: "open" });
  addIdea("keychain maker", [], file);
  assert.equal(listIdeas({}, file).length, 2);
  assert.deepEqual(listIdeas({ tag: "PRINT" }, file).map((i) => i.id), ["i1"]);
  assert.throws(() => addIdea("x", [], file), /few words/);
  assert.throws(() => addIdea("fine idea", ["Bad Tag!"], file), /tag is lower-case/);
  assert.throws(() => addIdea("y".repeat(700), [], file), /at most 600/);
  const done = recordRun("i1", { runId: "2026-12-06T10-00-00", slug: "plate-tidy" }, file);
  assert.equal(done!.status, "built");
  assert.deepEqual(done!.built!.slug, "plate-tidy");
  assert.deepEqual(listIdeas({ status: "open" }, file).map((i) => i.id), ["i2"]);
  recordRun("i2", { runId: "r2" }, file);
  assert.equal(findIdea("i2", file)!.status, "open");
  assert.equal(findIdea("i2", file)!.runs[0]!.outcome, "nothing");
  assert.equal(recordRun("i99", { runId: "x" }, file), undefined);
  fs.writeFileSync(file, JSON.stringify({ ideas: [{ id: "i7", text: "old one" }] }));
  assert.equal(addIdea("next one", [], file).id, "i8");
  fs.writeFileSync(file, "{nope");
  assert.throws(() => readBacklog(file), /not valid JSON/);
});

test("`idea add` and `idea list` print JSON a phone can read and append to, and plain lines for a person", () => {
  const file = path.join(tmp(), "ideas.json");
  const add = capture(() => ideaCommand(["add", "invoice", "nagger", "--tag", "money", "--json"], file));
  assert.equal(add.code, 0);
  const added = JSON.parse(add.out);
  assert.equal(added.ok, true);
  assert.equal(added.idea.id, "i1");
  assert.deepEqual(added.idea.tags, ["money"]);
  const list = JSON.parse(capture(() => ideaCommand(["list", "--json"], file)).out);
  assert.equal(list.ideas.length, 1);
  assert.equal(list.ideas[0].text, "invoice nagger");
  const bad = capture(() => ideaCommand(["add", "x", "--json"], file));
  assert.equal(bad.code, 1);
  assert.equal(JSON.parse(bad.out).ok, false);
  const plain = capture(() => ideaCommand(["list"], file));
  assert.match(plain.out, /i1\s+open\s+invoice nagger \[money\]/);
  assert.match(capture(() => ideaCommand(["add", "second idea"], file)).out, /--from-idea i2/);
  assert.equal(capture(() => ideaCommand(["list", "--status", "weird"], file)).code, 1);
  assert.equal(capture(() => ideaCommand(["nonsense"], file)).code, 2);
  assert.match(capture(() => ideaCommand(["list", "--status", "built"], path.join(tmp(), "none.json"))).out, /No ideas that are built/);
});

test("--from-idea seeds the run with the idea's text, and refuses a missing idea or a second seed", () => {
  const home = tmp();
  const was = process.env.YIMPIM_HOME;
  process.env.YIMPIM_HOME = home;
  try {
    const idea = addIdea("sticker sheet layout checker");
    const ok = parseVentureArgs(["--from-idea", idea.id, "--ideas-only"]);
    assert.ok(typeof ok !== "string");
    if (typeof ok !== "string") {
      assert.equal(ok.topic, "sticker sheet layout checker");
      assert.equal(ok.fromIdea, idea.id);
    }
    assert.match(String(parseVentureArgs(["--from-idea", "i42"])), /no idea "i42"/);
    assert.match(String(parseVentureArgs(["--from-idea", idea.id, "--topic", "x"])), /use one of them/);
    assert.match(String(parseVentureArgs(["--from-idea", idea.id, "--build", "2026-12-02T18-40-10/a-b"])), /use one of them/);
  } finally {
    if (was === undefined) delete process.env.YIMPIM_HOME;
    else process.env.YIMPIM_HOME = was;
  }
});

// ---------------------------------------------------------------------------------------------------------------- conventions

test("conventions take the defaults when the file is absent, merge a partial file, and ignore a bad one with the reason", () => {
  const dir = tmp();
  const file = path.join(dir, "naming.json");
  assert.deepEqual(readNaming(file), { conventions: DEFAULT_CONVENTIONS, problems: [] });
  assert.deepEqual(DEFAULT_CONVENTIONS, { maxWords: 2, maxLength: 18, bannedTerms: ["ai", "gpt", "buddy", "ninja", "hub"], style: "compound", tlds: [".com", ".app"] });
  fs.writeFileSync(file, JSON.stringify({ maxLength: 12, tlds: [".io"], bannedTerms: ["Pro"] }));
  const c = readNaming(file).conventions;
  assert.equal(c.maxLength, 12);
  assert.deepEqual(c.tlds, [".io"]);
  assert.deepEqual(c.bannedTerms, ["pro"]);
  assert.equal(c.maxWords, 2);
  fs.writeFileSync(file, JSON.stringify({ maxWords: 9, style: "weird", tlds: ["com"] }));
  const bad = readNaming(file);
  assert.deepEqual(bad.conventions, DEFAULT_CONVENTIONS);
  assert.match(bad.problems[0]!, /maxWords.*style.*tlds/);
  assert.equal(conventionProblems({ maxLength: 2 }).length, 1);
  fs.writeFileSync(file, "nope");
  assert.match(readNaming(file).problems[0]!, /could not be read/);
});

test("names are checked against the word limit, the length, the banned terms and the style", () => {
  const c = DEFAULT_CONVENTIONS;
  assert.deepEqual(namingProblems("ScrapFiler", c), []);
  assert.deepEqual(namingProblems("Scrap Filer", c), []);
  assert.match(namingProblems("Scrap Filer Daily", c).join(), /3 words and the limit is 2/);
  assert.match(namingProblems("Extraordinarily Long", c).join(), /20 characters and the limit is 18/);
  assert.match(namingProblems("Scrapfiler", c).join(), /compound/);
  assert.match(namingProblems("TidyAI", c).join(), /banned term "ai"/);
  assert.deepEqual(namingProblems("MainFrame", c), [], "ai inside a word is not the word ai");
  assert.match(namingProblems("NinjaFiler", c).join(), /"ninja"/);
  assert.match(namingProblems("Plate Hub", c).join(), /"hub"/);
  assert.deepEqual(namingProblems("Chubby Plates", c), [], "a short banned term only counts as a word of its own");
  const single = { ...c, style: "single-word" as const };
  assert.deepEqual(namingProblems("Scrapfiler", single), []);
  assert.match(namingProblems("ScrapFiler", single).join(), /single word/);
  assert.match(namingProblems("Scrap Filer", single).join(), /single word/);
  assert.deepEqual(namingProblems("Anything Goes", { ...c, style: "any" }), []);
  const prompt = namingPrompt(c);
  for (const w of ["at most 2 words", "18 characters", "ai, gpt, buddy, ninja, hub", ".com", "nameAlternatives"]) assert.ok(prompt.includes(w), w);
});

test("a rename follows the conventions, and the Inventor's alternatives are read from its reply", () => {
  assert.equal(checkName("Scrap Filer", []).ok, true);
  assert.equal(checkName("Scrap Filer Daily Pro", [], DEFAULT_CONVENTIONS).ok, false);
  const r = checkName("Ninja Filer", [], DEFAULT_CONVENTIONS);
  assert.ok(!r.ok && /naming rules.*ninja/.test(r.reason));
  assert.equal(checkName("Scrap Filer", ["scrapfiler"], DEFAULT_CONVENTIONS).ok, false);
  const reply = JSON.stringify({ ideas: [{ name: "Plate Tidy", nameAlternatives: ["PlateFix", "Spot Sheet", "x", "four", "five"], oneLiner: "o", audience: "a", painPoint: "p", pricing: "$49 one-time", mvpScope: "m", demo: "d", monetizationModel: "licensed_tool", valueMoat: "a capped free preview and a license key tied to an organisation or dealer ID" }] });
  assert.deepEqual(parseIdeas(reply)[0]?.nameAlternatives, ["PlateFix", "Spot Sheet", "x"]);
});

// ---------------------------------------------------------------------------------------------------------------- RDAP

const BOOT = { services: [[["com", "net"], ["https://rdap.verisign.test/com/v1/"]], [["app"], ["https://rdap.nic.test/"]], [["xyz"], ["http://insecure.test/"]]] };
const respond = (status: number, body: unknown = {}, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });

function gateway(fetchFn: typeof fetch, dir = tmp(), now?: () => number): { gw: Gateway; dir: string; audit: AuditLog; kill: KillSwitch } {
  const store = new SecretStore(path.join(dir, "secrets.json"));
  const audit = new AuditLog(path.join(dir, "audit.log"));
  const kill = new KillSwitch(path.join(dir, "KILL"));
  return { gw: new Gateway({ providers: [rdapProvider({ cacheFile: path.join(dir, "rdap-dns.json"), fetchFn, ...(now ? { now } : {}) })], store, audit, kill }), dir, audit, kill };
}
const lookup = async (gw: Gateway, domain: string): Promise<{ status: string; note?: string }> => {
  const r = await gw.call("rdap", "lookup", { domain });
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.result as { status: string; note?: string };
};

test("RDAP: 200 is registered, 404 is available, and the IANA list is fetched once and kept", async () => {
  const urls: string[] = [];
  const fetchFn = (async (u: string) => {
    urls.push(String(u));
    if (String(u).startsWith("https://data.iana.org/")) return respond(200, BOOT);
    return String(u).includes("taken") ? respond(200, { ldhName: "taken.com" }) : respond(404);
  }) as unknown as typeof fetch;
  const { gw, dir, audit } = gateway(fetchFn);
  assert.equal((await lookup(gw, "taken.com")).status, "registered");
  assert.equal((await lookup(gw, "freshname.com")).status, "available");
  assert.equal((await lookup(gw, "freshname.app")).status, "available");
  assert.deepEqual(urls, ["https://data.iana.org/rdap/dns.json", "https://rdap.verisign.test/com/v1/domain/taken.com", "https://rdap.verisign.test/com/v1/domain/freshname.com", "https://rdap.nic.test/domain/freshname.app"]);
  assert.ok(fs.existsSync(path.join(dir, "rdap-dns.json")));
  assert.equal(audit.entries().filter((e) => e.provider === "rdap" && e.outcome === "ok").length, 3);
});

test("RDAP: a rate limit, an unsupported ending, an insecure server and a network error are unknown, never an error", async () => {
  const net = { down: false };
  const fetchFn = (async (u: string) => {
    if (net.down) throw new Error("offline");
    if (String(u).startsWith("https://data.iana.org/")) return respond(200, BOOT);
    return String(u).includes("limited") ? respond(429) : respond(500);
  }) as unknown as typeof fetch;
  const { gw } = gateway(fetchFn);
  assert.deepEqual(await lookup(gw, "limited.com"), { domain: "limited.com", status: "unknown", note: "rate limited (429)" });
  assert.match((await lookup(gw, "broken.com")).note!, /HTTP 500/);
  assert.match((await lookup(gw, "thing.zzz")).note!, /unsupported ending/);
  assert.match((await lookup(gw, "thing.xyz")).note!, /unsupported ending/);
  assert.match((await lookup(gw, "bad name.com")).note!, /not a domain name/);
  net.down = true;
  assert.match((await lookup(gw, "offline.com")).note!, /network error: offline/);
  const cold = gateway(fetchFn);
  const r = await lookup(cold.gw, "nothing.net");
  assert.equal(r.status, "unknown");
  assert.match(r.note!, /IANA list/);
});

test("RDAP: an old cached IANA list still works offline, a redirect is followed only to a listed https server, and the kill switch stops it", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "rdap-dns.json"), JSON.stringify({ fetchedAt: 0, services: BOOT.services }));
  const seen: string[] = [];
  const fetchFn = (async (u: string) => {
    seen.push(String(u));
    if (String(u).startsWith("https://data.iana.org/")) throw new Error("offline");
    if (String(u).includes("verisign") && String(u).includes("hop.com")) return respond(302, {}, { location: "https://rdap.nic.test/domain/hop.com" });
    if (String(u).includes("evil.com")) return respond(302, {}, { location: "https://evil.example/steal" });
    return respond(404);
  }) as unknown as typeof fetch;
  const { gw, kill } = gateway(fetchFn, dir, () => 10 * 24 * 3600 * 1000);
  assert.equal((await lookup(gw, "hop.com")).status, "available");
  assert.match((await lookup(gw, "evil.com")).note!, /not an RDAP server from the IANA list/);
  assert.ok(!seen.some((u) => u.includes("evil.example")));
  kill.engage("test");
  const stopped = await gw.call("rdap", "lookup", { domain: "x1.com" });
  assert.ok(!stopped.ok && /stopped/.test(stopped.reason));
});

// ---------------------------------------------------------------------------------------------------------------- choosing

const fake = (taken: string[], unknownOnes: string[] = []): DomainLookup => async (d) => (unknownOnes.includes(d) ? { status: "unknown" } : { status: taken.includes(d) ? "registered" : "available" });

test("every configured ending is looked up, and the names weighed are recorded", async () => {
  const r = await checkDomains("Scrap Filer", DEFAULT_CONVENTIONS, fake(["scrapfiler.com"]));
  assert.deepEqual(r.map((x) => [x.domain, x.status]), [["scrapfiler.com", "registered"], ["scrapfiler.app", "available"]]);
});

test("the Inventor's name is kept when its .com is free; otherwise the first alternative that follows the rules and has a free .com wins", async () => {
  const idea = { name: "ScrapFiler", nameAlternatives: ["PlateTidy", "NinjaPlate", "Spot Sheet"] };
  const log: string[] = [];
  const [kept] = await chooseNames([idea], DEFAULT_CONVENTIONS, fake([]), (l) => log.push(l));
  assert.equal(kept!.name, "ScrapFiler");
  assert.equal(kept!.nameCheck!.domains[0]!.status, "available");
  assert.equal((kept as { nameAlternatives?: unknown }).nameAlternatives, undefined);
  const [swapped] = await chooseNames([idea], DEFAULT_CONVENTIONS, fake(["scrapfiler.com"]), (l) => log.push(l));
  assert.equal(swapped!.name, "PlateTidy");
  assert.deepEqual(swapped!.nameCheck!.considered.map((c) => [c.name, c.status]), [["ScrapFiler", "registered"], ["PlateTidy", "available"], ["NinjaPlate", "not checked"], ["Spot Sheet", "available"]]);
  assert.match(swapped!.nameCheck!.considered[2]!.problems.join(), /ninja/);
  assert.match(log.join("\n"), /"ScrapFiler" renamed "PlateTidy": scrapfiler.com is taken/);
  const [unk] = await chooseNames([idea], DEFAULT_CONVENTIONS, fake(["scrapfiler.com", "platetidy.com", "spotsheet.com"], ["spotsheet.com"]));
  assert.equal(unk!.name, "Spot Sheet", "unknown beats taken");
  const [allTaken] = await chooseNames([idea], DEFAULT_CONVENTIONS, fake(["scrapfiler.com", "platetidy.com", "spotsheet.com"]));
  assert.equal(allTaken!.name, "ScrapFiler", "all taken: the Inventor's own choice stays");
});

test("a name that breaks the rules is replaced by a valid alternative, and kept (with a note) when none is valid; with no lookup only the rules apply", async () => {
  const log: string[] = [];
  const [fixed] = await chooseNames([{ name: "Plate Hub Pro", nameAlternatives: ["PlateTidy"] }], DEFAULT_CONVENTIONS, undefined, (l) => log.push(l));
  assert.equal(fixed!.name, "PlateTidy");
  assert.equal(fixed!.nameCheck, undefined);
  const [stuck] = await chooseNames([{ name: "Plate Hub Pro" }], DEFAULT_CONVENTIONS, fake([]), (l) => log.push(l));
  assert.equal(stuck!.name, "Plate Hub Pro");
  assert.match(log.join("\n"), /breaks the naming rules/);
});

test("what was looked up is kept in the idea's identity file, and survives a rename", () => {
  const dir = tmp();
  const check = { name: "ScrapFiler", considered: [], domains: [{ domain: "scrapfiler.com", status: "available" as const }], checkedAt: "2026-12-06T00:00:00Z" };
  writeNameCheck(dir, "scrapfiler", check);
  const id = readIdentity(dir)!;
  assert.equal(id.slug, "scrapfiler");
  assert.equal(id.name, "ScrapFiler");
  assert.deepEqual(id.domains!.domains[0], { domain: "scrapfiler.com", status: "available" });
});

test("a mistyped or incomplete --from-idea is an error, never a quiet unseeded run", () => {
  assert.match(String(parseVentureArgs(["--from", "idea", "i1"])), /no --from flag.*--from-idea/);
  assert.match(String(parseVentureArgs(["--from-idea"])), /needs an idea id/);
  assert.match(String(parseVentureArgs(["--from-idea", "--ideas-only"])), /needs an idea id/);
});
