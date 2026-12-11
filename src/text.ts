// Text from callers (labels, ids, zone names, durations, times) and from the state file (labels,
// ids) is printed into tool results and into the notify hook's additionalContext. Control
// characters, line and paragraph separators, bidi controls and invisible
// characters are replaced by a space, so such text cannot start a new line,
// reorder the output or hide text. The zero-width joiner (U+200D) is kept: emoji
// sequences use it.
const UNSAFE_CODES: Array<[number, number]> = [
  [0x00, 0x1f], // C0 controls, including \n and \r
  [0x7f, 0x9f], // DEL and C1 controls
  [0x061c, 0x061c], // Arabic letter mark
  [0x200b, 0x200c], // zero-width space and non-joiner
  [0x200e, 0x200f], // left-to-right and right-to-left marks
  [0x2028, 0x2029], // line and paragraph separators
  [0x202a, 0x202e], // bidi embedding and override
  [0x2060, 0x2064], // word joiner and invisible operators
  [0x2066, 0x2069], // bidi isolates
  [0xfeff, 0xfeff], // zero-width no-break space (byte order mark)
  [0x00ad, 0x00ad], // soft hyphen
  [0x034f, 0x034f], // combining grapheme joiner
  [0x115f, 0x1160], // Hangul fillers
  [0x17b4, 0x17b5], // Khmer inherent vowels
  [0x180b, 0x180f], // Mongolian free variation selectors and vowel separator
  [0x3164, 0x3164], // Hangul filler
  [0xfe00, 0xfe0e], // variation selectors (FE0F, emoji presentation, stays)
  [0xffa0, 0xffa0], // halfwidth Hangul filler
  [0xfff9, 0xfffb], // interlinear annotation controls
  [0xe0000, 0xe007f], // tag characters: invisible text that a model can read
  [0xe0100, 0xe01ef], // variation selectors supplement
];
const UNSAFE_RE = new RegExp(
  `[${UNSAFE_CODES.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join("")}]`,
  "gu",
);

/** The longest label a tool accepts, in characters. */
export const MAX_LABEL_LENGTH = 200;

/** Replace every unsafe character with a space. */
export function sanitizeText(s: string): string {
  return s.replace(UNSAFE_RE, " ");
}

/**
 * Check and clean a label at the point where a tool accepts it.
 * Returns the cleaned label, null when there is none, or throws when it is too long.
 */
export function acceptLabel(label: string | undefined): string | null {
  if (label === undefined) return null;
  if ([...label].length > MAX_LABEL_LENGTH) {
    throw new Error(`The label is too long; the maximum is ${MAX_LABEL_LENGTH} characters`);
  }
  return printable(label);
}

/**
 * The one cleaner of every string from the state file or from tool input that goes into a tool
 * result, the hook output or a log line: made safe to print on one line and cut to the label limit.
 * Apply it to each value that is put into a message, not to a whole message of this program.
 */
export function printable(s: string): string {
  const chars = [...sanitizeText(s)];
  return chars.length > MAX_LABEL_LENGTH ? `${chars.slice(0, MAX_LABEL_LENGTH).join("")}...` : chars.join("");
}

/** A label from the state file, for a tool result: no label stays no label. */
export function printableLabel(label: string | null): string | null {
  return label === null ? null : printable(label);
}
