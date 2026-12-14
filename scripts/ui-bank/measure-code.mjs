import { raw, get } from "./lib.mjs";

// Structural measurement of a UI source file, read as text. Never imported or run. Only counts and short numeric facts come out.
const uniq = (a) => [...new Set(a)];
const top = (a, n = 8) => {
  const m = {};
  for (const x of a) m[x] = (m[x] ?? 0) + 1;
  return Object.entries(m).sort((p, q) => q[1] - p[1]).slice(0, n).map(([k, v]) => (v > 1 ? `${k} ×${v}` : k));
};

export function measureCode(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  // Tailwind-style tokens: any quoted or backticked string made only of class-like words.
  const strings = [...code.matchAll(/"([^"\n]{2,400})"|'([^'\n]{2,400})'|`([^`]{2,600})`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const tokens = strings.flatMap((s) => s.split(/\s+/)).filter((t) => /^[a-z0-9:!\[\]\-\/\.%_()#,&>*+=]+$/i.test(t) && /[a-z]/i.test(t) && t.length < 60);
  const has = (re) => tokens.filter((t) => re.test(t));
  const css = [...code.matchAll(/([a-z-]+)\s*:\s*([^;{}\n]+);/g)].map((m) => [m[1], m[2].trim()]);
  const decl = (prop) => css.filter(([p]) => p === prop).map(([, v]) => v);
  const media = [...code.matchAll(/@media[^{]*?\(\s*(min|max)-width\s*:\s*([0-9.]+)(px|em|rem)?/g)].map((m) => `${m[1]}-${m[2]}${m[3] ?? "px"}`);
  const twBreak = uniq(tokens.map((t) => /^(sm|md|lg|xl|2xl):/.exec(t)?.[1]).filter(Boolean));
  return {
    bytes: src.length,
    style: tokens.length > css.length ? "tailwind" : css.length > 10 ? "css-in-js" : "mixed",
    grid: top([...has(/(^|:)grid-cols-/), ...decl("grid-template-columns").map((v) => `cols:${v.slice(0, 40)}`)]),
    spans: top(has(/(^|:)(col|row)-span-/)),
    areas: decl("grid-template-areas").length,
    flexDir: top([...has(/(^|:)flex-(col|row)/), ...decl("flex-direction")]),
    position: top([...has(/^(sticky|fixed|absolute)$|:(sticky|fixed)$/), ...decl("position")]),
    glass: top([...has(/backdrop-blur/), ...decl("backdrop-filter").map((v) => v.slice(0, 30))]),
    borders: top([...has(/^border(-[a-z]+)?(-[a-z0-9/]+)?$/).filter((t) => /\/|neutral|gray|white|black|border-/.test(t)), ...decl("border").map((v) => v.slice(0, 40)), ...has(/^ring(-[a-z0-9/]+)?$/)], 7),
    radius: top([...has(/^rounded(-[a-z0-9]+)?$/), ...decl("border-radius").map((v) => v.slice(0, 20))], 6),
    shadow: top([...has(/^shadow(-[a-z0-9]+)?$/), ...decl("box-shadow").map((v) => v.slice(0, 40))], 4),
    heights: top(has(/^h-(\d+|px|full|screen)$|^min-h-/), 6),
    widths: top(has(/^(max-)?w-(\d+|\[[^\]]+\]|full|screen|px)$/).concat(decl("max-width"), decl("width").filter((v) => /px|rem/.test(v))), 7),
    breakpoints: uniq([...twBreak, ...media]).slice(0, 8),
    hiddenUntil: top(has(/^(hidden|block|flex)$|:(hidden|block|flex)$/).filter((t) => /^(sm|md|lg|xl):|^hidden$/.test(t)), 6),
    transforms: top([...has(/translate-|scale-|-rotate|rotate-/), ...decl("transform").map((v) => v.slice(0, 30))], 6),
    typography: top([...has(/^text-(xs|sm|base|lg|xl|[2-9]xl|\[\d+px\])$/), ...has(/^(font-(medium|semibold|bold|light|mono)|tracking-[a-z-]+|leading-[a-z0-9-]+|tabular-nums)$/), ...decl("letter-spacing").map((v) => `ls:${v}`), ...decl("font-size").slice(0, 6).map((v) => `fs:${v}`)], 10),
    interactive: {
      toggle: /Switch|Toggle|billing/i.test(src),
      dialog: /Sheet|Drawer|Dialog|Popover|Dropdown/.test(src),
      motion: /framer-motion|motion\.|animate|transition|keyframes/i.test(src),
      table: /<table|<Table|role="table"|Row\b|thead/i.test(src),
    },
  };
}

export const fetchSrc = (o, r, p) => raw(o, r, "HEAD", p, { max: 40000 });
export { get };
