/**
 * Fixed, reviewed list of paragraph texts that may be absent from converter
 * output on purpose (template chrome / heading-number-only lines).
 * Do not generate this from a live convert run.
 */
export const DOCX_INTENTIONAL_OMISSIONS: readonly string[] = [
  // Document chrome sometimes omitted or replaced by front matter / fallbacks
  "Cerita Alkitab Terbuka",
  // Word Title for stories 2–16; Abel C normalizes front matter to Cerita Alkitab Terbuka
  "Alkitab Bergambar Untuk Semua",
  // Truncated run in story 7 ("A" missing) — full title is in front matter
  "lkitab Bergambar Untuk Semua",
  // English cover line; Indonesian subtitle "Stefanus dan Filipus" is used
  "Stefanus and Filipus",
  // Cover title whose wording differs slightly from the preferred subtitle
  // (Pria vs Orang); subtitle wins from extractSubtitle
  "Yesus Menyembuhkan Pria yang Kerasukan Setan dan Seorang Wanita yang Sakit",
];
