import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { declarationProblems, injectLegalLinks, legalProblems, markdownToHtml, renderLegal, type LegalDeclaration } from "../src/studio/legal.js";
import { buildPlan } from "../src/studio/plan.js";
import { packageProduct, readManifest } from "../src/studio/package.js";
import { profileCommand, profilePath, profileProblems, readProfile, writeProfile, type Profile } from "../src/studio/profile.js";
import { studioCommand } from "../src/studio/status.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "legal-"));
const PROFILE: Profile = {
  legal_name: "Jordan Q. Example & Co",
  business_type: "sole proprietorship",
  mailing_address: "123 Maple Street",
  city_region_postal: "Toronto, ON M5V 2T6",
  country: "CA",
  governing_law: "Province of Ontario, Canada",
  support_email: "help_desk@example.test",
  privacy_email: "privacy@example.test",
};
const DECL: LegalDeclaration = { productName: "Plot Tidy", priceUsd: 49, legal_effective_date: "2026-12-06" };

function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  return fn().then(
    (code) => ((console.log = log), { code, out: lines.join("\n") }),
    (e) => ((console.log = log), Promise.reject(e)),
  );
}

const withHome = async <T>(fn: (home: string) => Promise<T> | T): Promise<T> => {
  const home = tmp();
  const was = process.env.YIMPIM_HOME;
  process.env.YIMPIM_HOME = home;
  try {
    return await fn(home);
  } finally {
    if (was === undefined) delete process.env.YIMPIM_HOME;
    else process.env.YIMPIM_HOME = was;
  }
};

test("the profile is stored under ~/.yimpim, for its owner alone, never inside a repo, and a problem names the field and not the value", async () => {
  await withHome((home) => {
    assert.equal(profilePath(), path.join(home, ".yimpim", "profile.json"));
    assert.equal(readProfile(), null);
    writeProfile(PROFILE);
    assert.deepEqual(readProfile(), PROFILE);
    if (process.platform !== "win32") assert.equal(fs.statSync(profilePath()).mode & 0o777, 0o600);
    const repo = tmp();
    fs.mkdirSync(path.join(repo, ".git"));
    assert.throws(() => writeProfile(PROFILE, path.join(repo, "profile.json")), /inside a project/);
    const bad = profileProblems({ ...PROFILE, country: "FR" as never, support_email: "not-an-email", legal_name: "Bad <b>name</b>" });
    assert.equal(bad.length, 3);
    assert.ok(!bad.join(" ").includes("not-an-email") && !bad.join(" ").includes("<b>"));
    assert.deepEqual(profileProblems({ ...PROFILE, privacy_email: "" }), ["privacy_email is missing"]);
  });
});

test("`studio profile` without a terminal is a check: it lists the fields that are set, never their values, and fails until the profile is complete", async () => {
  await withHome(async () => {
    const none = await capture(() => profileCommand(["--json"]));
    assert.equal(none.code, 1);
    assert.equal(JSON.parse(none.out).stored, false);
    const flags = ["--legal-name", PROFILE.legal_name, "--business-type", PROFILE.business_type, "--address", PROFILE.mailing_address, "--city", PROFILE.city_region_postal, "--country", "ca", "--governing-law", PROFILE.governing_law, "--support-email", PROFILE.support_email];
    const partial = await capture(() => profileCommand(flags));
    assert.equal(partial.code, 1);
    assert.equal(readProfile(), null);
    const done = await capture(() => profileCommand([...flags, "--privacy-email", PROFILE.privacy_email, "--json"]));
    assert.equal(done.code, 0);
    const j = JSON.parse(done.out);
    assert.equal(j.ready, true);
    assert.equal(j.set.length, 8);
    assert.ok(!done.out.includes("Maple") && !done.out.includes("example.test"));
    assert.equal(readProfile()!.country, "CA");
    const again = await capture(() => profileCommand(["--json"]));
    assert.equal(again.code, 0);
  });
});

test("nothing outside src/studio can read the profile, so no prompt can carry it", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const offenders: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/[.]ts$/.test(e.name) && !f.includes(`${path.sep}studio${path.sep}`) && /studio\/(profile|legal)(\.js)?["']|profile\.json/.test(fs.readFileSync(f, "utf8"))) offenders.push(f);
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

test("processor and region clauses are included only when declared, and defaults follow what the packager really uses", () => {
  const def = renderLegal(DECL, PROFILE)["privacy.html"]!;
  for (const yes of ["Paddle", "Cloudflare", "Resend", "PIPEDA"]) assert.match(def, new RegExp(yes));
  for (const no of ["Neon", "Sentry", "CCPA|California", "GDPR|European Economic Area"]) assert.doesNotMatch(def, new RegExp(no));
  const all = renderLegal({ ...DECL, processors: ["paddle", "neon", "sentry"], regions: ["US", "EU"], data_collected: ["email", "ip_address"] }, PROFILE)["privacy.html"]!;
  for (const yes of ["Neon", "Sentry", "California", "European Economic Area", "IP address"]) assert.match(all, new RegExp(yes));
  for (const no of ["Cloudflare", "Resend", "PIPEDA", "licence key and the order"]) assert.doesNotMatch(all, new RegExp(no));
  const local = renderLegal({ ...DECL, data_collected: ["none_local_only"] }, PROFILE)["privacy.html"]!;
  assert.match(local, /collects no personal information/);
  assert.doesNotMatch(local, /Your email address, given at checkout/);
});

test("the declarations are checked: refund days, lists, paddle always present, none_local_only alone, a real date", () => {
  assert.deepEqual(declarationProblems({}), []);
  assert.equal(declarationProblems({ refund_days: 0 }).length, 1);
  assert.equal(declarationProblems({ refund_days: 14.5 }).length, 1);
  assert.equal(declarationProblems({ processors: ["cloudflare"] }).length, 1);
  assert.equal(declarationProblems({ processors: ["paddle", "stripe" as never] }).length, 1);
  assert.equal(declarationProblems({ regions: ["JP" as never] }).length, 1);
  assert.equal(declarationProblems({ data_collected: ["none_local_only", "email"] }).length, 1);
  assert.equal(declarationProblems({ legal_effective_date: "2026-13-45" }).length, 1);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "studio.json"), JSON.stringify({ name: "plot-tidy", productName: "P", priceUsd: 5, email: { domain: "mail.example.test" }, refund_days: 30, regions: ["CA", "EU"] }));
  assert.equal(readManifest(dir).refund_days, 30);
  fs.writeFileSync(path.join(dir, "studio.json"), JSON.stringify({ name: "plot-tidy", productName: "P", priceUsd: 5, email: { domain: "mail.example.test" }, refund_days: -1 }));
  assert.throws(() => readManifest(dir), /refund_days/);
});

test("profile values and the declarations are put into all three pages, escaped, with nothing left over, and the same inputs give the same bytes", () => {
  const files = renderLegal({ ...DECL, refund_days: 30 }, PROFILE);
  assert.deepEqual(Object.keys(files).sort(), ["legal.css", "privacy.html", "refund.html", "terms.html"]);
  const terms = files["terms.html"]!;
  assert.match(terms, /Jordan Q\. Example &amp; Co/);
  assert.match(terms, /123 Maple Street, Toronto, ON M5V 2T6, Canada/);
  assert.match(terms, /laws of Province of Ontario, Canada/);
  assert.match(terms, /\$49 USD/);
  assert.match(terms, /within 30 days/);
  assert.match(terms, /<a href="mailto:help_desk@example.test">help_desk@example.test<\/a>/);
  assert.match(files["refund.html"]!, /<h1>Refund Policy<\/h1>/);
  assert.match(files["refund.html"]!, /30-day refund/);
  assert.match(files["privacy.html"]!, /privacy@example.test/);
  for (const [name, text] of Object.entries(files)) {
    assert.ok(!/\{\{|\}\}/.test(text), `${name} has a placeholder left`);
    assert.ok(!/<style|<script|\son[a-z]+=/i.test(text), `${name} would break the security policy`);
  }
  assert.deepEqual(renderLegal({ ...DECL, refund_days: 30 }, PROFILE), files);
  assert.equal(markdownToHtml("a <script>x</script> **b**"), "<p>a &lt;script&gt;x&lt;/script&gt; <strong>b</strong></p>");
  assert.equal(markdownToHtml("[x](javascript:alert(1))"), "<p>[x](javascript:alert(1))</p>");
});

test("the lint names a missing page, an unresolved placeholder and an unlinked footer", () => {
  const files: Record<string, string> = { ...renderLegal(DECL, PROFILE), "index.html": "<html><head></head><body><footer>hi</footer></body></html>" };
  const none = legalProblems(files, "index.html");
  assert.equal(none.length, 3);
  assert.ok(none.every((p) => /footer does not link to \/(terms|privacy|refund)/.test(p)));
  const linked = injectLegalLinks(files["index.html"]!);
  assert.deepEqual(legalProblems({ ...files, "index.html": linked }, "index.html"), []);
  assert.equal(injectLegalLinks(linked), linked);
  const dropped = { ...files, "index.html": linked };
  delete dropped["refund.html"];
  assert.match(legalProblems(dropped, "index.html").join("\n"), /\/refund is missing/);
  const noDate = renderLegal({ productName: "Plot Tidy", priceUsd: 49 }, PROFILE);
  assert.match(legalProblems({ ...noDate, "index.html": linked }, "index.html").join("\n"), /unresolved placeholders: \{\{EFFECTIVE_DATE\}\}/);
  const bare = injectLegalLinks("<html><head></head><body><main>x</main></body></html>");
  assert.match(bare, /<footer class="yp-legal-footer">[\s\S]*href="\/terms"[\s\S]*href="\/privacy"[\s\S]*href="\/refund"/);
  assert.match(bare, /href="\/legal\.css"/);
  const partly = injectLegalLinks('<body><footer><a href="/terms">Terms</a></footer></body><head></head>');
  assert.equal((partly.match(/href="\/terms"/g) ?? []).length, 1);
  assert.match(partly, /href="\/privacy"/);
});

function product(manifest: object = {}): string {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><title>Plot Tidy</title></head><body><main><button id="export-all">Export all</button></main></body></html>');
  fs.writeFileSync(path.join(dir, "studio.json"), JSON.stringify({ name: "plot-tidy", productName: "Plot Tidy", priceUsd: 49, email: { domain: "mail.example.test" }, lock: [{ selector: "#export-all" }], legal_effective_date: "2026-12-06", ...manifest }));
  return dir;
}

test("packaging with a profile adds the three pages, links them from the footer, and gives the same bundle every time", () => {
  const dir = product();
  const a = packageProduct(dir, { profile: PROFILE });
  for (const f of ["terms.html", "privacy.html", "refund.html", "legal.css"]) assert.equal(typeof a.files[f], "string", f);
  const page = a.files["index.html"] as string;
  for (const p of ["/terms", "/privacy", "/refund"]) assert.match(page, new RegExp(`href="${p}"`));
  assert.deepEqual(legalProblems(a.files, "index.html"), []);
  assert.doesNotThrow(() => buildPlan(a.input), "the plan's own asset and security-policy checks accept the generated pages");
  assert.deepEqual(packageProduct(dir, { profile: PROFILE }).files, a.files);
  assert.equal(packageProduct(dir).files["terms.html"], undefined);
  assert.match(packageProduct(product({ refund_days: 7 }), { profile: PROFILE }).warnings.join("\n"), /refund_days is 7/);
  assert.throws(() => packageProduct(product({ legal_effective_date: undefined }), { profile: PROFILE }), /unresolved placeholders: \{\{EFFECTIVE_DATE\}\}/);
});

test("`studio plan` stops when there is no business profile, and says how to make one", async () => {
  await withHome(async () => {
    const dir = product();
    const r = await capture(() => studioCommand(["plan", dir]));
    assert.equal(r.code, 1);
    assert.match(r.out, /no business profile yet/i);
    assert.match(r.out, /yimpim studio profile/);
    assert.ok(!fs.existsSync(path.join(dir, ".studio")));
  });
});
