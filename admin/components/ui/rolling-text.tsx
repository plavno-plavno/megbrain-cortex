/**
 * Перекат букв при наведении на родителя с классом `roll`: каждая буква уезжает вверх, на её место
 * выезжает копия, с задержкой 25 мс между буквами (стили — globals.css, `.roll-char`).
 * Для экранного диктора текст читается один раз: копии скрыты.
 */
/** Есть ли в тексте письмо справа налево (иврит, арабское письмо, урду). */
const RTL_SCRIPT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/**
 * Направление текста задаётся на строчном элементе: буквы и слова разбиты на отдельные блоки, и без этого
 * на странице справа налево их порядок перевернулся бы; выравнивание остаётся за абзацем.
 */
const dirOf = (text: string) => (RTL_SCRIPT.test(text) ? "rtl" : "ltr");

export function RollingText({ text, className }: { text: string; className?: string }) {
  // Арабское письмо по буквам не делится: буквы связаны и меняют форму.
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

/** Заголовок, проявляющийся из-под маски по словам. */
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
