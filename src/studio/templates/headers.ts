/** The security headers every product's page and service sends. One list, used for the Pages _headers file and in the Worker's code, so the two cannot differ. */
export const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' https://cdn.paddle.com; style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com; " +
    "style-src-elem 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='; style-src-attr 'unsafe-inline'; " +
    "frame-src 'self' https://buy.paddle.com https://sandbox-buy.paddle.com https://api.paddle.com https://sandbox-api.paddle.com; " +
    "connect-src 'self' https://buy.paddle.com https://sandbox-buy.paddle.com https://api.paddle.com https://sandbox-api.paddle.com; " +
    "img-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/** The Cloudflare Pages _headers file: the same headers on every path. */
export function headersFile(): string {
  return "/*\n" + Object.entries(SECURITY_HEADERS).map(([k, v]) => `  ${k}: ${v}`).join("\n") + "\n";
}
