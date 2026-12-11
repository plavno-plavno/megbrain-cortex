/**
 * Letter roll on hovering a parent with class `roll`: each letter slides up and a copy slides into
 * its place with a 25 ms stagger per letter (styles in globals.css, `.roll-char`).
 * Screen readers read the text once: the copies are hidden.
 */
/** Whether the text contains right-to-left script (Hebrew, Arabic, Urdu). */
const RTL_SCRIPT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/**
 * Text direction is set on the inline element: letters and words are split into separate blocks,
 * otherwise their order would reverse on an RTL page; alignment remains controlled by the paragraph.
 */
const dirOf = (text: string) => (RTL_SCRIPT.test(text) ? "rtl" : "ltr");

export function RollingText({ text, className }: { text: string; className?: string }) {
  // Arabic script is not split by letter: characters are joined and change shape.
  if (dirOf(text) === "rtl")
    return (
      <span className={className} dir="rtl">
        {text}
      </span>
    );
  return (
    <span className={className} aria-label={text}>
      <span aria-hidden="true" dir="ltr">
        {Array.from(text).map((ch, i) =>
          ch === " " ? (
            <span key={i} className="roll-space" />
          ) : (
            <span key={i} className="roll-char">
              <span>{ch}</span>
              <span>{ch}</span>
            </span>
          ),
        )}
      </span>
    </span>
  );
}

/** Heading that reveals word by word from behind a mask. */
export function MaskedHeading({ text, className, as: Tag = "h2" }: { text: string; className?: string; as?: "h1" | "h2" }) {
  return (
    <Tag className={className} aria-label={text}>
      <span dir={dirOf(text)}>
        {text.split(" ").map((w, i) => (
          <span key={i} className="mask-line" aria-hidden="true">
            <span>{w}&nbsp;</span>
          </span>
        ))}
      </span>
    </Tag>
  );
}
