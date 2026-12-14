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

// What each family rests on, in words.
export const EV = {
  nav: ["sticky 56px bars with a 1px hairline and 13-14px labels recur across the interfaces measured", "hairlines in a neutral grey are the commonest border; sm, md and lg are the only breakpoints in use (44, 33 and 20 of 250 files)"],
  dock: ["floating glass bars use a blur of about 12px over a 10-30% tint, a rounded-2xl container and fully rounded items"],
  drawer: ["mobile menus are a fixed full-width panel under a 56px bar, hidden from the lg breakpoint, with 44px rows; edge sheets add side variants and a large shadow"],
  hero: ["display headlines are weight 500-700 in about two thirds of the specs measured, tracked tight, and about four times the body size; copy blocks are capped near 590-670px", "display weight 500-700 in 80 of 121 specs, negative tracking in 70 of 121, display about 4x body (median)"],
  bento: ["bento grids are three columns with column-span cells, rounded-xl cards and a hover reveal; icon-and-text cells use an auto track and a flexible one"],
  pricing: ["pricing is three equal flexible columns that fall back to one, with a transparent 1px border recoloured on the featured plan; comparison tables give the label column about 1.2 parts to 1"],
  table: ["dense tables use 13-14px text with a monospace column; filters stack to a row from md; side navigation is a rail column plus a panel with a hairline between"],
  footer: ["link columns are separated by 1px lines held in their own narrow grid tracks, so the columns stay equal"],
  proof: ["logo rows are a single flex track with its items repeated for a seamless loop"],
  command: ["command palettes use a 40-44px input, 36px rows, 13-14px text and small widely-spaced group labels"],
  authored: ["authored from common interface conventions"],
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
