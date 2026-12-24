// Text as its reader sees it: a list of characters, where 👍🏽, é and 🇳🇱 are one each.
//
// What a machine stores for one of these is two, seven or more numbers, and how many
// depends on the encoding. Programs never see that: a text's length, its characters and
// where it can be split are about whole characters (Unicode calls them extended grapheme
// clusters, UAX #29). Which code points belong together is data that grows with Unicode,
// so an old host can take a new emoji apart where a new one doesn't.
//
// One rule differs from Unicode's: \r\n is two characters, as it is in a file with lines
// that end that way, so that splitting it at "\n" works.

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

/** Below U+0300 nothing joins what is before it, so each unit is a character. */
const PLAIN = /^[\0-\u02ff]*$/;

/** The characters of a text. */
export function characters(s: string): string[] {
  if (PLAIN.test(s)) return s.split("");
  const out: string[] = [];
  for (const { segment } of segmenter.segment(s)) if (segment === "\r\n") out.push("\r", "\n"); else out.push(segment);
  return out;
}

/** How many characters a text has. */
export function length(s: string): number {
  return PLAIN.test(s) ? s.length : characters(s).length;
}

/** Where `part` is in a text, as whole characters, and from left to right without overlap. */
function* places(s: string, part: string): Generator<number> {
  let edges: Set<number> | undefined;
  if (!PLAIN.test(s)) {
    edges = new Set([0]);
    let at = 0;
    for (const c of characters(s)) edges.add(at += c.length);
  }
  for (let i = s.indexOf(part); i >= 0;) {
    const whole = !edges || (edges.has(i) && edges.has(i + part.length));
    if (whole) yield i;
    i = s.indexOf(part, whole ? i + Math.max(part.length, 1) : i + 1);
  }
}

export function contains(s: string, part: string): boolean {
  return part === "" || !places(s, part).next().done;
}

export function startsWith(s: string, part: string): boolean {
  return s.startsWith(part) && (PLAIN.test(s) || part === "" || places(s, part).next().value === 0);
}

/** The parts of a text between each `at`; with "", its characters. */
export function split(s: string, at: string): string[] {
  if (at === "") return characters(s);
  if (PLAIN.test(s)) return s.split(at);
  const out: string[] = [];
  let from = 0;
  for (const i of places(s, at)) { out.push(s.slice(from, i)); from = i + at.length; }
  out.push(s.slice(from));
  return out;
}
