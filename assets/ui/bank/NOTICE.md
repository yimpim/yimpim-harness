# UI bank

Everything in this folder is original work written for this project: the pattern recipes, the HTML and CSS skeletons (`shells/`), the palette
values and the type notes. Nothing in it is copied from anywhere: no code, text, colour table, image, font or screenshot.

`measurements.json` holds only aggregate numbers (counts and medians) describing common layout and colour relationships: how wide a headline column
usually is, how far apart a surface and its page are in lightness, how faint a hairline is, how tightly large type is set. Layout conventions and colour
relationships are the shared vocabulary of interface design. The patterns and palettes here are our own expressions of that vocabulary, and hues are
chosen so that no palette reproduces any particular product's colours.

Games, licensed-tool pages and several others are authored from common interface conventions.

## Rebuilding

    node scripts/ui-bank/build.mjs     # regenerate shells/, index.json, palettes.json (offline)
    node scripts/ui-bank/qa.mjs        # render every pattern and check layout
