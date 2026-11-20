import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  convertDocxToObsTfMd,
  extractDocxPlainText,
  unescapeDocxText,
} from "../../src/content/docxToObsTfMd.js";
import { parseObsTfStoryMarkdown } from "../../src/content/obsTfParser.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const incomingDir = path.join(root, "data/incoming-docx");

/** Minimal OOXML paragraph with optional HeadingN / Title style. */
function p(text: string, style?: string): string {
  const pPr = style
    ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`
    : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

/** Build a tiny .docx (ZIP of OOXML) for unit tests — never commit real Drive files. */
export function buildTestDocx(
  paragraphs: Array<{ text: string; style?: string }>,
): Uint8Array {
  const body = paragraphs.map((x) => p(x.text, x.style)).join("");
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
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
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(contentTypes),
    "_rels/.rels": new TextEncoder().encode(rels),
    "word/document.xml": new TextEncoder().encode(documentXml),
  });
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
    expect(four.storyMarkdown).toContain("Aktivitas 4");
    expect(four.storyMarkdown).not.toContain("Aktivitas 5");
    expect(seven.storyMarkdown).toContain("Aktivitas 7");
    expect(seven.storyMarkdown.match(/### Aktivitas \d+/g)?.length).toBe(7);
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

  const incoming = listIncomingDocx();
  const describeIncoming = incoming.length ? describe : describe.skip;

  describeIncoming("docx vs existing PDF-derived stories (needs incoming-docx)", () => {
    it("headings for stories 1–16 match PDF output except compare-report exceptions", () => {
      const bundlePath = path.join(root, "data/obs-tf-md/id/bundle.json");
      const comparePath = path.join(
        root,
        "data/obs-tf-md/id/docx-compare-report.json",
      );
      if (!existsSync(bundlePath)) return;
      const bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as {
        stories: Record<string, string>;
      };
      const compare = existsSync(comparePath)
        ? (JSON.parse(readFileSync(comparePath, "utf8")) as {
            stories?: Array<{
              story: number;
              pdfHeadings?: string[];
              headingDiffs?: string[];
              allowedHeadingDiffs?: string[];
            }>;
          })
        : { stories: [] };

      const byNum = new Map(
        incoming.map((f) => {
          const m = /OBS (\d+) \(Indonesia\)\.docx$/i.exec(path.basename(f));
          return [Number(m?.[1]), f] as const;
        }),
      );

      const headingList = (md: string) =>
        [...md.matchAll(/^#{1,9}\s+.+$/gm)].map((m) => m[0]);

      for (let n = 1; n <= 16; n++) {
        const docxPath = byNum.get(n);
        if (!docxPath) continue;
        const row = compare.stories?.find((s) => s.story === n);
        const pdfHeads =
          row?.pdfHeadings ??
          (bundle.stories[String(n)]
            ? headingList(bundle.stories[String(n)]!)
            : null);
        if (!pdfHeads) continue;
        const { storyMarkdown } = convertDocxToObsTfMd({
          language: "id",
          storyNum: n,
          docxBytes: new Uint8Array(readFileSync(docxPath)),
        });
        const docxHeads = headingList(storyMarkdown);
        const allowed = new Set([
          ...(row?.headingDiffs ?? []),
          ...(row?.allowedHeadingDiffs ?? []),
        ]);
        const unexplained: string[] = [];
        const max = Math.max(pdfHeads.length, docxHeads.length);
        for (let i = 0; i < max; i++) {
          if (pdfHeads[i] !== docxHeads[i]) {
            const marker = `${pdfHeads[i] ?? "(missing)"}↔${docxHeads[i] ?? "(missing)"}`;
            if (!allowed.has(marker)) unexplained.push(marker);
          }
        }
        expect(
          unexplained,
          `story ${n} unexplained heading diffs`,
        ).toEqual([]);
      }
    });
  });
});
