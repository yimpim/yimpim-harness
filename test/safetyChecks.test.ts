/**
 * The Build Judge's checks for what makes a prototype look like a toy to a real buyer: invented proof, private data asked for, card forms, upload-first demos,
 * dead links and forms. Each fails on the pattern and passes on the honest version of the same page.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { safetyChecks } from "../src/venture/buildJudge.js";

const site = (page: string, scripts = "", readme = "") => ({ all: page + "\n" + scripts + "\n" + readme, page, scripts, readme });
const failed = (s: ReturnType<typeof site>): string[] => safetyChecks(s).filter((c) => !c.ok).map((c) => c.id);

const CLEAN = `<h1>Payroll file checker</h1><p>Runs in your browser. Nothing is uploaded or stored.</p><button id="sample">Try sample data</button><a href="#how">How it works</a><a href="https://pay.example/checkout">Buy</a><form id="f"><input name="rows"></form>`;
const CLEAN_JS = "document.getElementById('f').addEventListener('submit', e => e.preventDefault());";

describe("a page that is honest passes every check", () => {
  test("sample first, local processing, real links, a form that does something", () => {
    assert.deepEqual(failed(site(CLEAN, CLEAN_JS)), []);
  });

  test("saying there are none is not claiming there are some", () => {
    const page = CLEAN + "<p>No testimonials yet: this is a new product. We have no customers yet.</p>";
    assert.deepEqual(failed(site(page, CLEAN_JS)), []);
  });
});

describe("made-up proof fails", () => {
  test("testimonial sections, star ratings, and customer stories", () => {
    for (const html of [`<section class="testimonials"><blockquote>Saved me hours</blockquote></section>`, `<h2>What our customers say</h2>`, `<p>★★★★★ Great</p>`, `<p>Rated 4.8/5 by users</p>`, `<h3>Case study: Acme Co</h3>`]) {
      assert.ok(failed(site(CLEAN + html, CLEAN_JS)).includes("no_fake_proof"), html);
    }
  });

  test("trusted-by counts and join-N lines, in the page or the README", () => {
    for (const text of ["Trusted by 2,000+ accountants", "Join 500 teams", "Used by over 1,200 businesses", "Over 300 happy customers"]) {
      assert.ok(failed(site(CLEAN + `<p>${text}</p>`, CLEAN_JS)).includes("no_fake_counts"), text);
    }
    assert.ok(failed(site(CLEAN, CLEAN_JS, "Trusted by 90 shops")).includes("no_fake_counts"));
  });
});

describe("private data and payments", () => {
  test("a card or bank field on the page fails; a hosted checkout link does not", () => {
    assert.ok(failed(site(CLEAN + `<input name="cardNumber" placeholder="Card number">`, CLEAN_JS)).includes("no_raw_card"));
    assert.ok(failed(site(CLEAN + `<input autocomplete="cc-number">`, CLEAN_JS)).includes("no_raw_card"));
    assert.ok(failed(site(CLEAN + `<label>CVV <input></label>`, CLEAN_JS)).includes("no_raw_card"));
    assert.ok(!failed(site(CLEAN, CLEAN_JS)).includes("no_raw_card"));
  });

  test("an SSN field needs masking in the page's own code", () => {
    const page = CLEAN + `<input id="ssn" placeholder="SSN">`;
    assert.ok(failed(site(page, CLEAN_JS)).includes("ssn_masked"));
    assert.ok(!failed(site(page, CLEAN_JS + " function maskSsn(v){return v.replace(/\d(?=\d{4})/g,'•')}")).includes("ssn_masked"));
  });

  test("asking for a file or real data without a sample-first flow fails", () => {
    assert.ok(failed(site(`<h1>Tool</h1><input type="file">`, "")).includes("sample_first"));
    assert.ok(failed(site(`<h1>Tool</h1><p>Upload your payroll file to see the result.</p>`, "")).includes("sample_first"));
    // a sample button alone is not enough: it must also say files stay in the browser
    assert.ok(failed(site(`<h1>Tool</h1><button>Try sample data</button><input type="file">`, "")).includes("sample_first"));
    assert.ok(!failed(site(CLEAN + `<input type="file">`, CLEAN_JS)).includes("sample_first"));
  });
});

describe("links and forms that go nowhere", () => {
  test("href=# and empty or javascript: links with no handler fail; anchors with a target, id, role or data attribute do not", () => {
    assert.ok(failed(site(CLEAN + `<a href="#">Pricing</a>`, CLEAN_JS)).includes("no_dead_links"));
    assert.ok(failed(site(CLEAN + `<a href="">Docs</a><a href="javascript:void(0)">x</a>`, CLEAN_JS)).includes("no_dead_links"));
    assert.ok(!failed(site(CLEAN + `<a href="#" id="open-menu">Menu</a><a href="#" role="button">x</a><a href="#" data-action="copy">c</a><a href="#pricing">Pricing</a>`, CLEAN_JS)).includes("no_dead_links"));
  });

  test("a form with no action and no submit handler anywhere fails", () => {
    assert.ok(failed(site(`<h1>x</h1><form><input name="email"><button>Join</button></form>`, "")).includes("forms_work"));
    assert.ok(failed(site(`<h1>x</h1><form action="#"><input></form>`, "")).includes("forms_work"));
    assert.ok(!failed(site(`<h1>x</h1><form onsubmit="return calc()"><input></form>`, "")).includes("forms_work"));
    assert.ok(!failed(site(`<h1>x</h1><form action="https://forms.example/s"><input></form>`, "")).includes("forms_work"));
    assert.ok(!failed(site(`<h1>x</h1><form id="f"><input></form>`, CLEAN_JS)).includes("forms_work"));
  });

  test("an empty site yields no safety findings (the page check reports that)", () => {
    assert.deepEqual(safetyChecks(site("")), []);
  });
});

describe("the page is held to the spec's own list of rules it could not verify", () => {
  const spec = "## Rules and references\n- Filing format: UNVERIFIED, a draft approximation.";
  test("claiming compliance fails when the spec marks a rule unverified, and a draft wording passes", async () => {
    const { specChecks } = await import("../src/venture/buildJudge.js");
    const bad = specChecks(site("<h1>x</h1><p>Fully compliant with the state filing rules.</p>"), spec);
    assert.equal(bad[0]!.ok, false);
    assert.match(bad[0]!.issue ?? "", /draft approximation/);
    assert.equal(specChecks(site("<h1>x</h1><p>A draft of the filing fields, not checked against the official spec.</p>"), spec)[0]!.ok, true);
    assert.deepEqual(specChecks(site("<h1>x</h1><p>Fully compliant.</p>"), "## Rules\n- All VERIFIED."), [], "nothing to hold it to when every rule is verified");
    assert.deepEqual(specChecks(site("<h1>x</h1><p>Fully compliant.</p>"), ""), []);
  });
});

describe("what is not a claim that the product works alone, and not made-up proof", () => {
  test("'no server-render pass', 'no build step' and 'no server upload' describe how it is built or what is not uploaded, so the copy may say them", async () => {
    const { judgeChecks } = await import("../src/venture/buildJudge.js");
    const issues = (readme: string) => judgeChecks("saas", site("<h1>x</h1><p>Workspace and account</p>", "", readme)).filter((c) => !c.ok && c.id === "no_offline_claim");
    assert.equal(issues("No build step, no bundler, no server-render pass.").length, 0);
    assert.equal(issues("Your file is processed in the browser: no server upload.").length, 0);
    assert.equal(issues("It has no server-side storage of your files.").length, 0);
    // but a claim that the product needs no server still fails
    assert.equal(issues("No server needed, it just works.").length, 1);
    assert.equal(issues("Runs without a server.").length, 1);
  });

  test("a data table whose id or class says review is not a customer review, but a testimonial block still is", () => {
    assert.deepEqual(failed(site(CLEAN + '<table id="labor-review"><tr><td>1.2</td></tr></table><tbody id="labor-review-body"></tbody><h2>Review the packet</h2>', CLEAN_JS)), []);
    for (const html of ['<section class="testimonials">x</section>', '<div id="customer-reviews">x</div>', '<div class="review-card">x</div>', '<h2>Customer reviews</h2>', '<div class="star-rating">x</div>']) {
      assert.ok(failed(site(CLEAN + html, CLEAN_JS)).includes("no_fake_proof"), html);
    }
  });
});
