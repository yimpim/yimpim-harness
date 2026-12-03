// Traits: a small, fixed vocabulary of tags that a request or an idea is turned into, so that the bank never needs to know about snail breeders or wedding
// photographers, only that a request is about an animal, selling, shipping and shopping, and wants a dark look.
//
// A trait does four things when it is present: it adds weight to kinds (broad product types), it prefers palettes whose mood words match, it may fix a
// palette mode (dark or light), and it favours patterns that carry certain tags. `words` is the deterministic way to find a trait in text; the design
// step's own model call may also name traits from this list, which is where an inference like "a breeder sells and ships" belongs.
//
// Every tag listed here must exist on at least one pattern, and every mood word on at least one palette; the build checks both.
const T = (id, label, words, o = {}) => ({ id, label, words, kinds: o.kinds ?? {}, moods: o.moods ?? [], mode: o.mode ?? null, tags: o.tags ?? [] });

export const TRAITS = [
  // ---- what it is about
  T("animal", "Animals and pets", /\b(animals?|pets?|dogs?|cats?|puppy|puppies|kitten\w*|snails?|breed(?:er|ers|ing)?|kennels?|aquariums?|fish|reptiles?|birds?|rabbits?|hamsters?|horses?|equestrian|stables?|livestock|poultry|chickens?|bees?|beekeep\w*|apiary|vet|veterinar\w*|groom\w*)\b/i, { kinds: { local_service: 0.5, commerce: 0.5 }, moods: ["friendly", "playful", "approachable", "soft"], tags: ["image-led", "cards", "gallery"] }),
  T("nature", "Nature, garden and outdoors", /\b(gardens?|gardening|plants?|florist|flowers?|nursery|outdoors?|camping|hiking|forest|organic|eco|sustainab\w*|botanic\w*|landscap\w*|farm|farms)\b/i, { moods: ["calm", "soft", "friendly"], mode: "light", tags: ["image-led", "gallery"] }),
  T("food", "Food and drink", /\b(restaurants?|cafe|coffee|bakery|bread|cakes?|chocolate|catering|food|recipes?|kitchen|menus?|brew\w*|wine|beer|tea|grocer\w*|deli|pizza|bbq)\b/i, { kinds: { local_service: 0.5, commerce: 0.5 }, moods: ["friendly", "optimistic", "approachable"], tags: ["image-led", "cards", "carousel"] }),
  T("beauty", "Beauty and wellness", /\b(salons?|spa|barber\w*|beauty|cosmetics?|skincare|nails?|makeup|hair|massage|wellness|tattoo\w*)\b/i, { kinds: { local_service: 1 }, moods: ["soft", "friendly", "premium"], tags: ["image-led", "gallery", "testimonials"] }),
  T("health", "Health and care", /\b(clinics?|doctors?|dentists?|dental|medical|health\w*|therapy|therapists?|physio\w*|pharmacy|patients?|care)\b/i, { kinds: { local_service: 0.7, institution: 0.3 }, moods: ["trustworthy", "clear", "calm"], mode: "light", tags: ["faq", "contact", "steps"] }),
  T("trades", "Home and trades", /\b(plumb\w*|electric\w*|roof\w*|builders?|construction|cleaning|cleaners?|handyman|renovat\w*|painters?|carpent\w*|hvac|locksmith|removals?|movers?|repairs?)\b/i, { kinds: { local_service: 1 }, moods: ["trustworthy", "clear", "approachable"], tags: ["contact", "testimonials", "steps"] }),
  T("travel", "Travel and hospitality", /\b(travel|tours?|tourism|hotels?|hostels?|holidays?|trips?|airline|flights?|resorts?|b&b|vacations?|hospitality)\b/i, { kinds: { local_service: 0.7, commerce: 0.3 }, moods: ["optimistic", "friendly"], tags: ["image-led", "gallery", "search"] }),
  T("events", "Events and weddings", /\b(weddings?|events?|parties|party|venues?|festivals?|conferences?|tickets?|planner|planning)\b/i, { kinds: { local_service: 0.6, portfolio: 0.4 }, moods: ["soft", "premium", "optimistic"], tags: ["gallery", "image-led", "testimonials"] }),
  T("kids", "Children and family", /\b(kids?|children|child|babies|baby|parents?|parenting|toddlers?|nurser(?:y|ies)|family|families)\b/i, { kinds: { learning: 0.4, local_service: 0.3 }, moods: ["playful", "friendly", "optimistic"], mode: "light" }),
  T("fashion", "Fashion and accessories", /\b(fashion|clothing|apparel|jewel\w*|boutiques?|shoes?|bags?|vintage|thrift|accessories|watch(?:es)?|streetwear)\b/i, { kinds: { commerce: 1 }, moods: ["premium", "bold", "soft"], tags: ["image-led", "catalogue", "carousel"] }),
  T("collectibles", "Collectibles and hobbies", /\b(collect\w*|trading cards?|cards?|comics?|toys?|figurines?|memorabilia|antiques?|coins?|stamps?|hobby|hobbies|miniatures?)\b/i, { kinds: { commerce: 1, community: 0.3 }, moods: ["playful", "bold"], tags: ["catalogue", "results", "filters"] }),
  T("auto", "Cars and transport", /\b(cars?|auto\w*|motor\w*|bikes?|bicycles?|garage|mechanics?|dealerships?|tyres?|tires?|parts|taxi|courier)\b/i, { kinds: { commerce: 0.5, local_service: 0.5 }, moods: ["bold", "serious"], tags: ["catalogue", "results"] }),
  T("tech", "Software and technology", /\b(software|apps?|saas|platform|api|developers?|code|coding|ai|automation|startups?|tools?|devops|cloud)\b/i, { kinds: { software: 1 }, moods: ["technical", "modern", "precise"], tags: ["developer", "technical"] }),
  T("creative", "Creative work", /\b(designers?|design|artists?|illustrat\w*|photograph\w*|studio|portfolio|film|filmmaker|video|music|musicians?|bands?|art|gallery|creative|architect\w*)\b/i, { kinds: { portfolio: 1 }, moods: ["expressive", "soft", "bold"], tags: ["gallery", "image-led", "masonry"] }),
  T("money", "Money and finance", /\b(banks?|banking|invoic\w*|accounting|insurance|invest\w*|loans?|mortgages?|tax|taxes|payroll|budget\w*|crypto\w*|fintech)\b/i, { kinds: { finance: 1 }, moods: ["trustworthy", "precise", "calm"] }),
  T("public", "Law, public bodies and causes", /\b(law|legal|solicitors?|attorneys?|court|council|government|municipal|charity|non-?profit|church|foundation|grants?|association)\b/i, { kinds: { institution: 1 }, moods: ["trustworthy", "serious", "calm"], mode: "light" }),
  T("education", "Education", /\b(courses?|learn\w*|tutors?|tutoring|schools?|academy|training|lessons?|study|exams?|bootcamp)\b/i, { kinds: { learning: 1 }, moods: ["clear", "approachable", "optimistic"] }),
  T("mobile", "A mobile app is the product", /\b(mobile apps?|phone apps?|ios|android|iphone|app store|play store|native apps?|apps? for (?:ios|android|phones?))\b/i, { tags: ["mobile-app", "phone-frame"] }),
  T("sport", "Sport and fitness", /\b(gym|fitness|yoga|pilates|running|cycling|sports?|clubs?|coach\w*|personal trainers?)\b/i, { kinds: { local_service: 0.6, community: 0.4 }, moods: ["energetic", "bold"] }),
  T("property", "Property", /\b(real estate|properties|property|estate agents?|landlords?|rentals?|lettings|realtors?)\b/i, { kinds: { local_service: 0.6, commerce: 0.4 }, moods: ["trustworthy", "premium", "clear"], tags: ["search", "catalogue", "map"] }),
  T("publishing", "News and publishing", /\b(news|magazines?|blogs?|podcasts?|newsletters?|journals?|publications?|editorial|radio|streaming|essays?)\b/i, { kinds: { media: 1 }, moods: ["editorial-tech", "confident", "minimal"], tags: ["article", "reading", "editorial"] }),
  T("gaming", "Games", /\b(games?|gaming|esports?|players?|guilds?|puzzles?|arcade|trivia)\b/i, { kinds: { game: 1 }, moods: ["energetic", "expressive", "bold"], tags: ["hud", "key-art", "leaderboard"] }),
  // ---- what the page has to do
  T("sales", "Selling", /\b(sell\w*|sales?|sellers?|vendors?|buy\w*|purchas\w*|wholesale|retail\w*|stock)\b/i, { kinds: { commerce: 1 }, tags: ["offer", "purchase", "rating", "reviews"] }),
  T("shopping", "Shopping", /\b(shop\w*|stores?|e-?commerce|cart|checkout|catalog\w*|merch\w*|marketplace|online shop)\b/i, { kinds: { commerce: 1 }, tags: ["catalogue", "results", "filters", "carousel", "cards", "checkout"] }),
  T("shipping", "Shipping and delivery", /\b(shipping|ship|shipped|delivery|deliver\w*|postage|mail order|dispatch|courier|freight)\b/i, { kinds: { commerce: 0.7 }, tags: ["order-summary", "checkout", "faq", "help-centre"] }),
  T("services", "Services", /\b(services?|consult\w*|agency|contractors?|specialists?|professionals?)\b/i, { kinds: { local_service: 0.8 }, tags: ["contact", "testimonials", "steps", "faq"] }),
  T("booking", "Booking and appointments", /\b(book\w*|appointments?|reserv\w*|schedul\w*|slots?|bookings)\b/i, { kinds: { local_service: 0.8 }, tags: ["calendar", "week-view", "stepper", "multi-step", "contact"] }),
  T("subscription", "Subscriptions", /\b(subscri\w*|monthly plan|membership plans?|recurring|saas)\b/i, { kinds: { software: 0.6, commerce: 0.3 }, tags: ["billing-toggle", "3-tier", "usage-based"] }),
  T("membership", "Membership and community", /\b(members?|membership|community|communities|forum|clubs?|supporters?)\b/i, { kinds: { community: 0.8 }, tags: ["social-proof", "testimonials"] }),
  T("showcase", "Showing work", /\b(portfolio|showcase|gallery|case stud\w*|our work|projects)\b/i, { kinds: { portfolio: 1 }, tags: ["gallery", "masonry", "case-study", "image-led"] }),
  T("content", "Reading and content", /\b(articles?|posts?|guides?|tutorials?|docs?|documentation|blog)\b/i, { kinds: { media: 0.8 }, tags: ["article", "reading", "editorial", "newsletter"] }),
  T("support", "Help and support", /\b(support|help desk|helpdesk|faq|help centre|help center|customer care)\b/i, { tags: ["faq", "help-centre", "contact"] }),
  T("donate", "Donations", /\b(donat\w*|fundrais\w*|give|giving|sponsor\w*)\b/i, { kinds: { institution: 0.8 }, tags: ["single-action", "banner", "stats"] }),
  // ---- how it should feel (a stated preference decides, a mood only leans)
  T("dark", "Dark look", /\b(dark(?: mode| theme| ui| look| site)?|night|noir|black background|moody)\b/i, { mode: "dark" }),
  T("light", "Light look", /\b(light(?: mode| theme| ui| look| site)|bright|airy|white background|clean white)\b/i, { mode: "light" }),
  T("playful", "Playful", /\b(playful|fun|cheerful|quirky|whimsical|cute)\b/i, { moods: ["playful", "friendly", "soft"] }),
  T("serious", "Serious", /\b(serious|corporate|formal|professional|authoritative)\b/i, { moods: ["serious", "trustworthy", "precise", "calm"] }),
  T("bold", "Bold", /\b(bold|loud|striking|dramatic|edgy)\b/i, { moods: ["bold", "expressive", "energetic"] }),
  T("minimal", "Minimal", /\b(minimal\w*|clean|simple|uncluttered|understated)\b/i, { moods: ["minimal", "severe", "calm", "clean"], tags: ["minimal"] }),
  T("premium", "Premium", /\b(luxur\w*|premium|high-?end|elegant|upmarket|exclusive|boutique)\b/i, { moods: ["premium", "soft", "minimal"] }),
  T("techy", "Technical", /\b(techy|technical|futuristic|cyber|hacker|engineering)\b/i, { moods: ["technical", "precise", "modern"] }),
];

export const TRAIT_IDS = TRAITS.map((t) => t.id);
