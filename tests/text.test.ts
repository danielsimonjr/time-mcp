// printable(): the set of code points that become a space comes from Unicode properties, so every
// code point from 0 to 0x10FFFF is tested, not a table. The expected sets below are written out
// independently of the module: a hand list of ranges that the first table missed, and the ranges
// that it covered.
import { describe, it, expect } from "bun:test";
import { printable, sanitizeText, MAX_LABEL_LENGTH } from "../src/text.js";

const FORBIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
const hex = (cp: number) => cp.toString(16).toUpperCase();

// Missed by the first table (found by a review), and covered by it. Every code point here becomes a space.
const MUST_BECOME_SPACE: Array<[number, number]> = [
  [0x2065, 0x2065], [0x206a, 0x206f], [0xfff0, 0xfff8], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0080, 0xe00ff], [0xe01f0, 0xe0fff],
  [0xd800, 0xdfff], // lone surrogates
  [0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0xad, 0xad], [0x34f, 0x34f], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
  [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff],
  [0xffa0, 0xffa0], [0xfff9, 0xfffb], [0xe0000, 0xe007f], [0xe0100, 0xe01ef],
  [0xe000, 0xe000], [0xf0000, 0xf0000], // private use
];

describe("printable: every code point", () => {
  it("no code point of the forbidden set survives, over 0 to 0x10FFFF in chunks", () => {
    const survivors: string[] = [];
    for (let start = 0; start <= 0x10ffff; start += 150) {
      const cps: number[] = [];
      for (let cp = start; cp < Math.min(start + 150, 0x110000); cp++) cps.push(cp);
      for (const ch of printable(String.fromCodePoint(...cps))) if (FORBIDDEN.test(ch)) survivors.push(hex(ch.codePointAt(0) as number));
    }
    expect(survivors).toEqual([]);
  });

  it("each code point of the written-out ranges becomes one space", () => {
    const wrong: string[] = [];
    for (const [a, b] of MUST_BECOME_SPACE) {
      for (let cp = a; cp <= b; cp++) if (printable(String.fromCodePoint(cp)) !== " ") wrong.push(hex(cp));
    }
    expect(wrong).toEqual([]);
  });

  it("letters, digits, marks, symbols and emoji stay", () => {
    for (const text of ["abc XYZ 019", "é ñ ü Ω", "日本語 한국어 العربية", "é a⃣", "a-b_c.d/e", "★ ♥ ✓ 😀 🇺🇸 🇯🇵"]) expect(printable(text)).toBe(text);
  });

  it("a text of at most 200 code points keeps its length, one code point for one", () => {
    const text = `a\u{202E}b\u{E0041}c\u{200B}d\u{AD}e\n\u0007`;
    expect([...printable(text)]).toHaveLength([...text].length);
    expect(sanitizeText(text)).toBe("a b c d e  ");
  });
});

describe("printable: the two emoji exceptions", () => {
  it("keeps family, couple, profession, rainbow flag, skin tone, heart and keycap emoji, and flags of regional indicators", () => {
    for (const text of ["👨\u{200D}👩\u{200D}👧\u{200D}👦", "🧑\u{200D}🤝\u{200D}🧑", "👩🏽\u{200D}💻", "🏳\u{FE0F}\u{200D}🌈", "👍🏽", "❤\u{FE0F}", "1\u{FE0F}⃣", "#\u{FE0F}⃣", "*\u{FE0F}⃣", "🇺🇸", "🇯🇵"]) {
      expect({ text, out: printable(text) }).toEqual({ text, out: text });
    }
  });

  it("replaces a joiner or a presentation selector that is not part of an emoji", () => {
    expect(printable("a\u{200D}b")).toBe("a b");
    expect(printable("\u{1F468}\u{200D}")).toBe("\u{1F468} "); // at the end
    expect(printable("\u{200D}\u{1F468}")).toBe(" \u{1F468}"); // at the start
    expect(printable("\u{1F468}\u{200D}a")).toBe("\u{1F468} a"); // before a letter
    expect(printable("a\u{FE0F}")).toBe("a ");
    expect(printable("1\u{FE0F}")).toBe("1 "); // a digit without the keycap
    expect(printable("\u{FE0F}")).toBe(" ");
  });

  it("replaces the tag characters of a subdivision flag (they are invisible text)", () => {
    expect(printable("\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}")).toBe("\u{1F3F4}   ");
  });
});

describe("printable: the cut at 200 code points", () => {
  const shapes: Record<string, string> = {
    "300 BMP characters": "a".repeat(300),
    "a pair that starts at index 199": `${"a".repeat(199)}\u{1F600}${"b".repeat(20)}`,
    "a pair that starts at index 198": `${"a".repeat(198)}\u{1F600}\u{1F600}${"b".repeat(20)}`,
    "250 characters outside the BMP": "\u{1F600}".repeat(250),
    "a joiner sequence over the cut": "\u{1F468}\u{200D}".repeat(150),
    "a lone high surrogate at 199 and a lone low surrogate at 201": `${"a".repeat(199)}\uD800x\uDC00${"y".repeat(50)}`,
    "300 code points of letter and combining mark": "é".repeat(150),
  };
  for (const [name, text] of Object.entries(shapes)) {
    it(`${name}: 203 code points at most, ends with "...", and no lone surrogate`, () => {
      const out = printable(text);
      expect(out.isWellFormed()).toBe(true);
      expect(/\p{Cs}/u.test(out)).toBe(false);
      expect([...out].length).toBeLessThanOrEqual(MAX_LABEL_LENGTH + 3);
      expect(out.endsWith("...")).toBe(true);
    });
  }

  it("a text of exactly 200 code points is not cut, and one of 201 is", () => {
    expect(printable("a".repeat(200))).toBe("a".repeat(200));
    expect(printable("a".repeat(201))).toBe(`${"a".repeat(200)}...`);
  });

  it("a huge text costs the cut only", () => {
    expect(printable("x".repeat(5_000_000))).toBe(`${"x".repeat(200)}...`);
  });
});

// Expected strings below are written by hand from the code point counts, not computed by a segmenter.
describe("printable: the cut ends at a grapheme boundary", () => {
  const A = (n: number) => "a".repeat(n);
  const B = (n: number) => "b".repeat(n);
  const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // 7 code points
  const COUPLE = "\u{1F468}\u200D\u{1F469}"; // 3
  const KEYCAP = "1\uFE0F\u20E3"; // 3
  const RAINBOW = "\u{1F3F3}\uFE0F\u200D\u{1F308}"; // 4
  const FLAG = "\u{1F1FA}\u{1F1F8}"; // 2
  const THUMB = "\u{1F44D}\u{1F3FD}"; // 2
  const ACUTE = "e\u0301"; // 2

  it("a joiner that the cleaner keeps is never the last code point before the dots", () => {
    expect(printable(`${A(198)}${COUPLE}${B(10)}`)).toBe(`${A(198)}...`);
  });

  it("a keycap does not lose its U+20E3 and keeps no bare selector", () => {
    expect(printable(`${A(198)}${KEYCAP}${B(5)}`)).toBe(`${A(198)}...`);
  });

  it("a flag of two regional indicators is not cut in half", () => {
    expect(printable(`${A(199)}${FLAG}${B(5)}`)).toBe(`${A(199)}...`);
  });

  it("a skin tone stays with its emoji", () => {
    expect(printable(`${A(199)}${THUMB}${B(5)}`)).toBe(`${A(199)}...`);
  });

  it("a letter stays with its combining mark", () => {
    expect(printable(`${A(199)}${ACUTE}${B(5)}`)).toBe(`${A(199)}...`);
    expect(printable(`${A(198)}${ACUTE}${B(5)}`)).toBe(`${A(198)}${ACUTE}...`);
  });

  it("a joiner at the 201st code point is read with the pictograph after it (the cut sees the cleaned text)", () => {
    expect(printable(`${A(198)}${RAINBOW}${B(5)}`)).toBe(`${A(198)}...`);
  });

  it("a whole sequence that ends at the 200th code point is kept, with its selector", () => {
    expect(printable(`${A(198)}\u2764\uFE0F${B(5)}`)).toBe(`${A(198)}\u2764\uFE0F...`);
    expect(printable(`${A(193)}${FAMILY}${B(20)}`)).toBe(`${A(193)}${FAMILY}...`);
    expect(printable(`${A(197)}${KEYCAP}${B(5)}`)).toBe(`${A(197)}${KEYCAP}...`);
  });

  it("every start of a sequence from 190 to 200 gives the whole sequence or none of it", () => {
    for (const seq of [FAMILY, COUPLE, KEYCAP, RAINBOW, FLAG, THUMB, ACUTE, "\u2764\uFE0F"]) {
      const len = [...seq].length;
      for (let n = 190; n <= 200; n++) {
        const kept = n + len <= 200 ? `${A(n)}${seq}${B(200 - n - len)}` : A(n);
        const out = printable(`${A(n)}${seq}${B(10)}`);
        expect({ n, seq: [...seq].map((c) => hex(c.codePointAt(0) as number)), out }).toEqual({ n, seq: [...seq].map((c) => hex(c.codePointAt(0) as number)), out: `${kept}...` });
      }
    }
  });

  it("a text whose first grapheme is longer than 200 code points keeps nothing of it", () => {
    expect(printable("\u{1F468}\u200D".repeat(150))).toBe("...");
    expect(printable(`a${"\u0301".repeat(250)}`)).toBe("...");
    expect(printable(`hello${"\u0301".repeat(250)}`)).toBe("hell..."); // the marks belong to the letter "o"
  });

  it("the result never ends with a joiner or a bare selector before the dots, and keeps no forbidden code point", () => {
    for (const seq of [FAMILY, COUPLE, KEYCAP, RAINBOW]) {
      for (let n = 180; n <= 200; n++) {
        const out = printable(`${A(n)}${seq}${seq}${B(10)}`);
        const before = [...out].slice(0, -3);
        const last = before[before.length - 1];
        const beforeLast = before[before.length - 2] ?? "";
        expect(last).not.toBe("\u200D");
        if (last === "\uFE0F") expect(/\p{Extended_Pictographic}/u.test(beforeLast)).toBe(true);
        expect(out.isWellFormed()).toBe(true);
        expect(before.length).toBeLessThanOrEqual(MAX_LABEL_LENGTH);
        expect(FORBIDDEN.test(out.replaceAll("\u200D", "").replaceAll("\uFE0F", ""))).toBe(false);
      }
    }
  });
});
