// Text from callers (labels, ids, zone names, durations, times) and from the state file (labels,
// ids) is printed into tool results, into the notify hook's additionalContext and into log lines.
// A code point that can start a new line, reorder the output or hide text is replaced by a space,
// one code point for one. The set comes from Unicode properties, so the engine covers new code
// points and no table needs a new row:
//   - Default_Ignorable_Code_Point: zero-width characters, the soft hyphen, fillers, variation
//     selectors, tag characters (invisible text that a model can read), bidi isolates, invisible
//     operators and the unassigned code points that are reserved as ignorable;
//   - Cc controls (also \n and \r), Cf format characters (the bidi controls), Cs (a lone
//     surrogate), Co (private use), Cn (unassigned) and the separators Zl and Zp.
// The two exceptions keep emoji sequences whole, and there are no others:
//   - U+200D (zero-width joiner) stays only between two pictographs, which may carry a skin tone
//     or U+FE0F before the joiner (family, couple and profession emoji);
//   - U+FE0F (emoji presentation) stays only after a pictograph, or after 0-9, # or * when
//     U+20E3 (keycap) follows.
// A flag of two regional indicators needs no exception: the indicators are symbols. A flag of
// tag characters (England, Scotland, Wales) loses its tags, as every tag character does.
const PICTOGRAPH = String.raw`\p{Extended_Pictographic}`;
const FORBIDDEN = String.raw`\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}`;
const UNSAFE_RE = new RegExp(
  [
    String.raw`(?<!${PICTOGRAPH}[\u{FE0F}\u{1F3FB}-\u{1F3FF}]*)\u{200D}`, // a joiner that does not follow a pictograph
    String.raw`\u{200D}(?!${PICTOGRAPH})`, // a joiner that does not precede one
    String.raw`(?<!${PICTOGRAPH}|[0-9#*])\u{FE0F}`, // a presentation selector after nothing that it can follow
    String.raw`(?<=[0-9#*])\u{FE0F}(?!\u{20E3})`, // after 0-9, # or *, without the keycap
    String.raw`(?![\u{200D}\u{FE0F}])[${FORBIDDEN}]`, // every other code point of the set
  ].join("|"),
  "gu",
);

/** The longest label a tool accepts, in characters. */
export const MAX_LABEL_LENGTH = 200;

/** Replace every unsafe code point with a space. */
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
 * Only the first MAX_LABEL_LENGTH + 1 code points are read, so a huge text costs no more than a
 * short one, and the cut is by code point, so it never leaves half of a surrogate pair.
 */
export function printable(s: string): string {
  const head: string[] = [];
  for (const ch of s) {
    head.push(ch);
    if (head.length > MAX_LABEL_LENGTH) break;
  }
  const clean = [...sanitizeText(head.join(""))]; // one code point for one: the cut points are the same
  return head.length > MAX_LABEL_LENGTH ? `${clean.slice(0, MAX_LABEL_LENGTH).join("")}...` : clean.join("");
}

/** A label from the state file, for a tool result: no label stays no label. */
export function printableLabel(label: string | null): string | null {
  return label === null ? null : printable(label);
}
