// Shared pieces for the pattern families. Every recipe and skeleton is written by us from measured structure; no third-party code or text is copied.
export const KIT_CSS = `:root{--r:10px;--pad:20px}*{box-sizing:border-box}
.k-wrap{max-width:1100px;margin:0 auto;padding:0 24px}
.k-eyebrow{margin:0;color:var(--muted);font:500 12px/1 system-ui;letter-spacing:.06em;text-transform:uppercase}
.k-h1{margin:0;color:var(--text);font:600 clamp(34px,4.6vw,64px)/1.04 system-ui;letter-spacing:-.035em;text-wrap:balance}
.k-h2{margin:0;color:var(--text);font:600 clamp(24px,3vw,36px)/1.1 system-ui;letter-spacing:-.025em}
.k-h3{margin:0;color:var(--text);font:600 16px/1.3 system-ui}
.k-p{margin:0;color:var(--muted);font:400 15px/1.55 system-ui}
.k-btn,.k-btn2{display:inline-flex;align-items:center;gap:8px;padding:10px 16px;border-radius:var(--r);font:600 14px/1 system-ui;border:1px solid var(--accent);background:var(--accent);color:var(--on-accent,var(--bg))}
.k-btn2{background:transparent;border-color:var(--border);color:var(--text)}
.k-card{padding:var(--pad);border:1px solid var(--border);border-radius:var(--r);background:var(--surface)}
.k-img{border:1px solid var(--border);border-radius:var(--r);background:var(--surface)}
.k-in{min-width:0;max-width:100%;height:40px;padding:0 12px;border:1px solid var(--border);border-radius:var(--r);background:var(--bg);color:var(--text);font:400 14px system-ui}
.k-pill{display:inline-block;padding:3px 10px;border-radius:999px;border:1px solid var(--border);color:var(--muted);font:500 12px system-ui}
.k-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums}
`;

// Product ids (all exist in assets/ui/products.json; a test checks).
export const G = {
  saas: ["saas-general", "micro-saas", "productivity-tool", "b2b-service", "remote-work-collaboration-tool"],
  data: ["analytics-dashboard", "financial-dashboard", "smart-home-iot-dashboard"],
  dev: ["knowledge-base-documentation", "design-system-component-library", "ai-chatbot-platform"],
  creative: ["portfolio-personal", "creative-agency", "photography-studio", "freelancer-platform"],
  commerce: ["e-commerce", "e-commerce-luxury", "marketplace-p2p", "subscription-box-service"],
  fin: ["fintech-crypto", "banking-traditional-finance", "insurance-platform", "financial-dashboard"],
  game: ["gaming", "video-streaming-ott", "music-streaming"],
  media: ["news-media-platform", "magazine-blog", "podcast-platform"],
  learn: ["online-course-e-learning", "educational-app", "job-board-recruitment"],
  life: ["healthcare-app", "fitness-gym-app", "mental-health-app", "restaurant-food-service"],
  social: ["social-media-app", "dating-app", "creator-economy-platform"],
};
export const all = (...g) => [...new Set(g.flatMap((x) => G[x]))];

// What each family was measured against, in words. Where nothing open-source was measured, the card says so.
export const EV = {
  nav: ["twenty Menu is position:sticky; dub page tabs use text-sm font-medium with a 1px neutral hairline", "250-file sweep: border-neutral-200 is the commonest hairline (23 files); sm/md/lg are the only breakpoints used (44/33/20)"],
  dock: ["magicui dock: backdrop-blur-md over a 10% tint, rounded-2xl container with rounded-full items"],
  drawer: ["dub nav-mobile: fixed full-width panel, h-14 header, lg:hidden, rounded-lg rows; magicui sheet: fixed edge panel with side variants and shadow-lg"],
  hero: ["magicui hero: text-5xl font-semibold tracking-tighter with lg:flex-row; twenty hero copy blocks capped at 672px and 591px", "121 flagship specs: display weight 500-700 in 80 of 121, tracking negative in 70 of 121, display about 4x body (median)"],
  bento: ["magicui bento-grid: grid-cols-3 with col-span cells, rounded-xl, hover reveal; twenty FeatureCard: columns 'auto minmax(0,1fr)'"],
  pricing: ["twenty PricingBoard: repeat(3, minmax(0,1fr)) falling back to 1fr; PlanCard: 1px transparent border recoloured on the featured plan; PlanTable columns 1.2fr 1fr 1fr 1fr"],
  table: ["dub logs-table: text-sm font-mono, filters stack to md:flex-row; dub sidebar-nav: grid '[rail] 1fr', border-l, rounded-lg items"],
  footer: ["twenty FooterNav: grid '1fr auto 1fr auto 1fr auto 1fr' with the auto tracks holding 1px separators"],
  proof: ["magicui marquee: flex-row track with repeated children for a seamless loop"],
  command: ["magicui command: input h-10, items h-9 rounded-md text-sm, group labels text-xs tracking-widest"],
  authored: ["authored from common interface conventions; no open-source example for this pattern was measured"],
};

export const mk = (slot, key, name, recipe, o) => ({
  id: `${slot}-${key}`,
  slot,
  name,
  recipe,
  tags: o.tags,
  products: o.products,
  surface: o.surface ?? "responsive",
  models: o.models ?? ["general"],
  evidence: o.ev ?? EV.authored,
  serif: o.serif === true,
  html: o.html.trim(),
  css: o.css.trim(),
});
