/**
 * One KBBI spelling across the Indonesian OBS-TF text (Abel, 1 dic 2026): «mukjizat» (not «mujizat») and «apa pun»
 * (not «apapun»). Applied by convert:id:docx to the final text, after the review decisions. HTML comments (notes,
 * the AI-translation marks) are left as they are. Whole words only («kemujizatan», «apapunlah» stay).
 */
const RULES: Array<[RegExp, (m: string, first: string) => string]> = [
  [/(?<![\p{L}\p{N}])([Mm])ujizat(?![\p{L}\p{N}])/gu, (_m, f) => `${f}ukjizat`],
  [/(?<![\p{L}\p{N}])([Aa])papun(?![\p{L}\p{N}])/gu, (_m, f) => `${f}pa pun`],
];

export function applyKbbiSpelling(text: string): string {
  return text
    .split(/(<!--[\s\S]*?-->)/)
    .map((part) => (part.startsWith("<!--") ? part : RULES.reduce((s, [re, fn]) => s.replace(re, fn), part)))
    .join("");
}
