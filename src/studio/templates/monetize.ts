/**
 * The standard monetization layer a packaged product gets: a licence section on the page (buy button, key box, status), the script that opens Paddle's overlay and checks keys
 * offline, and a stylesheet that takes its look from the product's own design tokens. All of it is plain files served from the page itself (no inline scripts or style blocks),
 * so it passes the page's security policy.
 *
 * A product's own code decides what a licence unlocks. The layer gives it the state: the <html> element carries data-licensed="true" or "false", a "yimpim:licence" event fires
 * on change, and window.YimpimMonetize.isLicensed() answers. A manifest can also list selectors to lock until licensed. That is for the look of the page: a licence checked in
 * the browser can always be bypassed by someone who edits the page, so it stops honest use, not a determined copy.
 *
 * The script and the styles are written without backslashes or template strings so they can be carried as plain text.
 */

export const MONETIZE_MARKER = "<!-- yimpim:monetize -->";

export interface MonetizeOptions {
  productId: string;
  productName: string;
  /** e.g. "$79" */
  price: string;
  /** Extra selectors (a product's own buy buttons) that open the checkout. */
  triggers: string[];
  /** Selectors locked until licensed. */
  lock: { selector: string; mode: "hide" | "disable" }[];
}

const SELECTOR = /^[A-Za-z0-9_#.\[\]="':>+~*, -]{1,120}$/;
export const validSelector = (s: string): boolean => SELECTOR.test(s) && !s.includes("/*");

const esc = (t: string): string => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The file a page loads to learn its product's settings. Plain data in a script file (not inline), so it is part of the bundle and the plan hash. */
export function monetizeOptionsJs(o: MonetizeOptions): string {
  return `window.YP_MONETIZE = ${JSON.stringify({ productId: o.productId, productName: o.productName, price: o.price, triggers: o.triggers })};\n`;
}

/** The section put at the end of the page. */
export function monetizeSection(o: Pick<MonetizeOptions, "productName" | "price">): string {
  const name = esc(o.productName);
  const price = esc(o.price);
  return [
    MONETIZE_MARKER,
    '<section id="yp-monetize" class="yp-monetize" aria-labelledby="yp-title">',
    '  <div class="yp-card">',
    `    <h2 id="yp-title" class="yp-title">Unlock ${name}</h2>`,
    `    <p class="yp-lede">One payment of ${price}. Your licence key arrives by email and is checked on your own device, so it keeps working offline.</p>`,
    `    <button type="button" class="yp-button" data-yp-buy>Get the licence &middot; ${price}</button>`,
    '    <p id="yp-note" class="yp-note" role="status" aria-live="polite"></p>',
    '    <form id="yp-unlock-form" class="yp-form" novalidate>',
    '      <label for="yp-key" class="yp-label">Already bought it? Paste your licence key</label>',
    '      <input id="yp-key" class="yp-input" type="text" autocomplete="off" spellcheck="false" placeholder="Paste your key here" />',
    '      <p id="yp-error" class="yp-error" role="alert"></p>',
    '      <button type="submit" class="yp-button yp-button--secondary">Unlock</button>',
    "    </form>",
    '    <p id="yp-status" class="yp-status" role="status" aria-live="polite">Not unlocked yet</p>',
    "  </div>",
    "</section>",
    "",
  ].join("\n");
}

/** The stylesheet: the product's design tokens when it has them (the names are the common ones), plain fallbacks when not; plus the lock rules from the manifest. */
export function monetizeCss(lock: MonetizeOptions["lock"]): string {
  const rules = lock.map((l) => (l.mode === "hide" ? `html:not([data-licensed="true"]) ${l.selector} { display: none !important; }` : `html:not([data-licensed="true"]) ${l.selector} { opacity: 0.5; pointer-events: none; }`));
  return `/* The licence section, from the product's own tokens. Made by the studio; edit the product's tokens, not this file. */
.yp-monetize {
  --yp-accent: var(--color-accent, var(--color-primary, #3b5bdb));
  --yp-on-accent: var(--color-on-accent, var(--color-on-primary, #ffffff));
  --yp-bg: var(--color-surface, #ffffff);
  --yp-text: var(--color-text, #1b1f24);
  --yp-muted: var(--color-text-muted, #5b6470);
  --yp-border: var(--color-border, #dde1e6);
  --yp-danger: var(--color-danger, #b42318);
  --yp-success: var(--color-success, #067647);
  display: flex;
  justify-content: center;
  padding: 3rem 1rem;
  font-family: inherit;
}
.yp-card {
  width: 100%;
  max-width: 34rem;
  box-sizing: border-box;
  padding: 1.75rem;
  background: var(--yp-bg);
  color: var(--yp-text);
  border: 1px solid var(--yp-border);
  border-radius: 14px;
  text-align: center;
}
.yp-title { margin: 0 0 0.5rem; font-size: 1.5rem; line-height: 1.25; }
.yp-lede { margin: 0 0 1.25rem; color: var(--yp-muted); line-height: 1.55; }
.yp-button {
  appearance: none;
  display: inline-block;
  padding: 0.75rem 1.5rem;
  font: inherit;
  font-weight: 600;
  color: var(--yp-on-accent);
  background: var(--yp-accent);
  border: 2px solid var(--yp-accent);
  border-radius: 999px;
  cursor: pointer;
}
.yp-button:hover { filter: brightness(1.06); }
.yp-button:focus-visible, .yp-input:focus-visible { outline: 3px solid var(--yp-accent); outline-offset: 2px; }
.yp-button--secondary { color: var(--yp-accent); background: transparent; }
.yp-note { min-height: 1.4em; margin: 0.75rem 0 0; color: var(--yp-muted); font-size: 0.9rem; }
.yp-note:empty { display: none; }
.yp-form { margin-top: 1.5rem; padding-top: 1.25rem; border-top: 1px solid var(--yp-border); text-align: left; }
.yp-label { display: block; margin-bottom: 0.4rem; font-size: 0.9rem; font-weight: 600; }
.yp-input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.65rem 0.8rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.8rem;
  color: var(--yp-text);
  background: transparent;
  border: 1px solid var(--yp-border);
  border-radius: 8px;
}
.yp-error { min-height: 1.2em; margin: 0.35rem 0 0.75rem; color: var(--yp-danger); font-size: 0.85rem; }
.yp-status { margin: 1rem 0 0; font-size: 0.9rem; font-weight: 600; color: var(--yp-muted); text-align: center; }
html[data-licensed="true"] .yp-status { color: var(--yp-success); }
${rules.join("\n")}${rules.length ? "\n" : ""}`;
}

export const MONETIZE_JS_FILE = "yimpim-monetize.js";
export const MONETIZE_CSS_FILE = "yimpim-monetize.css";
export const MONETIZE_OPTIONS_FILE = "monetize-options.js";

/** Opens Paddle's overlay, checks pasted and stored keys with licence-client.js, and publishes the licensed state. */
export const MONETIZE_JS = String.raw`(function () {
  "use strict";
  var options = window.YP_MONETIZE || {};
  var root = document.documentElement;
  var STORAGE = "yp_licence_" + String(options.productId || "product");
  var listeners = [];
  var paddleReady = false;

  function byId(id) { return document.getElementById(id); }
  function text(id, value) { var el = byId(id); if (el) el.textContent = value; }

  function setLicensed(on) {
    root.setAttribute("data-licensed", on ? "true" : "false");
    text("yp-status", on ? "Licensed. Thank you!" : "Not unlocked yet");
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](on); } catch (err) { /* one listener must not stop the others */ }
    }
    try { document.dispatchEvent(new CustomEvent("yimpim:licence", { detail: { licensed: on } })); } catch (err) { /* old browser */ }
  }

  function verify(key) {
    var checker = window.YimpimLicence;
    if (!checker || typeof checker.verify !== "function") return Promise.resolve({ ok: false, reason: "Licence checking did not load. Reload the page and try again." });
    return checker.verify(key);
  }

  function openCheckout() {
    var config = window.YP_PADDLE;
    var priceId = window.YP_PADDLE_PRICE;
    if (!window.Paddle || !config || !config.token || !priceId) return false;
    try {
      if (!paddleReady) {
        if (config.env === "sandbox") window.Paddle.Environment.set("sandbox");
        window.Paddle.Initialize({
          token: config.token,
          eventCallback: function (event) {
            if (event && event.name === "checkout.completed") text("yp-note", "Payment received. Your licence key is on its way by email; paste it below.");
          }
        });
        paddleReady = true;
      }
      window.Paddle.Checkout.open({ items: [{ priceId: priceId, quantity: 1 }] });
      return true;
    } catch (err) {
      return false;
    }
  }

  function restore() {
    var key = null;
    try { key = window.localStorage.getItem(STORAGE); } catch (err) { key = null; }
    if (!key) return;
    /* A stored key is checked again on every load, so editing storage by hand unlocks nothing. */
    verify(key).then(function (result) { if (result.ok) setLicensed(true); });
  }

  function bind() {
    var selector = (options.triggers || []).concat(["[data-yp-buy]"]).join(",");
    var buttons = document.querySelectorAll(selector);
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function (event) {
        event.preventDefault();
        if (!openCheckout()) text("yp-note", "The checkout could not open. Check your connection and try again.");
      });
    }
    var form = byId("yp-unlock-form");
    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var input = byId("yp-key");
        var key = input ? String(input.value).trim() : "";
        text("yp-error", "");
        if (key.length < 20) { text("yp-error", "Paste the whole key from your receipt email."); return; }
        verify(key).then(function (result) {
          if (!result.ok) { text("yp-error", result.reason || "That key is not valid."); return; }
          try { window.localStorage.setItem(STORAGE, key); } catch (err) { /* storage is optional: it unlocks for this tab */ }
          setLicensed(true);
        });
      });
    }
  }

  window.YimpimMonetize = {
    isLicensed: function () { return root.getAttribute("data-licensed") === "true"; },
    onChange: function (fn) { if (typeof fn === "function") listeners.push(fn); }
  };

  function start() {
    root.setAttribute("data-licensed", "false");
    bind();
    restore();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
`;
