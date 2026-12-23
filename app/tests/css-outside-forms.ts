/**
 * Every way of naming a picture on another host that the CSS filter's tests draw or read, in one
 * place: the browser fixtures draw them, and `leftToRemove` (css-filter-before.ts) checks what the
 * filter wrote for each.
 */

export const OUT = "https://outside.test";
export const RECT = '<rect width="10" height="10"/>';

export const svg = (style: string, body = RECT, attributes = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="40" height="40" ${attributes}><style>${style}</style>${body}</svg>`;

/** A diagram whose `--u` is a string naming the picture `name` on another host. */
const held = (name: string, style: string) =>
  svg(`svg{--u:"${OUT}/${name}.png";${style}}`);

/** A diagram whose rectangle carries `mask` as an attribute. */
const masked = (mask: string, style = "") =>
  svg(style, `<rect width="10" height="10" mask='${mask}'/>`);

export const DIAGRAMS: Record<string, string> = {
  set: held("set", "background-image:image-set(var(--u) 1x)"),
  "webkit-set": held(
    "webkit-set",
    "background-image:-webkit-image-set(var(--u) 1x)",
  ),
  fade: held(
    "fade",
    "background-image:-webkit-cross-fade(image-set(var(--u) 1x), linear-gradient(red,red), 50%)",
  ),
  cursor: held("cursor", "cursor:image-set(var(--u) 1x), auto"),
  "other-rule": svg(
    `rect{--u:"${OUT}/other-rule.png"} svg rect{mask:image-set(var(--u) 1x)}`,
  ),
  attribute: masked(
    "image-set(var(--u) 1x)",
    `svg{--u:"${OUT}/attribute.png"}`,
  ),
  typed: held("typed", 'background:image-set(var(--u) type("image/png") 1x)'),
  "escaped-var": held(
    "escaped-var",
    "background-image:image-set(v\\61r(--u) 1x)",
  ),
  "escaped-set": held(
    "escaped-set",
    "background-image:im\\61ge-set(var(--u) 1x)",
  ),
  comments: held(
    "comments",
    "background-image:image-set(/*a*/var(/*b*/--u/*c*/)/*d*/1x)",
  ),
  fallback: held(
    "fallback",
    "background-image:image-set(var(--none, var(--u)) 1x)",
  ),
  env: held("env", "background-image:image-set(env(none, var(--u)) 1x)"),
  conditional: held(
    "conditional",
    "background-image:image-set(if(else: var(--u)) 1x)",
  ),
  // The other way round: the function, or all it is given, in the custom property.
  "whole-literal": svg(
    `svg{--w:image-set("${OUT}/whole-literal.png" 1x);background-image:var(--w)}`,
  ),
  "whole-var": held(
    "whole-var",
    "--w:image-set(var(--u) 1x);background-image:var(--w)",
  ),
  arguments: svg(
    `svg{--a:"${OUT}/arguments.png" 1x;background-image:image-set(var(--a))}`,
  ),
  registered: svg(
    `@property --p{syntax:"*";inherits:true;initial-value:"${OUT}/registered.png"} svg{background-image:image-set(var(--p) 1x)}`,
  ),
  "data-attribute": svg(
    "svg{background-image:image-set(attr(data-u) 1x)}",
    RECT,
    `data-u="${OUT}/data-attribute.png"`,
  ),
  // An address that doesn't read as one: a comment after it, a line break escaped inside it, and a
  // string the end of the attribute closes.
  "url-comment": masked(`url("${OUT}/url-comment.png"/**/)`),
  "url-continued": masked('url("ht\\\ntps://outside.test/url-continued.png")'),
  "set-continued": masked(
    'image-set("ht\\\ntps://outside.test/set-continued.png" 1x)',
  ),
  "url-unclosed": masked(`url("${OUT}/url-unclosed.png`),
  "set-unclosed": masked(
    "image-set(var(--u) 1x",
    `svg{--u:"${OUT}/set-unclosed.png"}`,
  ),
};

/** A word after `#` or `@` is part of that name, not a function, so what is in it is plain CSS. */
export const NAMES: Record<string, string> = {
  "name-hash": `fill:#url(a/*b) " */ );background-image:url(${OUT}/name-hash.png);--y:" "`,
  "name-string": `fill:#url(a/*b) url("*/ );background-image:url(${OUT}/name-string.png);--y:(")`,
  "name-at": `fill:@url(a/*b) " */ );background-image:url(${OUT}/name-at.png);--y:" "`,
};
/** Diagrams with a quote in an unquoted `url()` and a line break in a string. */
export const MALFORMED: Record<string, string> = {
  "Bad url": svg(
    `svg{fill:url(#a'b);background-image:url(${OUT}/badurl-style.png);--x:'c)'}`,
  ),
  // A string can't hold a line break: the browser ends it there, and reads on.
  "Bad string": svg(
    `svg{fill:url("#a
);background-image:url(${OUT}/badstring-style.png);--y:"}`,
  ),
};

/** Declarations where a word, a string or a taken-out picture meets the next one. */
export const JOINS: Record<string, string> = {
  "join-comment": `fill:<!--url(a/*b);background-image:url(${OUT}/join-comment.png);--y:/**/ 1`,
  "join-comment-kept": `--x:<!--url(a/*b);background-image:url(${OUT}/join-comment-kept.png);--y:/**/ 1`,
  "join-none": `fill:image-set(var(--a))url(/a/*b) " */ );background-image:url(${OUT}/join-none.png);--y:" "`,
  "join-line-set": `--u:"${OUT}/join-line-set.png";--x:"\\\r\n";background-image:image-set(var(--u) 1x)`,
  "join-line-open": `--x:"\\\r\n";background-image:url("${OUT}/join-line-open.png`,
  "join-line": `--x:"\\\r\n";background-image:url(${OUT}/join-line.png);--y:" "`,
};

const HIDE = `(a/*b);background-image:url(${OUT}/x.png);--y:/**/ 1`;
const STRING = `(a/*b) " */ );background-image:url(${OUT}/x.png);--y:" "`;

/** What may stand straight before `url(`, and how a string may end, in one declaration each. */
const BEFORE: Record<string, string> = {
  plain: `background-image:url(${OUT}/x.png)`,
  urange: `fill:u+26url${HIDE}`,
  "urange-6": `fill:U+0025FFurl${HIDE}`,
  "glued-url": `fill:url(//outside.test/z)url(/a/*b) " */ );background-image:url(${OUT}/x.png);--y:" "`,
  "glued-broken": `fill:url(a'b)url(/a/*b) " */ );background-image:url(${OUT}/x.png);--y:" "`,
  "line-single": `--x:'\\\r\n';background-image:url(${OUT}/x.png);--y:' '`,
  "line-return": `--x:"\\\r";background-image:url(${OUT}/x.png);--y:" "`,
  times: `fill:\u00d7url${HIDE}`,
  nbsp: `fill:\u00a0url${HIDE}`,
  c1: `fill:\u0085url${HIDE}`,
  zwsp: `fill:\u200burl${HIDE}`,
  ls: `fill:\u2028url${HIDE}`,
  bom: `fill:\ufeffurl${HIDE}`,
  pua: `fill:\ue000url${HIDE}`,
  percent: `fill:5%url${HIDE}`,
  number: `fill:1url${STRING}`,
  exponent: `fill:1e3url${STRING}`,
  dash: `fill:-url${STRING}`,
  escaped: `fill:\\\\url${STRING}`,
  quoted: `--x:"\\\\";background-image:url(${OUT}/x.png);--y:"("`,
  import: `--x:"@im@import x;port url(${OUT}/x.css)"`,
  "var-set": `--u:"${OUT}/x.png";background-image:image-set(var(--u) 1x)`,
};

/** Every declaration above, and each `fill` again as a custom property, which keeps its text. */
export const FORMS: Record<string, string> = Object.fromEntries(
  Object.entries({ ...NAMES, ...JOINS, ...BEFORE }).flatMap(([name, css]) => [
    [name, css],
    [`${name} in a custom property`, css.replace(/^fill:/, "--x:")],
  ]),
);
