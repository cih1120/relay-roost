// A panel question is read alone, away from the conversation it came from. These are the wordings that point back into
// that conversation, or end in an arrow with nothing after it. They only warn: nothing is refused for wording.
const BACK_REFERENCE = /上面|上一則|上一段|上述|前述|上表|下表|表格|第\s*[0-9０-９一二三四五六七八九十]+\s*[題組項條]|見\s*\S*(?:report|報告)/i;
const EMPTY_ARROW = /(?:->|→|⇒)\s*$/;

/** One plain-language warning per field that would not read on its own; empty when every field does. */
export function wordingWarnings({ text, options = [] } = {}) {
  const warnings = [];
  const check = (value, label) => {
    if (typeof value !== "string") return;
    const reference = BACK_REFERENCE.exec(value)?.[0];
    if (reference) warnings.push(`${label}「${value}」提到「${reference}」，面板上看不到那段內容：把要選的東西直接寫進${label}`);
    if (EMPTY_ARROW.test(value)) warnings.push(`${label}「${value}」箭頭後面沒有內容：寫完下一步是什麼`);
  };
  check(text, "題目");
  options.forEach((option) => check(option, "選項"));
  return warnings;
}
