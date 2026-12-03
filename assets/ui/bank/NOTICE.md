# UI bank: where this came from

Everything in this folder is original work written for this project: the pattern recipes, the HTML and CSS skeletons (`shells/`), the palette
values and the type notes. **No code, text, colour table or image from another project is stored here.**

## What was measured, and how

`measurements.json` holds only numbers: counts and medians produced by `scripts/ui-bank/sweep.mjs`, which reads public source files as plain text
into memory (two hosts only, size-capped, nothing written to disk, nothing executed) and measures their structure:

- 121 published design specifications (`VoltAgent/awesome-design-md`): colour lightness and chroma, hairline contrast, display type weight and tracking.
- About 250 component source files (`magicuidesign/magicui`, `twentyhq/twenty` website, `dubinc/dub`): corner radii, blur, borders, grid columns, breakpoints.

The commit each number was measured at is recorded in `measurements.json` under `sources`. The measurement is of facts about layout and colour
relationships, not a copy of expression; the licences of those projects were not relied on, because nothing of theirs is redistributed.

The palettes are derived from those relationships (see `scripts/ui-bank/palettes-gen.mjs`). Hues are re-seeded so that no palette reproduces a
brand's colours. Brand names are kept only in the internal reference `scripts/ui-bank/data/brands.json`, which is not shipped.

## What is not here

No third-party images, video, fonts or screenshots. Games, licensed-tool pages and several others are authored from common interface conventions
and say so in their `evidence` field.

## Rebuilding

    node scripts/ui-bank/sweep.mjs     # re-measure (needs network)
    node scripts/ui-bank/build.mjs     # regenerate shells/, index.json, palettes.json (offline)
    node scripts/ui-bank/qa.mjs        # render every pattern and check layout
