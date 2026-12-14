/** The two briefs the staged logo route works from: one for exploring ideas as pictures, one for rebuilding the chosen one as SVG. */
export interface LogoFields {
  name: string;
  shortName: string;
  industry: string;
  offering: string;
  audience: string;
  personality: string;
}

export const fieldLines = (f: LogoFields): string =>
  `- Company name: ${f.name}${f.shortName ? ` (also known as ${f.shortName})` : ""}\n- Industry: ${f.industry}\n- What the company does: ${f.offering}\n` +
  `- Target audience: ${f.audience}\n- Brand personality: ${f.personality}`;

const EXPLORE = `Act as an award-winning brand identity designer with experience creating internationally recognizable corporate identities. Design a distinctive, professional logo for the business below.

Creative direction: approach this as a serious commercial branding project, not a generic AI logo exercise. Study the design principles behind internationally recognized brands such as Apple, Nike, IBM, FedEx and Airbnb. Do not copy existing logos; understand what makes identities memorable: distinctive visual concepts, clever use of shapes, symbolism and negative space, strong and carefully selected typography, intentional colour, and an identity that communicates something about the business.

Design requirements:
1. An original symbol with a meaningful connection to what the business actually does.
2. Explore typography beyond generic futuristic technology fonts: classic sans-serif, humanist, geometric, editorial and custom lettering.
3. Avoid defaulting to minimalist geometric marks, generic AI imagery, circuit boards or coding brackets.
4. Do not be afraid of character, personality, illustrative elements or more elaborate concepts when they serve the brand.
5. The symbol and wordmark work together but are also recognizable independently.
6. Professionally art-directed, commercially viable and memorable.

Technical requirements: suitable for recreation as a clean SVG. Solid, intentional colours. No unnecessary gradients, shadows, textures or 3D effects. Clean vector shapes and controlled curves, without excessive detail. Works at small sizes and in one colour.`;

/** `numbered`: the model writes the numbers itself, only when they cannot be added here. */
export function boardPrompt(f: LogoFields, direction: string, numbered: boolean): string {
  return (
    `${EXPLORE}\n\nExplore 20 genuinely different logo concepts, each a different visual idea rather than variations of one symbol or font. Include symbol-based identities, ` +
    "custom lettermarks, typography-led identities, illustrative concepts, and emblems or integrated symbol and wordmark designs. Show the company name where appropriate.\n\n" +
    `${fieldLines(f)}\n${direction ? `\n${direction}\n` : ""}\n` +
    "Produce ONLY the exploration board: one square image, 20 concepts in a grid of 5 columns and 4 rows on a white background, each in its own cell" +
    (numbered
      ? ", clearly numbered 1 to 20, left to right, top to bottom. Nothing outside the 20 cells."
      : ", with wide blank space between cells. Draw NO numbers, captions, borders or dividing lines, and nothing outside the 20 cells.")
  );
}

/** `closeUp`: the first picture is the chosen idea cut out of the board. `previous`: the last picture is an earlier enlargement worth keeping. */
export function enlargePrompt(f: LogoFields, concept: number, changes: string[], o: { closeUp: boolean; previous: boolean }): string {
  const source = o.closeUp
    ? "The first attached picture is a small, soft close-up of one chosen logo idea. Redraw it"
    : `The first attached picture is a board of numbered logo concepts. Redraw concept number ${concept}, and only that one,`;
  return (
    `${source} as one large, crisp logo centred on a plain white square. ` +
    "This is a faithful enlargement, not a redesign: keep its shapes, strokes, outlines, gaps, overlaps, proportions, lettering, spelling, colours and layout. Never simplify it into a plainer letter or shape. " +
    "If it shows a symbol with no lettering, keep the symbol exactly and set the company name under it. Clean flat colour, sharp edges, no number, no other concepts, no mock-up." +
    `\n\n${fieldLines(f)}` +
    (o.previous ? "\n\nThe last attached picture is your previous enlargement. Keep what the corrections below do not touch; where it differs from the first picture, follow the first picture." : "") +
    (changes.length ? `\n\nApply these corrections:\n- ${changes.join("\n- ")}` : "")
  );
}

export const REBUILD = `Act as an expert SVG vector artist. Recreate the approved logo as a precise, professionally constructed, fully scalable SVG. This is a reconstruction, NOT a redesign.

Preserve the composition and layout, symbol shapes and proportions, typography, letterforms and weight, spacing and alignment, colours, negative space and distinctive details.

Construction: do not trace automatically; rebuild with clean vector geometry. Precise coordinates, straight lines where the reference is straight, controlled Bezier curves, consistent stroke thickness, genuine symmetry. Construct every letter as a path. Sample colours from the reference and use solid fills: no gradients, shadows, textures or effects.

Rules for the file:
- One <svg> with viewBox="0 0 1024 1024", the logo placed and sized exactly as in the approved picture. Transparent background.
- Put the symbol in <g id="symbol"> and any lettering in <g id="wordmark">.
- Only path, circle, ellipse, rect, line, polyline, polygon, g, defs, clipPath. No <text>, <style>, images, scripts or external references.
- Under 55 KB.

Reply with the complete SVG first, then a short list of anything you had to approximate.`;
