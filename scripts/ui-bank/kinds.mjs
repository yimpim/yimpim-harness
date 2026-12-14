// The bank's taxonomy: a small set of KINDS of product, one level above "dog groomer" or "trading cards". A look is chosen for a kind (or two), never for
// one narrow product. Every product row maps to one or two kinds; free text (an idea, a request) is matched to kinds by the words below.
//
// `local` is a real-world service people book, visit or phone; `software` is anything digital that people use (the apps, tools and platforms);
// `data` is an overlay for products whose heart is a dashboard, a table or a monitor; the rest are what their names say.
export const KINDS = [
  { id: "local_service", label: "Local and real-world services", about: "a business people book, visit or phone: groomers, clinics, trades, restaurants, hotels, studios, venues; trust, hours, location and booking come first",
    words: /\b(groom\w*|salon|barber\w*|spa|massage|clinic|dentist|dental|vet|veterinar\w*|plumb\w*|electrician|cleaners?|cleaning|landscap\w*|locksmith|handyman|mechanic|garage|daycare|childcare|nanny|babysit\w*|restaurant|cafe|bakery|brewery|winery|catering|florist|gym|yoga|pilates|dog|pets?|walker|boarding|laundry|movers?|removals?|storage|booking|appointments?|wedding\w*|hotel|hostel|b&b|venue|plumber|physio\w*|chiropract\w*|tattoo|nails?|photobooth|taxi|courier)\b/i },
  { id: "software", label: "Digital services and software", about: "a product people use on a screen: SaaS, tools, apps, platforms, AI, developer tools; the interface and the reason to subscribe come first",
    words: /\b(saas|software|app|apps|platform|tool|tools|automation|workflow|crm|erp|ai|assistant|chatbot|plugin|extension|developers?|sdk|api|cli|devops|subscription|dashboard|productivity|integration|no-code|low-code)\b/i },
  { id: "data", label: "Dashboards and data", about: "the product is a dashboard, a table or a monitor: analytics, reporting, logs, status, inventory; density and clarity come first",
    words: /\b(analytics|dashboards?|metrics|kpis?|reporting|reports|monitor\w*|telemetry|logs?|inventory|status page|bi|insights?|fleet|iot)\b/i },
  { id: "commerce", label: "Online shops and marketplaces", about: "something is sold: stores, marketplaces, trading cards, merch, digital downloads; products and the path to checkout come first",
    words: /\b(shop|shops|store|stores|e-?commerce|marketplace|sales?|sell\w*|buy\w*|cart|checkout|merch|catalog\w*|collectibles?|trading cards?|cards?|vintage|thrift|resale|auction|classifieds|dropship\w*|wholesale|retail\w*|boutique|subscription box)\b/i },
  { id: "portfolio", label: "Portfolios and creative services", about: "the work is the pitch: photographers, designers, agencies, studios, artists, freelancers; images and credibility come first",
    words: /\b(portfolio|photograph\w*|videograph\w*|filmmaker|designer|illustrat\w*|artist|studio|agency|freelanc\w*|creative|showreel|gallery|architect\w*|interior|copywrit\w*|brand\w*|creator|musician|band)\b/i },
  { id: "media", label: "Publishing, media and entertainment", about: "people read, watch or listen: news, magazines, newsletters, podcasts, streaming, journals; reading comfort and editorial voice come first",
    words: /\b(magazine|news|blog|podcast|newsletter|journal|publication|streaming|music|radio|video|editorial|essay|encyclopedia|wiki|theatre|theater|cinema|film|book|books|recipes?)\b/i },
  { id: "finance", label: "Money and insurance", about: "people trust it with money: fintech, banking, accounting, invoicing, insurance, crypto; clarity and trust come first",
    words: /\b(bank\w*|fintech|invoic\w*|accounting|bookkeeping|payments?|payroll|insurance|loans?|mortgage|crypto\w*|wallet|invest\w*|trading|tax|taxes|budget\w*|expenses?|billing|finance|financial)\b/i },
  { id: "learning", label: "Learning and careers", about: "people learn or look for work: courses, schools, tutoring platforms, bootcamps, study tools, job boards; progress and clarity come first",
    words: /\b(courses?|learn\w*|school|academy|tutor\w*|lessons?|curriculum|training|bootcamp|quiz\w*|exams?|flashcards?|study|education\w*|lms|jobs?|recruit\w*|careers?|resume|cv|certif\w*|language)\b/i },
  { id: "community", label: "Communities and social", about: "people meet and talk: social apps, dating, forums, memberships, clubs, creator communities; belonging and activity come first",
    words: /\b(social|community|communities|dating|forum|network|fans?|membership|members|club|chat|messag\w*|couples?|family|friends|meetup|q&a|reviews?|anonymous)\b/i },
  { id: "game", label: "Games", about: "something to play: games of every kind, esports, game studios; energy, feedback and a sense of progress come first",
    words: /\b(game|games|gaming|esports?|players?|guild|leaderboards?|tabletop|puzzle|arcade|trivia|clicker)\b/i },
  { id: "institution", label: "Institutions and causes", about: "a public body or a cause: government, non-profits, charities, legal, churches, clubs, grants, research; credibility and plain access come first",
    words: /\b(non-?profit|charity|donat\w*|government|council|municipal|civic|public service|legal|law|lawyers?|attorney|solicitor|church|religio\w*|temple|mosque|grants?|foundation|association|university|research|museum|patent|team)\b/i },
];

export const KIND_IDS = KINDS.map((k) => k.id);

// the order in which a product id is tested: the first kinds that match are its kinds (at most two)
const ORDER = ["game", "institution", "local_service", "commerce", "portfolio", "finance", "learning", "media", "community", "data", "software"];
const ID_RULES = {
  game: /(game|gaming|trivia)/,
  institution: /(government|non-profit|legal|church|grant|patent|civic|sports-team|research-lab|university|museum)/,
  local_service: /(groom|beauty|spa|restaurant|fitness|gym|hotel|hospitality|wedding|childcare|senior-care|medical|dental|veterinary|florist|bakery|brewery|home-services|hyperlocal|real-estate|travel|airline|coworking|car-dealership|logistics|food-delivery|ride-hailing|parking|yoga|event-management|construction|agriculture|booking|ticketing|local-events|telemedicine|clinic|digital-signage)/,
  commerce: /(commerce|marketplace|subscription-box|digital-products|auction|classifieds|crowdfunding|grocery|wardrobe|gift|luxury|nft|pharmacy|shopping)/,
  portfolio: /(portfolio|photography|creative-agency|marketing-agency|freelancer|generative-art|architecture|link-in-bio|resume|testimonial)/,
  finance: /(finan|fintech|banking|insurance|invoice|expense|crypto|billing)/,
  learning: /(learn|educational|course|e-learning|bootcamp|flashcard|study|lms|language|coding-challenge|micro-credentials|job-board|conference|citizen-science)/,
  media: /(news|magazine|podcast|newsletter|music-streaming|video-streaming|theater|wiki|journal|academic|changelog|diary|blog|recipe|book-and-reading|music-creation|short-video|meme)/,
  community: /(social|dating|chat|messaging|membership|creator|forum|community|couple|family|anonymous|q-and-a|review-platform)/,
  data: /(dashboard|analytics|status-page|monitoring|rpa|feature-flag|iot|fleet|inventory|weather|biotech|quantum|space-tech|energy|api-developer)/,
  software: /(app|tool|platform|portal|tracker|builder|manager|developer|ide|software|saas|password|vpn|scanner|file|email|translator|calculator|timer|alarm|voice|bookmark|wallpaper|noise|generator|editor|planner|reminder|guide|finder|counter|splitter)/,
};
// Rows whose id alone would put them in the wrong place.
const OVERRIDES = {
  "wedding-event-planning": ["local_service", "portfolio"],
  "photography-studio": ["portfolio", "local_service"],
  "pet-tech-app": ["local_service", "software"],
  "healthcare-app": ["local_service", "software"],
  "patient-portal-health-records": ["software", "institution"],
  "pharmacy-drug-store": ["commerce", "local_service"],
  "church-religious-organization": ["institution", "community"],
  "e-commerce-luxury": ["commerce", "media"],
  "luxury-premium-brand": ["commerce", "portfolio"],
  "nft-web3-platform": ["commerce", "community"],
  "creator-economy-platform": ["community", "commerce"],
  "freelancer-platform": ["portfolio", "software"],
  "coworking-space": ["local_service", "community"],
  "museum-gallery": ["institution", "media"],
  "architecture-interior": ["portfolio", "local_service"],
  "home-decoration-and-interior-design": ["portfolio", "software"],
  "construction-architecture": ["local_service", "portfolio"],
  "digital-signage-kiosk": ["software", "data"],
  "biotech-life-sciences": ["institution", "data"],
  "quantum-computing-interface": ["software", "data"],
  "space-tech-aerospace": ["software", "data"],
  "smart-home-iot-dashboard": ["data", "software"],
  "financial-dashboard": ["finance", "data"],
  "analytics-dashboard": ["data", "software"],
  "status-page-incident-management": ["data", "software"],
  "inventory-and-stock-management": ["data", "software"],
  "weather-app": ["software", "data"],
  "knowledge-base-documentation": ["software", "media"],
  "design-system-component-library": ["software", "portfolio"],
  "open-source-project-landing": ["software", "community"],
  "conference-symposium-landing-page": ["institution", "learning"],
  "academic-journal-scholarly-publishing": ["media", "institution"],
  "citizen-science-platform": ["institution", "community"],
  "research-lab-university-department": ["institution", "learning"],
  "meme-and-sticker-maker": ["community", "software"],
  "music-creation-and-beat-maker": ["software", "media"],
  "short-video-editor": ["software", "media"],
  "photo-editor-and-filters": ["software", "portfolio"],
  "generative-art-platform": ["portfolio", "software"],
  "link-in-bio-page-builder": ["portfolio", "software"],
  "resume-cv-builder": ["learning", "software"],
  "job-board-recruitment": ["learning", "community"],
  "testimonial-and-social-proof-widget": ["software", "commerce"],
  "directory-listing-site": ["community", "commerce"],
  "auction-platform": ["commerce", "community"],
  "classifieds-buy-sell": ["commerce", "community"],
  "crowdfunding-platform": ["commerce", "community"],
  "grant-funding-portal": ["institution", "finance"],
  "sports-team-club": ["institution", "community"],
  "theater-cinema": ["media", "local_service"],
  "ticketing-box-office": ["local_service", "commerce"],
  "local-events-and-discovery": ["local_service", "community"],
  "travel-tourism-agency": ["local_service", "commerce"],
  "airline": ["local_service", "commerce"],
  "automotive-car-dealership": ["commerce", "local_service"],
  "agriculture-farm-tech": ["data", "local_service"],
  "logistics-delivery": ["local_service", "data"],
  "food-delivery-on-demand": ["local_service", "commerce"],
  "ride-hailing-transportation": ["local_service", "software"],
  "restaurant-food-service": ["local_service", "commerce"],
  "bakery-cafe": ["local_service", "commerce"],
  "brewery-winery": ["local_service", "commerce"],
  "florist-plant-shop": ["commerce", "local_service"],
  "hyperlocal-services": ["local_service", "community"],
  "b2b-service": ["software", "finance"],
  "marketing-agency": ["portfolio", "software"],
  "creative-agency": ["portfolio"],
  "personal-finance-tracker": ["finance", "software"],
  "expense-splitter-bill-split": ["finance", "software"],
  "invoice-and-billing-tool": ["finance", "software"],
  "crm-and-client-management": ["software", "data"],
  "no-code-low-code-builder": ["software"],
  "e-signature-document-workflow": ["software", "institution"],
};

/** The one or two kinds of a product row, by id. */
export function kindsOfProduct(id) {
  if (OVERRIDES[id]) return OVERRIDES[id];
  const hit = ORDER.filter((k) => ID_RULES[k].test(id));
  const out = hit.slice(0, 2);
  return out.length ? out : ["software"];
}

/** The kinds that most of a list of product ids share, most common first (at most three), for tagging a pattern. */
export function kindsOfProducts(ids) {
  const n = {};
  ids.forEach((id) => kindsOfProduct(id).forEach((k, i) => (n[k] = (n[k] ?? 0) + (i === 0 ? 1 : 0.5))));
  const total = ids.length || 1;
  return Object.entries(n).filter(([, c]) => c / total >= 0.2).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
}
