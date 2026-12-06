/**
 * The page's side of a licence key: checks the Ed25519 signature on a key with the public key the studio put in the page, using the browser's own crypto, with no network.
 * A key is PREFIX.payload.signature (payload and signature are base64url). It exposes window.YimpimLicence.verify(key) which resolves to
 * { ok: true, txn, iat } or { ok: false, reason }. The public key and prefix come from window.YP_LICENCE = { prefix, publicKey }, a small file the studio writes at deploy time.
 * Written without backslashes or template strings so it can be carried as plain text.
 */
export const LICENCE_CLIENT_FILE = "licence-client.js";

export const LICENCE_CLIENT_SOURCE = String.raw`(function () {
  "use strict";
  var enc = new TextEncoder();

  function fromBase64Url(text) {
    var s = String(text).split("-").join("+").split("_").join("/");
    while (s.length % 4 !== 0) s += "=";
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function verify(key) {
    var config = window.YP_LICENCE;
    if (!config || !config.publicKey || !config.prefix) return { ok: false, reason: "This copy has no licence key to check against." };
    if (!window.crypto || !window.crypto.subtle) return { ok: false, reason: "This browser cannot check licence keys." };
    var parts = String(key == null ? "" : key).trim().split(".");
    if (parts.length !== 3 || parts[0] !== config.prefix) return { ok: false, reason: "That is not a licence key for this product." };
    try {
      var publicKey = await window.crypto.subtle.importKey("raw", fromBase64Url(config.publicKey), { name: "Ed25519" }, false, ["verify"]);
      var good = await window.crypto.subtle.verify({ name: "Ed25519" }, publicKey, fromBase64Url(parts[2]), enc.encode(parts[1]));
      if (!good) return { ok: false, reason: "That key is not valid." };
      var claims = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
      if (!claims || claims.v !== 1) return { ok: false, reason: "That key is not valid." };
      return { ok: true, txn: String(claims.txn || ""), iat: Number(claims.iat) || 0, prod: String(claims.prod || "") };
    } catch (err) {
      return { ok: false, reason: "This browser cannot check that key (it may be too old to support Ed25519)." };
    }
  }

  window.YimpimLicence = { verify: verify };
})();
`;
