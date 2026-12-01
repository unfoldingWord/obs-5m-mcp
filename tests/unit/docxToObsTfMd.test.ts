import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  convertDocxToObsTfMd,
  extractDocxParagraphTexts,
  extractDocxPlainText,
  findUnplacedParagraphs,
  unescapeDocxText,
} from "../../src/content/docxToObsTfMd.js";
import {
  applyStory47AiFill,
  AI_TRANSLATION_COMMENT,
  ENGLISH_STORY1_PAGE_BREAK_LANDMARKS,
  pageBreakLandmarks,
  unitForStory,
} from "../../src/content/devotionalUnits.js";
import { parseObsTfStoryMarkdown } from "../../src/content/obsTfParser.js";
import { DOCX_INTENTIONAL_OMISSIONS } from "../../src/content/docxIntentionalOmissions.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const incomingDir = path.join(root, "data/incoming-docx");

/** Minimal OOXML paragraph with optional HeadingN / Title style. */
function p(text: string, style?: string): string {
  const pPr = style
    ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`
    : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

const DOCX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const DOCX_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

/** Build a tiny .docx from raw paragraph XML fragments. */
export function buildTestDocxFromParagraphXml(
  paragraphXmlParts: string[],
): Uint8Array {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphXmlParts.join("")}</w:body>
</w:document>`;
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(DOCX_CONTENT_TYPES),
    "_rels/.rels": new TextEncoder().encode(DOCX_RELS),
    "word/document.xml": new TextEncoder().encode(documentXml),
  });
}

/** Build a tiny .docx (ZIP of OOXML) for unit tests — never commit real Drive files. */
export function buildTestDocx(
  paragraphs: Array<{ text: string; style?: string }>,
): Uint8Array {
  return buildTestDocxFromParagraphXml(
    paragraphs.map((x) => p(x.text, x.style)),
  );
}

function sampleStoryDocx(opts?: {
  communityActivities?: number;
  omitKeyIdea?: boolean;
  withEscapes?: boolean;
}): Uint8Array {
  const n = opts?.communityActivities ?? 2;
  const activities = Array.from({ length: n }, (_, i) => [
    {
      text: `1.${i + 1} Aktivitas ${i + 1}`,
      style: "Heading3",
    },
    { text: `Isi aktivitas ${i + 1}.` },
  ]).flat();

  const keyIdea = opts?.omitKeyIdea
    ? []
    : [
        { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
        {
          text: opts?.withEscapes
            ? "Ide utama dengan \\! dan \\[kutipan\\]."
            : "Ide utama cerita pendek untuk uji.",
        },
      ];

  return buildTestDocx([
    { text: "Cerita Alkitab Terbuka", style: "Title" },
    { text: "Judul Uji", style: "Subtitle" },
    { text: "0 Pengantar", style: "Heading2" },
    ...keyIdea,
    { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
    { text: "Ayat iman di sini." },
    { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
    { text: "Rangkuman singkat metanarasi." },
    { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
    { text: "02-01" },
    { text: "Teks bingkai satu untuk cerita uji." },
    { text: "02-02" },
    { text: "Teks bingkai dua untuk cerita uji." },
    { text: "Sebuah Cerita Alkitab dari: Kejadian 1" },
    {
      text: "1 Studi Komunitas: Kegiatan Bersama",
      style: "Heading2",
    },
    ...activities,
    {
      text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita",
      style: "Heading2",
    },
    { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
    { text: "02-01", style: "Heading4" },
    { text: "Apa yang terjadi di bingkai satu?" },
    { text: "Sesuatu terjadi." },
    { text: "02-02", style: "Heading4" },
    { text: "Apa yang terjadi di bingkai dua?" },
    { text: "Hal lain." },
    { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
    { text: "02-01", style: "Heading4" },
    {
      text: "Allah. Istilah Allah merujuk pada pencipta. Bagaimana Anda mengartikan Allah?",
    },
    {
      text: "3 Dialog Teologis: Membahas Makna dari Cerita",
      style: "Heading2",
    },
    { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
    { text: "Bagaimana Allah bertindak? (02-01)" },
    { text: "Allah menciptakan. (02-01)" },
    { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
    { text: "1. Apa yang kita pelajari tentang Allah?" },
    { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
    { text: "Catatan naskah awal." },
    {
      text: "4 Refleksi Pribadi: Mengikuti Pengajaran dari Cerita",
      style: "Heading2",
    },
    { text: "4.1 Refleksi Jurnal", style: "Heading3" },
    { text: "1. Bagaimana Anda merespons?" },
    { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
    { text: "Catatan pemeriksaan." },
    { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
    { text: "Praktik pelayanan teks." },
    { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
    { text: "Penjangkauan misi teks." },
    { text: "7 Kesimpulan", style: "Heading2" },
    { text: "Kesimpulan akhir." },
  ]);
}

function listIncomingDocx(): string[] {
  if (!existsSync(incomingDir)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) {
        if (name.name === "PDF OBS Indonesia") continue;
        walk(full);
      } else if (/^OBS \d+ \(Indonesia\)\.docx$/i.test(name.name)) {
        out.push(full);
      }
    }
  };
  walk(incomingDir);
  return out;
}

describe("docxToObsTfMd", () => {
  it("strips numeric prefixes from headings", () => {
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx(),
    });
    expect(storyMarkdown).toMatch(/^## Pengantar/m);
    expect(storyMarkdown).toMatch(/^### Pokok Pikiran Utama/m);
    expect(storyMarkdown).not.toMatch(/^##\s+\d+\b/m);
    expect(storyMarkdown).not.toMatch(/^###\s+\d+\.\d+\b/m);
  });

  it("supports variable section-1 activity counts", () => {
    const four = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx({ communityActivities: 4 }),
    });
    const seven = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx({ communityActivities: 7 }),
    });
    // Activities live in Community Study TX section (English shape)
    expect(four.communityStudyMarkdown).toContain("Aktivitas 4");
    expect(four.communityStudyMarkdown).not.toContain("Aktivitas 5");
    expect(seven.communityStudyMarkdown).toContain("Aktivitas 7");
    expect(
      seven.communityStudyMarkdown?.match(/### Aktivitas \d+/g)?.length,
    ).toBe(7);
  });

  it("unescapes \\! and \\[", () => {
    expect(unescapeDocxText("halo \\! dunia \\[x\\]")).toBe("halo ! dunia [x]");
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx({ withEscapes: true }),
    });
    expect(storyMarkdown).toContain("Ide utama dengan ! dan [kutipan].");
    expect(storyMarkdown).not.toContain("\\!");
    expect(storyMarkdown).not.toContain("\\[");
  });

  it("reads bare frame ids and Heading4 frame ids", () => {
    const plain = extractDocxPlainText(sampleStoryDocx());
    expect(plain).toMatch(/^02-01$/m);
    expect(plain).toMatch(/^02-02$/m);
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx(),
    });
    const parsed = parseObsTfStoryMarkdown(storyMarkdown);
    expect(parsed.frames.map((f) => f.id)).toEqual(["02-01", "02-02"]);
    expect(storyMarkdown).toContain("######### 02-01");
    expect(parsed.movements[0]?.observation?.length).toBeGreaterThan(0);
  });

  it("reports a missing heading instead of silently dropping it", () => {
    const result = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: sampleStoryDocx({ omitKeyIdea: true }),
    });
    expect(result.missingHeadings.map((h) => h.id)).toContain("0.1");
    expect(result.missingHeadings.some((h) => h.key === "keyIdea")).toBe(true);
  });

  it("emits Heading-styled verse paragraphs as plain text, not H1", () => {
    // Finding 1: Word marks a creedal/activity verse as Heading1 ("1 Selanjutnya…").
    const docx = buildTestDocxFromParagraphXml([
      p("Cerita Alkitab Terbuka", "Title"),
      p("Judul Uji", "Subtitle"),
      p("0 Pengantar", "Heading2"),
      p("0.1 Pokok Pikiran Utama", "Heading3"),
      p("Ide."),
      p("0.2 Ayat Pengakuan Iman", "Heading3"),
      p("Ayat."),
      p("0.3 Rangkuman Metanarasi", "Heading3"),
      p("Meta."),
      p("0.4 Cerita Alkitab Terbuka: Judul Uji", "Heading3"),
      p("02-01"),
      p("Bingkai."),
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">1 Selanjutnya, saudara-saudara, berdoalah untuk kami. 2 Tesalonika 3:1-2</w:t></w:r></w:p>`,
      p("1 Studi Komunitas: Kegiatan Bersama", "Heading2"),
      p("1.1 Aktivitas Satu", "Heading3"),
      p("Isi."),
      p("2 Penafsiran Alkitabiah: Mengamati Detail Cerita", "Heading2"),
      p("2.1 Pertanyaan-Pertanyaan Observasi", "Heading3"),
      p("02-01", "Heading4"),
      p("Apa?"),
      p("Itu."),
      p("2.2 Pertanyaan-Pertanyaan Penerjemahan", "Heading3"),
      p("02-01", "Heading4"),
      p("Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?"),
      p("3 Dialog Teologis: Membahas Makna", "Heading2"),
      p("3.1 Pertanyaan-pertanyaan Diskursus", "Heading3"),
      p("Bagaimana? (02-01)"),
      p("Jawaban. (02-01)"),
      p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
      p("1. Apa?"),
      p("3.3 Naskah Awal Terjemahan", "Heading3"),
      p("Draft."),
      p("4 Refleksi Pribadi: Mengikuti", "Heading2"),
      p("4.1 Refleksi Jurnal", "Heading3"),
      p("1. Bagaimana?"),
      p("4.2 Pemeriksaan Tim", "Heading3"),
      p("Check."),
      p("5 Praktik Pelayanan: Melayani", "Heading2"),
      p("Ministry."),
      p("6 Penjangkauan Misi: Berbagi", "Heading2"),
      p("Mission."),
      p("7 Kesimpulan", "Heading2"),
      p("Done."),
    ]);
    const plain = extractDocxPlainText(docx);
    expect(plain).toMatch(
      /^1 Selanjutnya, saudara-saudara, berdoalah untuk kami\. 2 Tesalonika 3:1-2$/m,
    );
    expect(plain).not.toMatch(/^#\s*1 Selanjutnya/m);
    const { storyMarkdown, communityStudyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    expect(storyMarkdown).toMatch(
      /!\[\[obs-devotionals-unit-\d+#Studi Komunitas:/,
    );
    expect(communityStudyMarkdown).toMatch(/^## Studi Komunitas:/m);
    expect(storyMarkdown).not.toMatch(/^# Selanjutnya/m);
    expect(communityStudyMarkdown).not.toMatch(/^# Selanjutnya/m);
  });

  it("keeps a space when w:tab separates a bare frame id from following text", () => {
    // Finding 2: real files glue "19-02" + question when <w:tab/> / <w:br/> are dropped.
    const docx = buildTestDocxFromParagraphXml([
      p("Cerita Alkitab Terbuka", "Title"),
      p("Judul Uji", "Subtitle"),
      p("0 Pengantar", "Heading2"),
      p("0.1 Pokok Pikiran Utama", "Heading3"),
      p("Ide."),
      p("0.2 Ayat Pengakuan Iman", "Heading3"),
      p("Ayat."),
      p("0.3 Rangkuman Metanarasi", "Heading3"),
      p("Meta."),
      p("0.4 Cerita Alkitab Terbuka: Judul Uji", "Heading3"),
      p("02-01"),
      p("Bingkai satu."),
      p("02-02"),
      p("Bingkai dua."),
      p("1 Studi Komunitas: Kegiatan", "Heading2"),
      p("1.1 Aktivitas", "Heading3"),
      p("Isi."),
      p("2 Penafsiran Alkitabiah: Mengamati Detail Cerita", "Heading2"),
      p("2.1 Pertanyaan-Pertanyaan Observasi", "Heading3"),
      `<w:p><w:r><w:t xml:space="preserve">02-02</w:t><w:tab/><w:t xml:space="preserve">Siapakah nabi pada masa pemerintahan raja Ahab?</w:t></w:r></w:p>`,
      p("Elia adalah seorang nabi."),
      p("2.2 Pertanyaan-Pertanyaan Penerjemahan", "Heading3"),
      p("02-01", "Heading4"),
      p("Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?"),
      p("02-02", "Heading4"),
      p("Nabi. Istilah nabi. Bagaimana Anda mengartikan nabi?"),
      p("3 Dialog Teologis: Membahas Makna", "Heading2"),
      p("3.1 Pertanyaan-pertanyaan Diskursus", "Heading3"),
      p("Bagaimana? (02-01)"),
      p("Jawaban. (02-01)"),
      p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
      p("1. Apa?"),
      p("3.3 Naskah Awal Terjemahan", "Heading3"),
      p("Draft."),
      p("4 Refleksi Pribadi: Mengikuti", "Heading2"),
      p("4.1 Refleksi Jurnal", "Heading3"),
      p("1. Bagaimana?"),
      p("4.2 Pemeriksaan Tim", "Heading3"),
      p("Check."),
      p("5 Praktik Pelayanan: Melayani", "Heading2"),
      p("Ministry."),
      p("6 Penjangkauan Misi: Berbagi", "Heading2"),
      p("Mission."),
      p("7 Kesimpulan", "Heading2"),
      p("Done."),
    ]);
    const plain = extractDocxPlainText(docx);
    expect(plain).toMatch(/^02-02$/m);
    expect(plain).toContain("Siapakah nabi pada masa pemerintahan raja Ahab?");
    expect(plain).not.toContain("02-02Siapakah");
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    expect(storyMarkdown).toMatch(/^#### 02-02\s*$/m);
    expect(storyMarkdown).not.toContain("02-02Siapakah");
  });

  it("does not treat w:b w:val=\"0\" as bold for unnumbered section promotion", () => {
    // Finding 3: lazy pPr match walked into runs; val="0" counted as bold.
    const docx = buildTestDocxFromParagraphXml([
      p("Cerita Alkitab Terbuka", "Title"),
      `<w:p><w:pPr><w:b w:val="0"/></w:pPr><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Kesimpulan</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t>Ini bukan heading, hanya teks dengan bold apagado.</w:t></w:r></w:p>`,
    ]);
    const plain = extractDocxPlainText(docx);
    expect(plain).toMatch(/^Kesimpulan$/m);
    expect(plain).not.toMatch(/^#+\s+.*Kesimpulan/m);
  });

  it("promotes bold unnumbered section titles when Heading styles are missing", () => {
    // Minimal OOXML with bold (no HeadingN) — mirrors stories 7 / 45–50
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Cerita Alkitab Terbuka</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>0 Pengantar</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Pokok Pikiran Utama</w:t></w:r></w:p>
    <w:p><w:r><w:t>Ide utama tanpa heading style.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Ayat Pengakuan Iman</w:t></w:r></w:p>
    <w:p><w:r><w:t>Ayat di sini.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Rangkuman Metanarasi</w:t></w:r></w:p>
    <w:p><w:r><w:t>Meta di sini.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Cerita Alkitab: Judul Bold</w:t></w:r></w:p>
    <w:p><w:r><w:t>02-01</w:t></w:r></w:p>
    <w:p><w:r><w:t>Bingkai satu.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Studi Komunitas: Uji Bold</w:t></w:r></w:p>
    <w:p><w:r><w:t>Komunitas body.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Interpretasi Alkitab: Mengamati Detail Cerita</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Pertanyaan-pertanyaan Observasi</w:t></w:r></w:p>
    <w:p><w:r><w:t>02-01</w:t></w:r></w:p>
    <w:p><w:r><w:t>Apa itu?</w:t></w:r></w:p>
    <w:p><w:r><w:t>Itu.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>2.2 Pertanyaan-pertanyaan Penerjemahan</w:t></w:r></w:p>
    <w:p><w:r><w:t>02-01</w:t></w:r></w:p>
    <w:p><w:r><w:t>Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Dialog Teologis: Membahas Makna</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>3.1 Pertanyaan-pertanyaan Diskursus</w:t></w:r></w:p>
    <w:p><w:r><w:t>Bagaimana? (02-01)</w:t></w:r></w:p>
    <w:p><w:r><w:t>Jawaban. (02-01)</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>3.2 Pertanyaan-pertanyaan Teologis</w:t></w:r></w:p>
    <w:p><w:r><w:t>1. Apa?</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>3.3 Naskah Awal Terjemahan</w:t></w:r></w:p>
    <w:p><w:r><w:t>Draft.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Refleksi Pribadi: Mengikuti</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>4.1 Refleksi Jurnal</w:t></w:r></w:p>
    <w:p><w:r><w:t>1. Bagaimana?</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>4.2 Pemeriksaan Tim</w:t></w:r></w:p>
    <w:p><w:r><w:t>Check.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Praktik Pelayanan: Melayani</w:t></w:r></w:p>
    <w:p><w:r><w:t>Ministry.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Penjangkauan Misi: Berbagi</w:t></w:r></w:p>
    <w:p><w:r><w:t>Mission.</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Kesimpulan</w:t></w:r></w:p>
    <w:p><w:r><w:t>Done.</w:t></w:r></w:p>
  </w:body>
</w:document>`;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const docx = zipSync({
      "[Content_Types].xml": new TextEncoder().encode(contentTypes),
      "_rels/.rels": new TextEncoder().encode(rels),
      "word/document.xml": new TextEncoder().encode(documentXml),
    });
    const { storyMarkdown, missingHeadings } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    expect(missingHeadings.map((h) => h.id)).not.toContain("0.1");
    expect(storyMarkdown).toMatch(/######### 02-01/);
    expect(storyMarkdown).toMatch(/^### Pokok Pikiran Utama/m);
    expect(parseObsTfStoryMarkdown(storyMarkdown).frames.length).toBe(1);
  });

  it("matches late sections by title when Word uses old 0–6 numbering (story 33)", () => {
    // Finding C2.1: 3.3 Pemeriksaan Tim / 4 Praktik / 5 Penjangkauan / 6 Kesimpulan
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "33-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
      { text: "1.1 Aktivitas", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitab: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "33-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "33-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (33-01)" },
      { text: "Jawaban. (33-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      // Old template: checking / ministry / missional / conclusion under 3.3–6
      { text: "3.3 Pemeriksaan Tim", style: "Heading3" },
      { text: "Isi pemeriksaan tim unik story33." },
      { text: "4 Praktik Pelayanan: Melayani Gereja dengan Cerita", style: "Heading2" },
      { text: "4.1 Pelayanan Gereja", style: "Heading3" },
      { text: "Isi pelayanan gereja unik story33." },
      { text: "4.2 Pemeriksaan Komunitas Gereja", style: "Heading3" },
      { text: "Isi pemeriksaan komunitas unik story33." },
      { text: "5 Penjangkauan Misi: Membagikan Kebenaran Cerita", style: "Heading2" },
      { text: "Isi penjangkauan misi unik story33." },
      { text: "6 Kesimpulan", style: "Heading2" },
      { text: "Isi kesimpulan unik story33." },
    ]);
    const { storyMarkdown, transclusions } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 33,
      docxBytes: docx,
    });
    expect(storyMarkdown).toContain("![[movement_3_checking]]");
    expect(storyMarkdown).toContain("![[movement_4]]");
    expect(storyMarkdown).toContain("![[movement_5]]");
    expect(storyMarkdown).toContain("![[conclusion]]");
    expect(storyMarkdown).not.toContain("![[movement_2_drafting]]");
    expect(storyMarkdown).not.toMatch(/^# Pemeriksaan Tim/m);
    expect(storyMarkdown).not.toMatch(/^# Penjangkauan Misi/m);
    expect(transclusions["movement_3_checking.md"]).toContain(
      "Isi pemeriksaan tim unik story33.",
    );
    expect(transclusions["movement_4.md"]).toContain(
      "Isi pelayanan gereja unik story33.",
    );
    expect(transclusions["movement_5.md"]).toContain(
      "Isi penjangkauan misi unik story33.",
    );
    expect(transclusions["conclusion.md"]).toContain(
      "Isi kesimpulan unik story33.",
    );
  });

  it("does not promote a plain verse paragraph that starts with a verse number (story 47)", () => {
    // Finding C2.3: "2 Bertekunlah… 3 Berdoa…" must stay plain even without Heading styles.
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "47-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
      { text: "1.3 Membaca Bagian Alkitab (3-5 menit)", style: "Heading3" },
      {
        text: "2 Bertekunlah dalam doa dan dalam pada itu berjaga-jagalah sambil mengucap syukur. 3 Berdoa jugalah untuk kami, supaya Allah membuka pintu. Kolose 4 :2-6",
      },
      { text: "1.4 Mendiskusikan Bagian Alkitab (10-15 menit)", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitab: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "47-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "47-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (47-01)" },
      { text: "Jawaban. (47-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
      { text: "Draft." },
      { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
      { text: "4.1 Refleksi Jurnal", style: "Heading3" },
      { text: "1. Bagaimana?" },
      { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
      { text: "Check." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
    ]);
    const plain = extractDocxPlainText(docx);
    expect(plain).toMatch(
      /^2 Bertekunlah dalam doa dan dalam pada itu berjaga-jagalah/m,
    );
    expect(plain).not.toMatch(/^#+\s*2 Bertekunlah/m);
    const { storyMarkdown, communityStudyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 47,
      docxBytes: docx,
    });
    const blob = `${storyMarkdown}\n${communityStudyMarkdown ?? ""}`;
    expect(blob).toContain("2 Bertekunlah dalam doa");
    expect(blob).not.toMatch(/^##\s*2 Bertekunlah/m);
    expect(blob).not.toMatch(/^##\s*Bertekunlah/m);
  });

  it("keeps Refleksi Jurnal questions when the Word file omits the 4.1 heading (story 46)", () => {
    // Finding C2.2: questions sit under section 4 with no "Refleksi Jurnal" heading.
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "Pengantar" }, // unnumbered, no Heading style
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "46-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
      { text: "1.1 Aktivitas", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "46-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "46-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (46-01)" },
      { text: "Jawaban. (46-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
      { text: "Draft." },
      { text: "4 Refleksi Pribadi: Mengikuti Pengajaran dari Cerita", style: "Heading2" },
      {
        text: "Ambil waktu sejenak untuk membiarkan cerita ini mengevaluasi kehidupan Anda sendiri.",
      },
      {
        text: "Perubahan/transformasi seperti apa yang telah Allah lakukan dalam hidup Anda sebagai hasil dari menjadi seorang Kristen?",
      },
      {
        text: "Dengan cara apa Allah terus mengubah Anda saat Anda mengikut Yesus?",
      },
      { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
      { text: "Check." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
    ]);
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 46,
      docxBytes: docx,
    });
    expect(storyMarkdown).toMatch(/^#{2,3}\s*Refleksi Jurnal/m);
    const afterJournal =
      storyMarkdown.split(/^#{2,3}\s*Refleksi Jurnal\s*$/m)[1] ?? "";
    expect(afterJournal).toContain(
      "Perubahan/transformasi seperti apa yang telah Allah lakukan",
    );
    expect(afterJournal).toContain(
      "Dengan cara apa Allah terus mengubah Anda saat Anda mengikut Yesus?",
    );
    // Must not only be mashed into the personal-reflection intro above Jurnal.
    const beforeJournal =
      storyMarkdown.split(/^#{2,3}\s*Refleksi Jurnal\s*$/m)[0] ?? "";
    expect(beforeJournal).not.toContain(
      "Perubahan/transformasi seperti apa yang telah Allah lakukan",
    );
  });

  it("reports unplaced paragraphs that never appear in story or transclusions", () => {
    // Finding C2.3 coverage: a unique body line must surface or be flagged.
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide unik coverage AAA111." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "02-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
      { text: "1.1 Aktivitas", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "02-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "02-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (02-01)" },
      { text: "Jawaban. (02-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
      { text: "Draft." },
      { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
      { text: "4.1 Refleksi Jurnal", style: "Heading3" },
      { text: "1. Bagaimana?" },
      { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
      { text: "Check." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
      // Simulates content the converter would drop — used only via findUnplacedParagraphs
      { text: "PARRAFO HUERFANO UNIQUE_XYZ_SHOULD_FLAG" },
    ]);
    const paragraphs = extractDocxParagraphTexts(docx);
    expect(paragraphs).toContain("PARRAFO HUERFANO UNIQUE_XYZ_SHOULD_FLAG");
    // Output without that orphan → must be reported
    const placedOnly = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: buildTestDocx([
        { text: "Cerita Alkitab Terbuka", style: "Title" },
        { text: "Judul Uji", style: "Subtitle" },
        { text: "0 Pengantar", style: "Heading2" },
        { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
        { text: "Ide unik coverage AAA111." },
        { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
        { text: "Ayat." },
        { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
        { text: "Meta." },
        { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
        { text: "02-01" },
        { text: "Bingkai." },
        { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
        { text: "1.1 Aktivitas", style: "Heading3" },
        { text: "Isi." },
        { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
        { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Apa?" },
        { text: "Itu." },
        { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
        { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
        { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
        { text: "Bagaimana? (02-01)" },
        { text: "Jawaban. (02-01)" },
        { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
        { text: "1. Apa?" },
        { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
        { text: "Draft." },
        { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
        { text: "4.1 Refleksi Jurnal", style: "Heading3" },
        { text: "1. Bagaimana?" },
        { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
        { text: "Check." },
        { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
        { text: "Ministry." },
        { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
        { text: "Mission." },
        { text: "7 Kesimpulan", style: "Heading2" },
        { text: "Done." },
      ]),
    });
    const outputBlob = [
      placedOnly.storyMarkdown,
      ...Object.values(placedOnly.transclusions),
    ].join("\n");
    const unplaced = findUnplacedParagraphs(
      paragraphs,
      outputBlob,
      DOCX_INTENTIONAL_OMISSIONS,
    );
    expect(unplaced.some((p) => p.includes("UNIQUE_XYZ_SHOULD_FLAG"))).toBe(
      true,
    );
    // Same paragraphs against their own conversion must be clean (orphan still in input list
    // would flag — so check the placed-only conversion's own paragraphs).
    const placedParas = extractDocxParagraphTexts(
      buildTestDocx([
        { text: "Cerita Alkitab Terbuka", style: "Title" },
        { text: "Judul Uji", style: "Subtitle" },
        { text: "0 Pengantar", style: "Heading2" },
        { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
        { text: "Ide unik coverage AAA111." },
        { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
        { text: "Ayat." },
        { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
        { text: "Meta." },
        { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
        { text: "02-01" },
        { text: "Bingkai." },
        { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
        { text: "1.1 Aktivitas", style: "Heading3" },
        { text: "Isi." },
        { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
        { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Apa?" },
        { text: "Itu." },
        { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
        { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
        { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
        { text: "Bagaimana? (02-01)" },
        { text: "Jawaban. (02-01)" },
        { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
        { text: "1. Apa?" },
        { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
        { text: "Draft." },
        { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
        { text: "4.1 Refleksi Jurnal", style: "Heading3" },
        { text: "1. Bagaimana?" },
        { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
        { text: "Check." },
        { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
        { text: "Ministry." },
        { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
        { text: "Mission." },
        { text: "7 Kesimpulan", style: "Heading2" },
        { text: "Done." },
      ]),
    );
    const clean = findUnplacedParagraphs(
      placedParas,
      [
        placedOnly.storyMarkdown,
        ...Object.values(placedOnly.transclusions),
        placedOnly.communityStudyMarkdown ?? "",
      ].join("\n"),
      DOCX_INTENTIONAL_OMISSIONS,
    );
    expect(clean).toEqual([]);
  });

  /** OOXML paragraph with Word auto-numbering (numPr). */
  function pNum(text: string, numId = "1", opts?: { boldSpans?: Array<{ bold: boolean; text: string }> }): string {
    const runs = opts?.boldSpans
      ? opts.boldSpans
          .map((s) =>
            s.bold
              ? `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${s.text}</w:t></w:r>`
              : `<w:r><w:t xml:space="preserve">${s.text}</w:t></w:r>`,
          )
          .join("")
      : `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
    return `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${runs}</w:p>`;
  }

  function minimalStoryParagraphs(extra: string[]): string[] {
    return [
      p("Cerita Alkitab Terbuka", "Title"),
      p("Judul Uji", "Subtitle"),
      p("0 Pengantar", "Heading2"),
      p("0.1 Pokok Pikiran Utama", "Heading3"),
      p("Ide."),
      p("0.2 Ayat Pengakuan Iman", "Heading3"),
      p("Ayat."),
      p("0.3 Rangkuman Metanarasi", "Heading3"),
      p("Meta."),
      p("0.4 Cerita Alkitab Terbuka: Judul Uji", "Heading3"),
      p("02-01"),
      p("Bingkai."),
      p("1 Studi Komunitas: Kegiatan", "Heading2"),
      p("1.1 Aktivitas", "Heading3"),
      p("Isi."),
      p("2 Penafsiran Alkitabiah: Mengamati Detail Cerita", "Heading2"),
      p("2.1 Pertanyaan-Pertanyaan Observasi", "Heading3"),
      p("02-01", "Heading4"),
      p("Apa?"),
      p("Itu."),
      p("2.2 Pertanyaan-Pertanyaan Penerjemahan", "Heading3"),
      p("02-01", "Heading4"),
      p("Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?"),
      p("3 Dialog Teologis: Membahas Makna", "Heading2"),
      p("3.1 Pertanyaan-pertanyaan Diskursus", "Heading3"),
      ...extra,
      p("4 Refleksi Pribadi: Mengikuti", "Heading2"),
      p("4.1 Refleksi Jurnal", "Heading3"),
      pNum("Bagaimana Anda merespons secara pribadi?", "2"),
      p("4.2 Pemeriksaan Tim", "Heading3"),
      p("Check intro."),
      p("Diskusikan dan Revisi", "Heading4"),
      p("Revisi body."),
      pNum("Akurat: apakah ada tambahan?", "3"),
      p("5 Praktik Pelayanan: Melayani", "Heading2"),
      p("Ministry."),
      p("6 Penjangkauan Misi: Berbagi", "Heading2"),
      p("Mission."),
      p("7 Kesimpulan", "Heading2"),
      p("Done."),
    ];
  }

  it("keeps bare frame ids when Word marks the paragraph bold via pPr", () => {
    const docx = buildTestDocxFromParagraphXml([
      p("Cerita Alkitab Terbuka", "Title"),
      p("Judul Uji", "Subtitle"),
      p("0 Pengantar", "Heading2"),
      p("0.1 Pokok Pikiran Utama", "Heading3"),
      p("Ide."),
      p("0.2 Ayat Pengakuan Iman", "Heading3"),
      p("Ayat."),
      p("0.3 Rangkuman Metanarasi", "Heading3"),
      p("Meta."),
      p("0.4 Cerita Alkitab Terbuka: Judul Uji", "Heading3"),
      `<w:p><w:pPr><w:b/></w:pPr><w:r><w:t>02-01</w:t></w:r></w:p>`,
      p("Teks bingkai."),
      p("1 Studi Komunitas: Kegiatan", "Heading2"),
      p("1.1 Aktivitas", "Heading3"),
      p("Isi."),
      p("2 Penafsiran Alkitabiah: Mengamati Detail Cerita", "Heading2"),
      p("2.1 Pertanyaan-Pertanyaan Observasi", "Heading3"),
      p("02-01", "Heading4"),
      p("Apa?"),
      p("Itu."),
      p("2.2 Pertanyaan-Pertanyaan Penerjemahan", "Heading3"),
      p("02-01", "Heading4"),
      p("Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?"),
      p("3 Dialog Teologis: Membahas Makna", "Heading2"),
      p("3.1 Pertanyaan-pertanyaan Diskursus", "Heading3"),
      p("Bagaimana? (02-01)"),
      p("Jawaban. (02-01)"),
      p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
      p("1. Apa?"),
      p("3.3 Naskah Awal Terjemahan", "Heading3"),
      p("Draft."),
      p("4 Refleksi Pribadi: Mengikuti", "Heading2"),
      p("4.1 Refleksi Jurnal", "Heading3"),
      p("1. Bagaimana?"),
      p("4.2 Pemeriksaan Tim", "Heading3"),
      p("Check."),
      p("5 Praktik Pelayanan: Melayani", "Heading2"),
      p("Ministry."),
      p("6 Penjangkauan Misi: Berbagi", "Heading2"),
      p("Mission."),
      p("7 Kesimpulan", "Heading2"),
      p("Done."),
    ]);
    const plain = extractDocxPlainText(docx);
    expect(plain).toMatch(/^02-01$/m);
    expect(plain).not.toMatch(/^\*+02-01\*+$/m);
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    expect(storyMarkdown).toContain("######### 02-01");
  });

  it("emits Word numPr lists as 1. 2. for theological and journal questions", () => {
    // Finding C4.1: Word auto-numbers are not in <w:t>; must come from numPr.
    const docx = buildTestDocxFromParagraphXml(
      minimalStoryParagraphs([
        p(
          "Gunakan pertanyaan diskursus. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
        ),
        `<w:p><w:pPr><w:b/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Bagaimana Allah bertindak dalam cerita? (02-01)</w:t></w:r></w:p>`,
        p("Allah menciptakan dengan firman. (02-01)"),
        p("Allah melihat bahwa semuanya baik. (02-01)"),
        p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
        p(
          "Jawablah pertanyaan-pertanyaan teologi berikut ini dalam sebuah komunitas.",
        ),
        pNum("Apakah yang diajarkan tentang Allah?"),
        pNum("Bagaimana cerita ini menolong kita?"),
        pNum("Apa artinya menjadi manusia?"),
        p("3.3 Naskah Awal Terjemahan", "Heading3"),
        p("Bekerjalah sebagai tim penerjemah."),
        p("Membuat Naskah Awal Terjemahan", "Heading4"),
        p("Buatlah naskah awal untuk setiap bagian."),
        p("Diskusikan dan Revisi", "Heading4"),
        p("Setelah menyusun cerita, diskusikan."),
      ]),
    );
    const { storyMarkdown, transclusions } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    const theo = storyMarkdown.split(/### Pertanyaan-pertanyaan Teologis/)[1] ?? "";
    expect(theo).toMatch(/^1\. Apakah yang diajarkan tentang Allah\?/m);
    expect(theo).toMatch(/^2\. Bagaimana cerita ini menolong kita\?/m);
    expect(theo).toMatch(/^3\. Apa artinya menjadi manusia\?/m);
    const journal =
      storyMarkdown.split(/### Refleksi Jurnal/)[1] ?? "";
    expect(journal).toMatch(/^1\. Bagaimana Anda merespons secara pribadi\?/m);
    const parsed = parseObsTfStoryMarkdown(storyMarkdown);
    expect(parsed.movements.find((m) => m.id === 2)?.theological?.length).toBe(
      3,
    );
    expect(parsed.movements.find((m) => m.id === 3)?.journal?.length).toBe(1);
    // TX: Heading4 kept, numbered list, bold, paragraph breaks (finding C4.1–2)
    const drafting = transclusions["movement_2_drafting.md"] ?? "";
    expect(drafting).toMatch(/^### /m);
    expect(drafting).toMatch(/^#### Membuat Naskah Awal Terjemahan/m);
    expect(drafting).toMatch(/^#### Diskusikan dan Revisi/m);
    expect(drafting).not.toMatch(/Membuat Naskah Awal Terjemahan Buatlah/);
    const checking = transclusions["movement_3_checking.md"] ?? "";
    expect(checking).toMatch(/^### /m);
    expect(checking).toMatch(/^#### Diskusikan dan Revisi/m);
    expect(checking).toMatch(/^1\. /m);
    expect(storyMarkdown).not.toMatch(/\n\n$/);
  });

  it("keeps discourse intro separate and one paragraph per answer", () => {
    // Finding C4.3 + C4.8
    const docx = buildTestDocxFromParagraphXml(
      minimalStoryParagraphs([
        p(
          "Gunakan pertanyaan-pertanyaan diskursus berikut ini untuk memahami makna cerita. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
        ),
        `<w:p><w:pPr><w:b/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Bagaimana Allah bertindak? (02-01)</w:t></w:r></w:p>`,
        p("Jawaban satu tentang penciptaan. (02-01)"),
        p("Jawaban dua tentang terang. (02-01)"),
        p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
        pNum("Apa?"),
        p("3.3 Naskah Awal Terjemahan", "Heading3"),
        p("Draft."),
      ]),
    );
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx,
    });
    expect(storyMarkdown).toMatch(
      /Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik\.\s*$/m,
    );
    expect(storyMarkdown).not.toMatch(
      /^##### bagaimana cerita itu sendiri/m,
    );
    expect(storyMarkdown).toMatch(
      /^##### Bagaimana Allah bertindak\? \(02-01\)$/m,
    );
    const afterQ =
      storyMarkdown.split(/^##### Bagaimana Allah bertindak\? \(02-01\)$/m)[1] ??
      "";
    const beforeNext = afterQ.split(/^### /m)[0] ?? afterQ;
    expect(beforeNext).toMatch(/Jawaban satu tentang penciptaan/);
    expect(beforeNext).toMatch(/Jawaban dua tentang terang/);
    // Separate paragraphs — not a single joined line
    expect(beforeNext).toMatch(
      /Jawaban satu tentang penciptaan\. \(02-01\)\n\nJawaban dua tentang terang/,
    );
  });

  it("does not invent ##### Discourse when questions lack frame refs (story 11)", () => {
    // Finding C4.5
    const docx = buildTestDocxFromParagraphXml(
      minimalStoryParagraphs([
        p(
          "Gunakan pertanyaan diskursus. Perhatikan bagaimana cerita menjawab.",
        ),
        p("Apa arti dari Paskah dalam cerita ini?"),
        p("Paskah menunjuk pada perlindungan Allah."),
        p("3.2 Pertanyaan-pertanyaan Teologis", "Heading3"),
        pNum("Apa?"),
        p("3.3 Naskah Awal Terjemahan", "Heading3"),
        p("Draft."),
      ]),
    );
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 11,
      docxBytes: docx,
    });
    expect(storyMarkdown).not.toMatch(/^##### Discourse/m);
    expect(storyMarkdown).toContain("Apa arti dari Paskah dalam cerita ini?");
    expect(storyMarkdown).toContain("Paskah menunjuk pada perlindungan Allah.");
  });

  it("recognizes Naskah asli Terjemahan as drafting (story 40)", () => {
    // Finding C4.7
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "40-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Kegiatan", style: "Heading2" },
      { text: "1.1 Aktivitas", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "40-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "40-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (40-01)" },
      { text: "Jawaban. (40-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah asli Terjemahan", style: "Heading3" },
      { text: "Draft body unik story40." },
      { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
      { text: "4.1 Refleksi Jurnal", style: "Heading3" },
      { text: "1. Bagaimana?" },
      { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
      { text: "Check." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
    ]);
    const { storyMarkdown, transclusions } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 40,
      docxBytes: docx,
    });
    expect(storyMarkdown).toContain("![[movement_2_drafting]]");
    expect(transclusions["movement_2_drafting.md"]).toContain(
      "Draft body unik story40.",
    );
    const theo =
      storyMarkdown.split(/### Pertanyaan-pertanyaan Teologis/)[1]?.split(
        /!\[\[movement_2_drafting\]\]/,
      )[0] ?? "";
    expect(theo).not.toContain("Naskah asli");
    expect(theo).not.toContain("Draft body unik story40");
  });

  it("matches section titles case-insensitively (Studi komunitas / Pemeriksaan tim)", () => {
    // Finding C4.10
    const docx = buildTestDocx([
      { text: "Cerita Alkitab Terbuka", style: "Title" },
      { text: "Judul Uji", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
      { text: "38-01" },
      { text: "Bingkai." },
      { text: "1 Studi komunitas: Hubungan yang Saleh", style: "Heading2" },
      { text: "1.1 Nyanyikan Pujian", style: "Heading3" },
      { text: "Isi pujian." },
      { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "38-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "38-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (38-01)" },
      { text: "Jawaban. (38-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
      { text: "Draft." },
      { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
      { text: "4.1 Refleksi Jurnal", style: "Heading3" },
      { text: "1. Bagaimana?" },
      { text: "pemeriksaan tim", style: "Heading3" },
      { text: "Check body." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
    ]);
    const { storyMarkdown, transclusions, communityStudyMarkdown } =
      convertDocxToObsTfMd({
        language: "id",
        storyNum: 38,
        docxBytes: docx,
      });
    expect(storyMarkdown).toMatch(
      /!\[\[obs-devotionals-unit-\d+#Studi [Kk]omunitas:/i,
    );
    expect(communityStudyMarkdown).toMatch(/^## Studi [Kk]omunitas:/m);
    expect(storyMarkdown).toContain("![[movement_3_checking]]");
    expect(transclusions["movement_3_checking.md"]).toContain("Check body.");
    expect(storyMarkdown).not.toMatch(/^# Pemeriksaan tim/m);
    expect(communityStudyMarkdown).toMatch(/^### Nyanyikan Pujian/m);
  });

  it("uses Title/Subtitle for front matter, not community-study heading (story 7)", () => {
    // Finding C4.4: broken Title "lkitab…" must not lose to "# Studi Komunitas…"
    const docx = buildTestDocx([
      { text: "lkitab Bergambar Untuk Semua", style: "Title" },
      { text: "7. Allah Memberkati Yakub", style: "Subtitle" },
      { text: "0 Pengantar", style: "Heading2" },
      { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
      { text: "Ide." },
      { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
      { text: "Ayat." },
      { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
      { text: "Meta." },
      { text: "0.4 Cerita Alkitab: Allah Memberkati Yakub", style: "Heading3" },
      { text: "07-01" },
      { text: "Bingkai." },
      { text: "1 Studi Komunitas: Tidak Ada Perpecahan di Antara Anda", style: "Heading2" },
      { text: "1.1 Aktivitas", style: "Heading3" },
      { text: "Isi." },
      { text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita", style: "Heading2" },
      { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
      { text: "07-01", style: "Heading4" },
      { text: "Apa?" },
      { text: "Itu." },
      { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
      { text: "07-01", style: "Heading4" },
      { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
      { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
      { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
      { text: "Bagaimana? (07-01)" },
      { text: "Jawaban. (07-01)" },
      { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
      { text: "1. Apa?" },
      { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
      { text: "Draft." },
      { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
      { text: "4.1 Refleksi Jurnal", style: "Heading3" },
      { text: "1. Bagaimana?" },
      { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
      { text: "Check." },
      { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
      { text: "Ministry." },
      { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
      { text: "Mission." },
      { text: "7 Kesimpulan", style: "Heading2" },
      { text: "Done." },
    ]);
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 7,
      docxBytes: docx,
    });
    // Abel C: normalize brand title; never take Studi Komunitas as title
    expect(storyMarkdown).toMatch(/^title: Cerita Alkitab Terbuka\s*$/m);
    expect(storyMarkdown).toMatch(/subtitle: Allah Memberkati Yakub/);
    expect(storyMarkdown).not.toMatch(/^title: .*Studi Komunitas/m);
  });

  describe("Corrección 5 — English-shape packaging", () => {
    it("emits devotionals TX marker and ## Community Study section (not inline H1)", () => {
      const result = convertDocxToObsTfMd({
        language: "id",
        storyNum: 1,
        docxBytes: sampleStoryDocx(),
      });
      const unit = unitForStory(1);
      expect(unit).toBe(3);
      expect(result.storyMarkdown).toContain(
        `![[obs-devotionals-unit-${unit}#${result.communityStudyAnchor}]]`,
      );
      expect(result.storyMarkdown).not.toMatch(/^# Studi Komunitas:/m);
      expect(result.communityStudyMarkdown).toMatch(
        /^## Studi Komunitas: Kegiatan Bersama/m,
      );
      expect(result.communityStudyMarkdown).toContain("### Aktivitas");
    });

    it("normalizes title to Cerita Alkitab Terbuka even when Word Title differs", () => {
      const docx = buildTestDocx([
        { text: "Alkitab Bergambar Untuk Semua", style: "Title" },
        { text: "Judul Uji", style: "Subtitle" },
        { text: "0 Pengantar", style: "Heading2" },
        { text: "0.1 Pokok Pikiran Utama", style: "Heading3" },
        { text: "Ide." },
        { text: "0.2 Ayat Pengakuan Iman", style: "Heading3" },
        { text: "Ayat." },
        { text: "0.3 Rangkuman Metanarasi", style: "Heading3" },
        { text: "Meta." },
        { text: "0.4 Cerita Alkitab Terbuka: Judul Uji", style: "Heading3" },
        { text: "02-01" },
        { text: "Bingkai." },
        { text: "1 Studi Komunitas: Kegiatan Bersama", style: "Heading2" },
        { text: "1.1 Aktivitas", style: "Heading3" },
        { text: "Isi." },
        {
          text: "2 Penafsiran Alkitabiah: Mengamati Detail Cerita",
          style: "Heading2",
        },
        { text: "2.1 Pertanyaan-Pertanyaan Observasi", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Apa?" },
        { text: "Itu." },
        { text: "2.2 Pertanyaan-Pertanyaan Penerjemahan", style: "Heading3" },
        { text: "02-01", style: "Heading4" },
        { text: "Allah. Istilah Allah. Bagaimana Anda mengartikan Allah?" },
        { text: "3 Dialog Teologis: Membahas Makna", style: "Heading2" },
        { text: "3.1 Pertanyaan-pertanyaan Diskursus", style: "Heading3" },
        { text: "Bagaimana? (02-01)" },
        { text: "Jawaban. (02-01)" },
        { text: "3.2 Pertanyaan-pertanyaan Teologis", style: "Heading3" },
        { text: "1. Apa?" },
        { text: "3.3 Naskah Awal Terjemahan", style: "Heading3" },
        { text: "Draft." },
        { text: "4 Refleksi Pribadi: Mengikuti", style: "Heading2" },
        { text: "4.1 Refleksi Jurnal", style: "Heading3" },
        { text: "1. Bagaimana?" },
        { text: "4.2 Pemeriksaan Tim", style: "Heading3" },
        { text: "Check." },
        { text: "5 Praktik Pelayanan: Melayani", style: "Heading2" },
        { text: "Ministry." },
        { text: "6 Penjangkauan Misi: Berbagi", style: "Heading2" },
        { text: "Mission." },
        { text: "7 Kesimpulan", style: "Heading2" },
        { text: "Done." },
      ]);
      const { storyMarkdown } = convertDocxToObsTfMd({
        language: "id",
        storyNum: 2,
        docxBytes: docx,
      });
      expect(storyMarkdown).toMatch(/^title: Cerita Alkitab Terbuka\s*$/m);
      expect(storyMarkdown).not.toMatch(/Alkitab Bergambar Untuk Semua/);
    });

    it("places page breaks at the same landmarks as English obs_story_1", () => {
      const result = convertDocxToObsTfMd({
        language: "id",
        storyNum: 1,
        docxBytes: sampleStoryDocx(),
      });
      expect(pageBreakLandmarks(result.storyMarkdown)).toEqual([
        ...ENGLISH_STORY1_PAGE_BREAK_LANDMARKS,
      ]);
      const en = readFileSync(
        path.join(root, "tests/fixtures/en_obs_tf/obs_story_1.md"),
        "utf8",
      );
      expect(pageBreakLandmarks(en)).toEqual([
        ...ENGLISH_STORY1_PAGE_BREAK_LANDMARKS,
      ]);
    });

    it("fails before AI fill when story 47 lacks theo list; passes after applyStory47AiFill", () => {
      // Minimal story with drafting text wrongly under Teologis (like real 47)
      const docx = sampleStoryDocx();
      const base = convertDocxToObsTfMd({
        language: "id",
        storyNum: 47,
        docxBytes: docx,
      });
      // Simulate missing theo + missing drafting marker like real source gap
      let broken = base.storyMarkdown
        .replace(
          /### Pertanyaan-pertanyaan Teologis[\s\S]*?(?=## Refleksi Pribadi)/,
          "### Pertanyaan-Pertanyaan Teologis\n\nBekerjalah sebagai tim. Membuat Naskah Awal Terjemahan. Diskusikan dan Revisi.\n\n",
        )
        .replace(/!\[\[movement_2_drafting\]\]\n*/g, "");
      expect(broken).not.toContain("![[movement_2_drafting]]");
      const theoOnly =
        broken.split(/^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis.*$/im)[1]?.split(
          /^##\s+Refleksi Pribadi/im,
        )[0] ?? "";
      expect(theoOnly.match(/^\d+\.\s+/m)).toBeFalsy();

      const ai = `### Pertanyaan-Pertanyaan Teologis ${AI_TRANSLATION_COMMENT}

Jawablah pertanyaan-pertanyaan teologi berikut ini. ${AI_TRANSLATION_COMMENT}

1. Pertanyaan satu? ${AI_TRANSLATION_COMMENT}
2. Pertanyaan dua? ${AI_TRANSLATION_COMMENT}
3. Pertanyaan tiga? ${AI_TRANSLATION_COMMENT}
`;
      const filled = applyStory47AiFill({
        storyMarkdown: broken,
        transclusions: { ...base.transclusions },
        aiTheologicalMd: ai,
      });
      expect(filled.storyMarkdown).toContain("![[movement_2_drafting]]");
      expect(filled.storyMarkdown).toContain("1. Pertanyaan satu?");
      expect(filled.storyMarkdown).toContain(AI_TRANSLATION_COMMENT);
      // AI lines are recognizable and must not be treated as format noise
      const aiLines = filled.storyMarkdown
        .split("\n")
        .filter((l) => l.includes("Diterjemahkan oleh AI"));
      expect(aiLines.length).toBeGreaterThanOrEqual(3);
    });
  });

  const incoming = listIncomingDocx();
  const describeIncoming = incoming.length ? describe : describe.skip;

  describeIncoming("docx vs existing PDF-derived stories (needs incoming-docx)", () => {
    it("stories 1–16 use English-shape packaging (TX devotionals, page breaks, brand title)", () => {
      const comparePath = path.join(
        root,
        "data/obs-tf-md/id/docx-compare-report.json",
      );
      const compare = existsSync(comparePath)
        ? (JSON.parse(readFileSync(comparePath, "utf8")) as {
            stories?: Array<{
              story: number;
              pdfFrameCount?: number;
            }>;
          })
        : { stories: [] };

      const byNum = new Map(
        incoming.map((f) => {
          const m = /OBS (\d+) \(Indonesia\)\.docx$/i.exec(path.basename(f));
          return [Number(m?.[1]), f] as const;
        }),
      );

      for (let n = 1; n <= 16; n++) {
        const docxPath = byNum.get(n);
        if (!docxPath) continue;
        const { storyMarkdown, communityStudyMarkdown } = convertDocxToObsTfMd({
          language: "id",
          storyNum: n,
          docxBytes: new Uint8Array(readFileSync(docxPath)),
        });
        expect(
          storyMarkdown,
          `story ${n} title`,
        ).toMatch(/^title: Cerita Alkitab Terbuka\s*$/m);
        expect(
          storyMarkdown,
          `story ${n} must not inline Community Study`,
        ).not.toMatch(/^#{1,2}\s+Studi\s+Komunitas:/m);
        expect(
          storyMarkdown,
          `story ${n} devotionals TX`,
        ).toMatch(/!\[\[obs-devotionals-unit-\d+#Studi\s+Komunitas:/i);
        expect(communityStudyMarkdown?.length ?? 0).toBeGreaterThan(40);
        expect(pageBreakLandmarks(storyMarkdown)).toEqual([
          ...ENGLISH_STORY1_PAGE_BREAK_LANDMARKS,
        ]);
        const row = compare.stories?.find((s) => s.story === n);
        if (row?.pdfFrameCount != null) {
          const frames = [
            ...storyMarkdown.matchAll(/^#{6,9}\s+(\d{2}-\d{2})\s*$/gm),
          ];
          expect(frames.length, `story ${n} frame count`).toBe(
            row.pdfFrameCount,
          );
        }
      }
    }, 30_000); // converts 16 real docx files; 5 s default is too tight under load
  });
});

describe("T-086 correction 1, item 9: hyphen followed by a space in a heading", () => {
  it("joins «Pertanyaan- Pertanyaan» in headings only (8, 45, 46, 48)", async () => {
    const { fixHeadingHyphenSpace } = await import("../../src/content/docxToObsTfMd.js");
    expect(fixHeadingHyphenSpace("### Pertanyaan- Pertanyaan Observasi\nTeks- teks biasa.")).toBe(
      "### Pertanyaan-Pertanyaan Observasi\nTeks- teks biasa.",
    );
    expect(fixHeadingHyphenSpace("## Studi Komunitas: Saleh - Membuat")).toBe("## Studi Komunitas: Saleh - Membuat");
  });
});
