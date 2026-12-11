// Text from callers (labels) and from the state file (labels, ids) is printed
// into tool results and into the notify hook's additionalContext. Control
// characters, line and paragraph separators and bidi controls are replaced by a
// space, so such text cannot start a new line or reorder the output.
const UNSAFE_CODES: Array<[number, number]> = [
  [0x00, 0x1f], // C0 controls, including \n and \r
  [0x7f, 0x9f], // DEL and C1 controls
  [0x2028, 0x2029], // line and paragraph separators
  [0x202a, 0x202e], // bidi embedding and override
  [0x2066, 0x2069], // bidi isolates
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
  return sanitizeText(label);
}

/** Text from the state file, made safe to print on one line and cut to the label limit. */
export function printable(s: string): string {
  const chars = [...sanitizeText(s)];
  return chars.length > MAX_LABEL_LENGTH ? `${chars.slice(0, MAX_LABEL_LENGTH).join("")}...` : chars.join("");
}
