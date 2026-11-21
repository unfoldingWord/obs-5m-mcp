/**
 * T-081 review 4 (Corrección 6): format fixes for the Indonesian docx
 * converter. Every fixture is a tiny docx built here with fflate — never a
 * real Word file from Drive.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import {
  canonicalSectionIdFromTitle,
  convertDocxToObsTfMd,
  extractDocxPlainText,
  normalizeSharedTransclusion,
  pickSharedVariant,
  splitCreedalReference,
} from "../../src/content/docxToObsTfMd.js";
import {
  buildCommunityStudySection,
  buildDevotionalUnitFile,
  dedupeCommunityAnchor,
  pageBreakLandmarks,
} from "../../src/content/devotionalUnits.js";
import { yamlScalar } from "../../src/content/pdfToObsTfMd.js";
import {
  frontMatterOf,
  loadEnglishSkeleton,
  quotesWithoutWordSource,
  storyFormatDeviations,
  unitFileDeviations,
} from "../../src/content/docxFormatCheck.js";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function esc(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type Run = string | { t: string; b?: boolean; i?: boolean; br?: boolean };

function runXml(r: Run): string {
  if (typeof r === "string") {
    return `<w:r><w:t xml:space="preserve">${esc(r)}</w:t></w:r>`;
  }
  const props = `${r.b ? "<w:b/>" : ""}${r.i ? "<w:i/>" : ""}`;
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : "";
  const br = r.br ? "<w:br/>" : "";
  return `<w:r>${rPr}${br}<w:t xml:space="preserve">${esc(r.t)}</w:t></w:r>`;
}

/** Paragraph with optional style, numbering and rich runs. */
function p(
  runs: Run | Run[],
  opts: { style?: string; num?: string; image?: boolean; quote?: boolean } = {},
): string {
  const list = Array.isArray(runs) ? runs : [runs];
  const pPr =
    opts.style || opts.num || opts.quote
      ? `<w:pPr>${opts.style ? `<w:pStyle w:val="${opts.style}"/>` : ""}${
          opts.num
            ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${opts.num}"/></w:numPr>`
            : ""
        }${
          // Word block indent (both sides) = English `>` quote
          opts.quote ? `<w:ind w:left="480" w:right="480" w:firstLine="0"/>` : ""
        }</w:pPr>`
      : "";
  const img = opts.image
    ? `<w:r><w:drawing><wp:inline xmlns:wp="x"><a:blip xmlns:a="y" r:embed="rImg"/></wp:inline></w:drawing></w:r>`
    : "";
  return `<w:p>${pPr}${img}${list.map(runXml).join("")}</w:p>`;
}

const h = (text: string, level: number) => p(text, { style: `Heading${level}` });

function docx(paragraphs: string[]): Uint8Array {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}"><w:body>${paragraphs.join("")}</w:body></w:document>`;
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(
      `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    ),
    "word/document.xml": new TextEncoder().encode(documentXml),
  });
}

interface StoryParts {
  header?: string[];
  keyIdea?: string[];
  frames?: string[];
  source?: string[];
  community?: string[];
  translation?: string[];
  discourse?: string[];
  theological?: string[];
  tail?: string[];
  storyTitle?: string;
}

const DEFAULT_TAIL = [
  h("3.3 Naskah Awal Terjemahan", 3),
  p("Bekerjalah sebagai tim penerjemah."),
  h("4 Refleksi Pribadi: Mengikuti Pengajaran dari Cerita", 2),
  p("Luangkan waktu sejenak."),
  h("4.1 Refleksi Jurnal", 3),
  p("Bagaimana Anda merespons?", { num: "7" }),
  h("4.2 Pemeriksaan Tim", 3),
  p("Aktivitas pemeriksaan."),
  h("5 Praktik Pelayanan: Melayani Gereja dengan Cerita", 2),
  p("Pelayanan."),
  h("6 Penjangkauan Misi: Membagikan Kebenaran Cerita", 2),
  p("Misi."),
  h("7 Kesimpulan", 2),
  p("Selesai."),
];

/** Full Indonesian story skeleton (story 2) with replaceable parts. */
function story(parts: StoryParts = {}): string[] {
  return [
    ...(parts.header ?? [
      p("Cerita Alkitab Terbuka", { style: "Title" }),
      p("Dosa Memasuki Dunia", { style: "Subtitle" }),
    ]),
    h("0 Pengantar", 2),
    h("0.1 Pokok Pikiran Utama", 3),
    ...(parts.keyIdea ?? [p("Cerita ini mengajarkan tentang dosa.")]),
    h("0.2 Ayat Pengakuan Iman", 3),
    p("Ayat iman. Roma 5:12"),
    h("0.3 Rangkuman Metanarasi", 3),
    p("Allah menciptakan segala sesuatu."),
    h(`0.4 Cerita Alkitab Terbuka: ${parts.storyTitle ?? "Dosa Memasuki Dunia"}`, 3),
    ...(parts.frames ?? [
      p("02-01"),
      p("Adam dan istrinya sangat bahagia."),
      p("02-02"),
      p("Ular itu licik."),
    ]),
    ...(parts.source ?? [
      p({ t: "Sebuah Cerita Alkitab dari: Kejadian 3", i: true }),
    ]),
    h("1 Studi Komunitas: Praktik Pengakuan Dosa", 2),
    ...(parts.community ?? [
      p([{ t: "Pokok Pikiran Utama:", b: true }, " mengakui dosa"], {
        num: "9",
      }),
      h("1.1 Mengucapkan Ayat Pengakuan Iman (3-5 menit)", 3),
      p("Ayat di bawah ini merangkum pengajaran."),
    ]),
    h("2 Penafsiran Alkitab: Mengamati Detail Cerita", 2),
    h("2.1 Pertanyaan-Pertanyaan Observasi", 3),
    h("02-01", 4),
    p("Bagaimana keadaan Adam?"),
    p("Adam bahagia."),
    h("02-02", 4),
    p("Bagaimana ular itu?"),
    p("Ular itu licik."),
    h("2.2 Pertanyaan-Pertanyaan Penerjemahan", 3),
    ...(parts.translation ?? [
      h("02-01", 4),
      p([{ t: "bahagia.", b: true }, " Adam bahagia. Bagaimana Anda mengungkapkan bahagia?"]),
      h("02-02", 4),
      p([{ t: "licik", b: true }, " Ular itu licik. Bagaimana Anda mengungkapkan licik?"]),
    ]),
    h("3 Dialog Teologis: Membahas Makna dari Cerita", 2),
    h("3.1 Pertanyaan-pertanyaan Diskursus", 3),
    ...(parts.discourse ?? [
      p(
        "Gunakan pertanyaan-pertanyaan diskursus berikut ini. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
      ),
      p("Mengapa kehidupan di taman bahagia? (02-01)", { style: "Heading5" }),
      p("Allah memberi segala yang baik. (02-01)"),
    ]),
    h("3.2 Pertanyaan-pertanyaan Teologis", 3),
    ...(parts.theological ?? [
      p("Jawablah pertanyaan-pertanyaan teologi berikut ini."),
      p("Apa itu dosa?", { num: "5" }),
      p("Bagaimana dosa merusak?", { num: "5" }),
      p("Apa yang Allah lakukan?", { num: "5" }),
    ]),
    ...(parts.tail ?? DEFAULT_TAIL),
  ];
}

function convert(paragraphs: string[], storyNum = 2) {
  return convertDocxToObsTfMd({
    language: "id",
    storyNum,
    docxBytes: docx(paragraphs),
  });
}

function section(md: string, startRe: RegExp, endRe: RegExp): string {
  const start = md.search(startRe);
  if (start < 0) return "";
  const rest = md.slice(start);
  const firstNl = rest.indexOf("\n");
  const after = rest.slice(firstNl + 1);
  const end = after.search(endRe);
  return end < 0 ? rest : rest.slice(0, firstNl + 1 + end);
}

describe("rev-4 #1 front matter is always valid YAML", () => {
  it("quotes scalars YAML would misread", () => {
    for (const v of [
      "Pokok Pikiran Utama: Menyatakan kebesaran",
      "**Pokok** tebal",
      "*alias",
      "Judul # bukan komentar",
      "Penciptaan",
      "Perjanjian Allah dengan Daud",
      "Hamba—Menghasilkan Buah",
    ]) {
      const doc = parseYaml(`subtitle: ${yamlScalar(v)}\n`) as {
        subtitle: unknown;
      };
      expect(doc.subtitle).toBe(v);
    }
    // English shape: plain when safe
    expect(yamlScalar("Penciptaan")).toBe("Penciptaan");
  });

  it("emits parseable front matter even when the title has a colon or **", () => {
    const { storyMarkdown } = convert(
      story({
        header: [
          p("Cerita Alkitab Terbuka", { style: "Title" }),
          p("Dosa: Memasuki Dunia", { style: "Subtitle" }),
        ],
        storyTitle: "Dosa: Memasuki Dunia",
      }),
    );
    const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
    expect(fm.title).toBe("Cerita Alkitab Terbuka");
    expect(fm.subtitle).toBe("Dosa: Memasuki Dunia");
    expect(fm.layout).toBe("obs_story");
    expect(fm.story_num).toBe(2);
  });
});

describe("rev-4 #2 subtitle is the story title (as English `subtitle: The Creation`)", () => {
  it("takes the Subtitle paragraph, not the community Key Idea list", () => {
    const { storyMarkdown } = convert(story());
    const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
    expect(fm.subtitle).toBe("Dosa Memasuki Dunia");
  });

  it("takes a bold numbered title line when there is no Subtitle style (story 7)", () => {
    const { storyMarkdown } = convert(
      story({
        header: [
          p("lkitab Bergambar Untuk Semua", { style: "Title" }),
          p({ t: "2. Dosa Memasuki Dunia", b: true }),
        ],
      }),
    );
    const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
    expect(fm.subtitle).toBe("Dosa Memasuki Dunia");
  });

  it("falls back to the 0.4 heading title when the docx has no title line", () => {
    const { storyMarkdown } = convert(
      story({ header: [p("Cerita Alkitab Terbuka", { style: "Title" })] }),
    );
    const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
    expect(fm.subtitle).toBe("Dosa Memasuki Dunia");
  });
});

describe("rev-4 #3 story 33 old template (sections 0–6)", () => {
  const checkingBlock = [
    h("3.3 Pemeriksaan Tim", 3),
    p("Aktivitas berikut ini akan membantu Anda memeriksa naskah awal Anda."),
    h("Pertanyaan-Pertanyaan Pengecekan Tim", 4),
    p([{ t: "Akurat: ", b: true }, "Apakah ada sesuatu yang ditambahkan?"], {
      num: "8",
    }),
    p([{ t: "Jelas: ", b: true }, "Apakah ada yang tidak jelas?"], { num: "8" }),
    h("Diskusikan dan Revisi", 4),
    p("Setelah mendapatkan umpan balik, diskusikan."),
    h("4 Praktik Pelayanan: Melayani Gereja dengan Cerita", 2),
    p("Sekarang Anda telah memiliki naskah awal."),
    h("4.1 Pelayanan Gereja", 3),
    p("Renungkanlah bagaimana cerita ini dapat membangun."),
    h("5 Penjangkauan Misi: Membagikan Kebenaran Cerita", 2),
    p("Setelah membagikan cerita ini."),
    h("6 Kesimpulan", 2),
    p("Sebagai komunitas penerjemah, ambil waktu."),
  ];
  const paragraphs = story({
    discourse: [
      p(
        "Gunakan pertanyaan-pertanyaan diskursus berikut ini. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
      ),
      p(
        "Apakah yang diajarkan oleh benih di tanah yang baik? (02-01, 02-02)",
        { style: "Heading5" },
      ),
      p(
        "Tanah yang Baik: Tanah ini menghasilkan banyak panen. (02-01)Buah: Beberapa orang menerima firman. (02-02)",
      ),
    ],
    tail: checkingBlock,
  });

  it("keeps exactly the 3 theological items and no checking text in the story", () => {
    const { storyMarkdown, transclusions } = convert(paragraphs);
    const theo = section(
      storyMarkdown,
      /^### Pertanyaan-pertanyaan Teologis/m,
      /^(?:#{1,3} |!\[\[|<!--)/m,
    );
    expect([...theo.matchAll(/^\d+\. /gm)].length).toBe(3);
    expect(storyMarkdown).not.toMatch(/Akurat|Pemeriksaan Tim|umpan balik/);
    expect(storyMarkdown).toContain("![[movement_3_checking]]");
    expect(storyMarkdown).toContain("![[movement_4]]");
    expect(storyMarkdown).toContain("![[movement_5]]");
    expect(storyMarkdown).toContain("![[conclusion]]");
    expect(transclusions["movement_3_checking.md"]).toMatch(/Akurat/);
  });

  it("does not invent Refleksi Pribadi (English 33 has none) nor its page break", () => {
    const { storyMarkdown } = convert(paragraphs);
    expect(storyMarkdown).not.toMatch(/Refleksi Pribadi/);
    expect(pageBreakLandmarks(storyMarkdown)).toEqual([
      "storyFrames",
      "devotionalTx",
      "biblicalInterpretation",
      "theologicalDialogue",
      "theologicalQuestions",
      "movement4",
      "movement5",
      "conclusion",
    ]);
  });

  it("splits a discourse answer glued after a frame reference `(33-05)Buah`", () => {
    const { storyMarkdown } = convert(paragraphs);
    expect(storyMarkdown).not.toMatch(/\(02-01\)Buah/);
    expect(storyMarkdown).toMatch(/\(02-01\)\n\nBuah: Beberapa orang/);
  });
});

describe("rev-4 #4/#8 discourse question levels", () => {
  it("story 14: refs with one-digit frames and Heading5 questions all become #####", () => {
    const { storyMarkdown } = convert(
      story({
        discourse: [
          p(
            "Gunakan pertanyaan-pertanyaan diskursus berikut ini. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
          ),
          p("Bagaimana Allah mempersiapkan Israel? (2-1, 2-2)", {
            style: "Heading5",
          }),
          p("Allah membuat perjanjian. (2-1)"),
          p("Apa yang Allah perintahkan? (2-2, 2-3)", { style: "Heading5" }),
          p("Allah memerintahkan mengusir. (2-2)"),
          p("Mengapa Israel gagal? (02-02)", { style: "Heading5" }),
          p("Ketakutan. (02-02)"),
        ],
      }),
    );
    const disc = section(
      storyMarkdown,
      /^### Pertanyaan-pertanyaan Diskursus/m,
      /^(?:## |<!--)/m,
    );
    expect([...disc.matchAll(/^##### /gm)].length).toBe(3);
    expect(disc).toMatch(/topik\.\n\n##### Bagaimana Allah mempersiapkan/);
    expect(disc).not.toMatch(/topik\. #/);
  });

  it("Heading5 without ? or ref, bold questions and plain ?-questions are #####", () => {
    const { storyMarkdown } = convert(
      story({
        discourse: [
          p(
            "Gunakan pertanyaan-pertanyaan diskursus berikut ini. Perhatikan bagaimana cerita itu sendiri menjawab setiap pertanyaan atau topik.",
          ),
          p("Mengapa perempuan itu memakan buah itu (02-01, 02-02)", {
            style: "Heading5",
          }),
          p("Ular menipu dia. (02-01)"),
          p("Bagaimana tanggapan Adam terhadap Allah?", { style: "Heading5" }),
          p("Adam bersembunyi. (02-02)"),
          p({ t: "Bagaimana Allah menyediakan pakaian? (02-02)", b: true }),
          p("Allah membuat pakaian. (02-02)"),
          p({ t: "Bagaimana tanggapan orang-orang?", b: true }),
          p("Mereka takut. (02-02)"),
          p("Apa yang terjadi pada ular itu?"),
          p("Kutukan: Allah mengutuk ular. (02-02)"),
          // Story 8: Heading5 on a declarative answer stays an answer
          p("Ular itu dikutuk Allah. (02-02)", { style: "Heading5" }),
        ],
      }),
    );
    const disc = section(
      storyMarkdown,
      /^### Pertanyaan-pertanyaan Diskursus/m,
      /^(?:## |<!--)/m,
    );
    const qs = [...disc.matchAll(/^##### (.+)$/gm)].map((m) => m[1]);
    expect(qs).toEqual([
      "Mengapa perempuan itu memakan buah itu (02-01, 02-02)",
      "Bagaimana tanggapan Adam terhadap Allah?",
      "Bagaimana Allah menyediakan pakaian? (02-02)",
      "Bagaimana tanggapan orang-orang?",
      "Apa yang terjadi pada ular itu?",
    ]);
    expect(disc).not.toMatch(/^#### /m);
    expect(disc).not.toMatch(/^\*\*Bagaimana/m);
    expect(disc).toMatch(/^Ular itu dikutuk Allah\. \(02-02\)$/m);
  });
});

describe("rev-4 #5 shared ministry/missional transclusions keep English structure", () => {
  const tail = [
    h("3.3 Naskah Awal Terjemahan", 3),
    p("Bekerjalah sebagai tim penerjemah."),
    h("4 Refleksi Pribadi: Mengikuti Pengajaran dari Cerita", 2),
    p("Luangkan waktu sejenak."),
    h("4.1 Refleksi Jurnal", 3),
    p("Bagaimana Anda merespons?", { num: "7" }),
    h("4.2 Pemeriksaan Tim", 3),
    p("Aktivitas pemeriksaan."),
    h("5 Praktik Pelayanan: Melayani Gereja dengan Cerita", 2),
    p("Sekarang Anda telah memiliki naskah awal dari cerita ini."),
    h("5.1 Pelayanan Gereja", 3),
    p("Renungkanlah bagaimana cerita ini dapat membangun."),
    p("Persiapan Pelayanan: Ambil waktu untuk memikirkan."),
    p("Penerapan Pelayanan: Bagikan cerita ini."),
    p("Refleksi Pelayanan: Pikirkan tentang apa yang Anda pelajari."),
    h("5.2 Pemeriksaan Komunitas Gereja", 3),
    p("Setelah mengajarkan cerita ini di gereja, periksa kualitas terjemahan."),
    p({ t: "Membuat Pertanyaan Pemeriksaan", i: true }),
    p("Anda dapat menggunakan Pertanyaan Penerjemahan untuk memeriksa."),
    p("Contoh Pertanyaan Penerjemahan 1"),
    p("Untuk memberitakan kabar baik tentang Yesus. Paulus dan Silas."),
    p("Contoh Pertanyaan Pemeriksaan 1"),
    p("Memberitakan kabar baik tentang Yesus. Bagaimana Anda menerjemahkan?"),
    p("Mencatat Umpan Balik"),
    p("Diskusikanlah Pertanyaan Pemeriksaan dengan komunitas gereja Anda."),
    p("Diskusikan dan Revisi"),
    p("Setelah mengumpulkan umpan balik, diskusikan bersama."),
    p("Mencatat Keputusan Terjemahan"),
    p("*Perbarui keputusan penerjemahan Anda."),
    h("6 Penjangkauan Misi: Membagikan Kebenaran Cerita", 2),
    p("Setelah membagikan cerita ini kepada orang lain."),
    h("6.1 Keterlibatan Misi", 3),
    p("Pikirkan bagaimana Anda akan menyampaikan cerita ini."),
    p("Persiapan Kesaksian: Ambil waktu."),
    h("6.2 Pemeriksaan Sosial-Linguistik", 3),
    p("Setelah membagikan cerita ini dengan komunitas bahasa."),
    p("Pendekatan Pemeriksaan"),
    p("Gunakan salah satu metode berikut ini."),
    p([{ t: "Diskusi Kelompok", b: true }, ": Kembangkan pertanyaan-pertanyaan kunci."]),
    p("Mencatat Umpan Balik"),
    p("Setelah membagikan naskah awal Anda."),
    h("7 Kesimpulan", 2),
    p("Selesai."),
  ];

  it("movement_4 keeps #### subheads, bold labels and blank lines", () => {
    const { transclusions } = convert(story({ tail }));
    const m4 = transclusions["movement_4.md"] ?? "";
    for (const sub of [
      "Membuat Pertanyaan Pemeriksaan",
      "Contoh Pertanyaan Penerjemahan 1",
      "Contoh Pertanyaan Pemeriksaan 1",
      "Mencatat Umpan Balik",
      "Diskusikan dan Revisi",
      "Mencatat Keputusan Terjemahan",
    ]) {
      expect(m4).toMatch(new RegExp(`^#### ${sub}$`, "m"));
    }
    expect(m4).toMatch(/^\*\*Persiapan Pelayanan\*\*: Ambil waktu/m);
    expect(m4).toMatch(/^\*\*Refleksi Pelayanan\*\*: Pikirkan/m);
    // Blank line between paragraphs (English shape); heading then its text
    expect(m4).toMatch(/membangun\.\n\n\*\*Persiapan Pelayanan\*\*/);
    expect(m4).toMatch(/\n\n#### Mencatat Umpan Balik\nDiskusikanlah/);
    // Lone unclosed `*` stays stripped (review 3 fix kept)
    // Lone unclosed `*` never leaks; the instruction is italic like English
    expect(m4).toMatch(/^\*Perbarui keputusan penerjemahan Anda\.\*$/m);
    expect(m4).not.toMatch(/^\*Membuat/m);
  });

  it("movement_5 keeps #### subheads and bold labels", () => {
    const { transclusions } = convert(story({ tail }));
    const m5 = transclusions["movement_5.md"] ?? "";
    expect(m5).toMatch(/^#### Pendekatan Pemeriksaan$/m);
    expect(m5).toMatch(/^#### Mencatat Umpan Balik$/m);
    expect(m5).toMatch(/^\*\*Persiapan Kesaksian\*\*: Ambil waktu/m);
    expect(m5).toMatch(/^\*\*Diskusi Kelompok\*\*: Kembangkan/m);
    expect(m5).toMatch(/cerita ini\.\n\n\*\*Persiapan Kesaksian\*\*/);
  });
});

describe("rev-4 #6 Bible reference line", () => {
  it("is `*…*` (one star each side) on its own paragraph", () => {
    const { storyMarkdown } = convert(story());
    expect(storyMarkdown).toMatch(
      /\n\n\*Sebuah Cerita Alkitab dari: Kejadian 3\*\n\n/,
    );
    expect(storyMarkdown).not.toMatch(/\*\*Sebuah|Kejadian 3\*\*/);
  });

  it("is split off the last frame paragraph (stories 11–15) keeping the source wording", () => {
    const { storyMarkdown } = convert(
      story({
        source: [p("Kisah Alkitab dari: Keluaran 11:1-12:32.")],
      }),
    );
    expect(storyMarkdown).toMatch(
      /Ular itu licik\.\n\n\*Kisah Alkitab dari: Keluaran 11:1-12:32\*\n/,
    );
    expect(storyMarkdown).not.toMatch(/licik\. \*Kisah/);
  });
});

describe("rev-4 #7 Translation Questions keep the source bold term", () => {
  it("[B]term.[/B] guidance → **term.** guidance, never ****", () => {
    const { storyMarkdown } = convert(
      story({
        translation: [
          h("02-01", 4),
          p([
            { t: "Gelap dan kosong.", b: true },
            " Pada waktu itu bumi kosong. Bagaimana Anda mengungkapkan ",
            { t: "gelap", b: true },
            "?",
          ]),
          p([{ t: "Allah", b: true }, " Istilah Allah. Bagaimana?"]),
          p([{ t: "Pada mulanya", b: true }, ". Allah selalu ada. Bagaimana?"]),
          p([
            { t: "Tanah berbatu adalah orang yang mendengar firman ", b: true },
            { t: "Allah", b: true },
            { t: " dengan sukacita.", b: true },
            " Yesus membandingkan. Bagaimana?",
          ]),
          p([{ t: "terhimpit ", b: true }, "mengelilingi tanaman. Bagaimana Anda mengungkapkan", { t: " terhimpit", b: true }, "?"]),
          h("02-02", 4),
          p([{ t: "licik.", b: true }, " Ular itu licik. Bagaimana?"]),
        ],
      }),
    );
    const tq = section(
      storyMarkdown,
      /^### Pertanyaan-Pertanyaan Penerjemahan/m,
      /^(?:## |<!--)/m,
    );
    expect(tq).not.toContain("****");
    expect(tq).toMatch(
      /^\*\*Gelap dan kosong\.\*\* Pada waktu itu bumi kosong\. Bagaimana Anda mengungkapkan \*\*gelap\*\*\?$/m,
    );
    expect(tq).toMatch(/^\*\*Allah\*\* Istilah Allah\. Bagaimana\?$/m);
    expect(tq).toMatch(/^\*\*Pada mulanya\.\*\* Allah selalu ada\. Bagaimana\?$/m);
    expect(tq).toMatch(
      /^\*\*Tanah berbatu adalah orang yang mendengar firman Allah dengan sukacita\.\*\* Yesus/m,
    );
    expect(tq).toMatch(/^\*\*terhimpit\*\* mengelilingi tanaman\. Bagaimana Anda mengungkapkan \*\*terhimpit\*\*\?$/m);
    expect(tq).toMatch(/^\*\*licik\.\*\* Ular itu licik\. Bagaimana\?$/m);
  });
});

describe("rev-4 #9 frame with two pictures (story 21-13)", () => {
  it("keeps both paragraphs and an image line for each picture", () => {
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx(
        story({
          frames: [
            p("02-01"),
            p("", { image: true }),
            p("Paragraf pertama bingkai satu."),
            p("", { image: true }),
            p("Paragraf kedua bingkai satu."),
            p("02-02"),
            p("", { image: true }),
            p("Ular itu licik."),
          ],
        }),
      ),
      dcsReferenceMd: [
        // English 21-13 shape: two pictures inside one frame
        "######### 02-01",
        "![[image10.jpeg]]",
        "",
        "First paragraph.",
        "",
        "![[image11.jpeg]]",
        "",
        "Second paragraph.",
        "",
        "######### 02-02",
        "![[image12.jpeg]]",
        "",
        "Serpent.",
      ].join("\n"),
    });
    const frame = section(storyMarkdown, /^######### 02-01/m, /^######### /m);
    expect(frame).toMatch(/!\[\[image10\.jpeg\]\]\n\nParagraf pertama bingkai satu\.\n\n!\[\[image11\.jpeg\]\]\n\nParagraf kedua bingkai satu\./);
    const frame2 = section(storyMarkdown, /^######### 02-02/m, /^\*/m);
    expect(frame2).toMatch(/!\[\[image12\.jpeg\]\]\n\nUlar itu licik\./);
  });
});

describe("rev-4 #10 Translation terms styled Heading4 (story 42)", () => {
  it("stay bold text, not #### headings", () => {
    const { storyMarkdown } = convert(
      story({
        translation: [
          h("02-01", 4),
          p([{ t: "bahagia.", b: true }, " Adam bahagia. Bagaimana?"], {
            style: "Heading4",
          }),
          h("02-02", 4),
          p([{ t: "licik.", b: true }, " Ular itu licik. Bagaimana?"]),
        ],
      }),
    );
    const tq = section(
      storyMarkdown,
      /^### Pertanyaan-Pertanyaan Penerjemahan/m,
      /^(?:## |<!--)/m,
    );
    expect(tq).toMatch(/^\*\*bahagia\.\*\* Adam bahagia\. Bagaimana\?$/m);
    expect(tq).not.toMatch(/^#### (?!\d{2}-\d{2})/m);
  });
});

describe("rev-4 #11 minor format", () => {
  it("frame id glued to a Heading4 question (23-08Apa…) gives no empty heading", () => {
    const plain = extractDocxPlainText(
      docx([
        h("2.1 Pertanyaan-Pertanyaan Observasi", 3),
        p(["02-01", { t: "Apa yang dilakukan para gembala?", br: true }], {
          style: "Heading4",
        }),
        p("Mereka pergi."),
      ]),
    );
    expect(plain).toMatch(/^02-01\nApa yang dilakukan para gembala\?$/m);
    expect(plain).not.toMatch(/^#### Apa/m);
  });

  it("community study sections have blank lines between list, ### and >", () => {
    const { markdown } = buildCommunityStudySection(
      "Praktik Penyembahan",
      [
        "1. **Pokok Pikiran Utama:** menyatakan kebesaran Allah",
        "2. **Ayat-ayat Kunci**: Wahyu 4:11",
        "3. **Sesi Utama**: OBS 1 (Penciptaan)",
        "### Mengucapkan Ayat Pengakuan Iman (3-5 menit)",
        "Ayat di bawah ini merangkum ajaran.",
        "“Tidakkah kautahu? Tuhan ialah Allah kekal. Yesaya 40:28",
        "### Menggali Gagasan (10-15 menit)",
        "Bacalah ayat di bawah ini.",
        "1. Apa yang diajarkan ayat ini?",
        "2. Hal-hal apa saja?",
        "### Berdoa (3-5 menit)",
        "Bentuklah kelompok.",
      ].join("\n"),
    );
    expect(markdown).toContain(
      "- **Pokok Pikiran Utama**: menyatakan kebesaran Allah\n- **Ayat-ayat Kunci**: Wahyu 4:11\n- **Sesi Utama**: OBS 1 (Penciptaan)\n\n### Mengucapkan",
    );
    expect(markdown).toMatch(/ajaran\.\n\n> “Tidakkah/);
    expect(markdown).toMatch(/40:28\n\n### Menggali/);
    expect(markdown).toMatch(/bawah ini\.\n\n1\. Apa yang diajarkan ayat ini\?\n2\. Hal-hal apa saja\?\n\n### Berdoa/);
    const unitFile = buildDevotionalUnitFile({
      unit: 3,
      headerTitleLine: "# Unit 3: Hidup Bersama",
      headerIntroLine: "Pengantar unit.",
      sections: [markdown, "## Studi Komunitas: Kedua\n\nIsi.\n"],
    });
    expect(unitFile).toMatch(/Bentuklah kelompok\.\n\n## Studi Komunitas: Kedua/);
  });
});

describe("rev-4 converter format check (storyFormatDeviations)", () => {
  const good = convert(story()).storyMarkdown;

  it("passes a well-formed story", () => {
    const devs = storyFormatDeviations(good, { englishTheologicalCount: 3 });
    expect(devs).not.toContain("invalidFrontMatterYaml");
    expect(devs).not.toContain("subtitleNotStoryTitle");
    expect(devs).not.toContain("quadrupleAsterisk");
    expect(devs).not.toContain("malformedBibleReference");
    expect(devs).not.toContain("theologicalCountMismatch");
  });

  it("flags invalid YAML front matter", () => {
    const bad = good.replace(
      /^subtitle: .*$/m,
      "subtitle: Pokok Pikiran Utama: Menyatakan",
    );
    expect(storyFormatDeviations(bad, {})).toContain("invalidFrontMatterYaml");
  });

  it("flags a subtitle that is not the story title", () => {
    const bad = good.replace(/^subtitle: .*$/m, "subtitle: Sesuatu yang lain");
    expect(storyFormatDeviations(bad, {})).toContain("subtitleNotStoryTitle");
  });

  it("flags **** and a malformed reference line", () => {
    const bad = good
      .replace("**bahagia.**", "****bahagia.****")
      .replace(
        "*Sebuah Cerita Alkitab dari: Kejadian 3*",
        "*Sebuah Cerita Alkitab dari: Kejadian 3**",
      );
    const devs = storyFormatDeviations(bad, {});
    expect(devs).toContain("quadrupleAsterisk");
    expect(devs).toContain("malformedBibleReference");
  });

  it("flags a theological list whose count differs from English", () => {
    expect(
      storyFormatDeviations(good, { englishTheologicalCount: 4 }),
    ).toContain("theologicalCountMismatch");
  });
});

// ---- Real converted output (needs data/incoming-docx; skipped otherwise) ----

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const incomingDocx = path.join(repoRoot, "data/incoming-docx");
const realDocx = existsSync(incomingDocx)
  ? readdirSync(incomingDocx).filter((f) => /^OBS \d+ \(Indonesia\)\.docx$/i.test(f))
  : [];
const describeReal = realDocx.length ? describe : describe.skip;

describeReal("rev-4 all incoming stories (front matter + format check)", () => {
  it("every story has YAML front matter whose subtitle is the story title", () => {
    const english = loadEnglishSkeleton();
    const allowed = JSON.parse(
      readFileSync(
        path.join(repoRoot, "data/obs-tf-md/id/docx-allowed-format-gaps.json"),
        "utf8",
      ),
    ) as { stories: Record<string, { checks: string[] }> };
    for (const file of realDocx) {
      const n = Number(/OBS (\d+)/.exec(file)![1]);
      const { storyMarkdown } = convertDocxToObsTfMd({
        language: "id",
        storyNum: n,
        docxBytes: new Uint8Array(readFileSync(path.join(incomingDocx, file))),
        creedalReferenceOwnLine: english[String(n)]?.creedalRefOwnLine === true,
      });
      const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
      expect(fm.title, `story ${n}`).toBe("Cerita Alkitab Terbuka");
      expect(typeof fm.subtitle, `story ${n}`).toBe("string");
      expect(fm.subtitle as string, `story ${n}`).not.toMatch(
        /Pokok Pikiran|\*|^\d/,
      );
      expect(fm.story_num).toBe(n);
      const ok = new Set(allowed.stories[String(n)]?.checks ?? []);
      const devs = storyFormatDeviations(storyMarkdown, {
        // images come from the English DCS story, not passed here
        english: { ...english[String(n)]!, images: undefined },
      }).filter((c) => !ok.has(c));
      // Story 47's theological list and drafting marker come from the AI
      // fill (convert script), which this test does not apply
      const expected =
        n === 47 ? ["theologicalCountMismatch", "markerMismatch"] : [];
      expect(devs.filter((c) => !expected.includes(c)), `story ${n}`).toEqual([]);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// T-081 review 5 (third export review)
// ---------------------------------------------------------------------------

describe("rev-5 #1 observation/translation lines match English exactly", () => {
  it("`#### NN-NN  `, no blank after it, questions end with two spaces", () => {
    const { storyMarkdown } = convert(story());
    expect(storyMarkdown).toMatch(
      /^### Pertanyaan-Pertanyaan Observasi\n[^\n#]/m,
    );
    expect(storyMarkdown).toContain(
      "#### 02-01  \nBagaimana keadaan Adam?  \nAdam bahagia.\n\n#### 02-02  \nBagaimana ular itu?  \nUlar itu licik.\n",
    );
    expect(storyMarkdown).toMatch(
      /^### Pertanyaan-Pertanyaan Penerjemahan\n[^\n#]/m,
    );
    expect(storyMarkdown).toMatch(/#### 02-01  \n\*\*bahagia\.\*\* Adam bahagia\./);
    expect(
      storyFormatDeviations(storyMarkdown, {}).filter((c) =>
        c.startsWith("questionLine"),
      ),
    ).toEqual([]);
  });

  it("the format check fails on the old shape", () => {
    const { storyMarkdown } = convert(story());
    const old = storyMarkdown
      .replace(/^(#### \d{2}-\d{2})  \n/gm, "$1\n\n")
      .replace(/\?  $/gm, "?");
    expect(storyFormatDeviations(old, {})).toContain("questionLineFormat");
  });
});

describe("rev-5 #2 numbered study steps never become major sections", () => {
  it("`1.4 Refleksi Pribadi (5–10 menit)` stays a ### activity (story 21)", () => {
    expect(
      canonicalSectionIdFromTitle("1.4 Refleksi Pribadi (5–10 menit)"),
    ).toBeNull();
    const { storyMarkdown, communityStudyMarkdown } = convert(
      story({
        community: [
          h("1.1 Mengucapkan Ayat Pengakuan Iman (3-5 menit)", 3),
          p("Ayat di bawah ini merangkum pengajaran."),
          h("1.4 Refleksi Pribadi (5–10 menit)", 3),
          p("Renungkanlah pengampunan Allah."),
          h("1.5 Berdoa kepada Allah (5 menit)", 3),
          p("Berdoalah bersama."),
        ],
      }),
    );
    expect(communityStudyMarkdown).toMatch(
      /^### Refleksi Pribadi \(5–10 menit\)\nRenungkanlah/m,
    );
    expect(communityStudyMarkdown).toMatch(
      /^### Berdoa kepada Allah \(5 menit\)$/m,
    );
    expect(communityStudyMarkdown).not.toMatch(/^## (?!Studi Komunitas)/m);
    expect(storyMarkdown).toMatch(/^## Refleksi Pribadi: Mengikuti Pengajaran/m);
  });
});

describe("rev-5 #3 unit files: unique ## anchors", () => {
  it("a repeated study title gets a documented (OBS N) suffix in section and marker", () => {
    const seen = new Map<string, number>([
      ["Studi Komunitas: Kita Bersukacita", 31],
    ]);
    const out = dedupeCommunityAnchor({
      storyNum: 32,
      anchor: "Studi Komunitas: Kita Bersukacita",
      sectionMarkdown: "## Studi Komunitas: Kita Bersukacita\n\nIsi.\n",
      storyMarkdown:
        "x\n![[obs-devotionals-unit-9#Studi Komunitas: Kita Bersukacita]]\ny\n",
      seen,
    });
    expect(out.anchor).toBe("Studi Komunitas: Kita Bersukacita (OBS 32)");
    expect(out.sectionMarkdown).toMatch(
      /^## Studi Komunitas: Kita Bersukacita \(OBS 32\)$/m,
    );
    expect(out.storyMarkdown).toContain(
      "![[obs-devotionals-unit-9#Studi Komunitas: Kita Bersukacita (OBS 32)]]",
    );
    const first = dedupeCommunityAnchor({
      storyNum: 33,
      anchor: "Studi Komunitas: Lain",
      sectionMarkdown: "## Studi Komunitas: Lain\n",
      storyMarkdown: "",
      seen,
    });
    expect(first.anchor).toBe("Studi Komunitas: Lain");
  });

  it("the unit checker flags duplicate/stray ##, paragraph headings and bold list steps", () => {
    const bad = [
      "# Unit 9: X",
      "",
      "## Studi Komunitas: A",
      "",
      "### Berdoa kepada Allah (5 menit) Setelah membagikan pemikiran Anda tentang apa artinya mengikut Yesus dengan kata-kata Anda sendiri, berdoalah bersama.",
      "",
      "1. **Mengucapkan Ayat Pengakuan Iman (3-5 menit)**",
      "",
      "## 4 Refleksi Pribadi (5–10 menit)",
      "",
      "## Studi Komunitas: A",
      "",
    ].join("\n");
    expect(unitFileDeviations(bad)).toEqual(
      expect.arrayContaining([
        "duplicateH2",
        "strayH2",
        "paragraphAsHeading",
        "studyStepAsList",
      ]),
    );
    expect(
      unitFileDeviations(
        "# Unit 3: X\n\n## Studi Komunitas: A\n\n### Langkah (5 menit)\nIsi.\n",
      ),
    ).toEqual([]);
  });
});

describe("rev-5 #4/#5 study shape (### steps, - bullets)", () => {
  it("splits a literal `### Title (5 menit) Paragraph…` (story 27)", () => {
    const { markdown } = buildCommunityStudySection(
      "T",
      "### Berdoa kepada Allah (5 menit) Setelah membagikan pemikiran Anda, berdoalah bersama.",
    );
    expect(markdown).toMatch(
      /^### Berdoa kepada Allah \(5 menit\)\nSetelah membagikan pemikiran Anda, berdoalah bersama\.$/m,
    );
  });

  it("bold numbered steps become ### and Key Idea variants become - bullets", () => {
    const { markdown } = buildCommunityStudySection(
      "T",
      [
        "1. Pokok Pikiran **Utama:** mengalami sukacita",
        "2. **Ayat Kunci:** Roma 5:1-5",
        "3. **Sesi Utama:** OBS 31 (Yesus Berjalan di Atas Air)",
        "1. **Mengucapkan Ayat Pengakuan Iman (3-5 menit)**",
        "Ayat di bawah ini merangkum ajaran.",
        "2. **Baca Bagian Tersebut (5 menit)**",
        "Ada begitu banyak hal.",
      ].join("\n"),
    );
    expect(markdown).toContain(
      "- **Pokok Pikiran Utama**: mengalami sukacita\n- **Ayat Kunci**: Roma 5:1-5\n- **Sesi Utama**: OBS 31 (Yesus Berjalan di Atas Air)\n\n### Mengucapkan Ayat Pengakuan Iman (3-5 menit)\nAyat di bawah ini",
    );
    expect(markdown).toMatch(/^### Baca Bagian Tersebut \(5 menit\)\nAda begitu/m);
    // Story 17: literal "• " bullets in the Word text
    expect(
      buildCommunityStudySection("T", "• Ayat Kunci: Efesus 4: 17-24").markdown,
    ).toContain("- **Ayat Kunci**: Efesus 4: 17-24");
    const g = buildCommunityStudySection(
      "T",
      "1. **Gagasan Utama:** mendasarkan hidup kita\n2. **Ayat-ayat kunci:** Yakobus 3:13-18",
    ).markdown;
    expect(g).toContain(
      "- **Gagasan Utama**: mendasarkan hidup kita\n- **Ayat-ayat kunci**: Yakobus 3:13-18",
    );
  });
});

describe("rev-5 #6 Word block indent → > quote in the study", () => {
  it("indented sentence frames and second verses are quotes; OR is not", () => {
    const { communityStudyMarkdown } = convert(
      story({
        community: [
          h("1.1 Mengucapkan Ayat Pengakuan Iman (3-5 menit)", 3),
          p("Ayat di bawah ini merangkum pengajaran."),
          p("Akulah pokok anggur dan kamulah ranting-rantingnya.", {
            quote: true,
          }),
          p("ATAU"),
          p("Kami telah berdoa supaya kamu berbuah.", { quote: true }),
          h("1.2 Mengamati Dunia (5-10 menit)", 3),
          p("Dunia telah sangat terpengaruh oleh dosa."),
          p(
            "Ketika saya berpikir tentang dunia, saya melihat bahwa dosa telah menyebabkan ...",
            { quote: true },
          ),
        ],
      }),
    );
    expect(communityStudyMarkdown).toMatch(/^> Akulah pokok anggur/m);
    expect(communityStudyMarkdown).toMatch(/\n\nATAU\n\n> Kami telah berdoa/);
    expect(communityStudyMarkdown).toMatch(/^> Ketika saya berpikir tentang dunia/m);
    expect(communityStudyMarkdown).not.toMatch(/^> Ayat di bawah/m);
  });
});

describe("rev-5 #7 shared sections keep Word emphasis", () => {
  it("italic around bold keeps one italic span", () => {
    const plain = extractDocxPlainText(
      docx([
        p([
          { t: "Diskusikanlah ", i: true },
          { t: "Pertanyaan Pemeriksaan", i: true, b: true },
          { t: " dengan komunitas.", i: true },
        ]),
      ]),
    );
    expect(plain.trim()).toBe(
      "*Diskusikanlah **Pertanyaan Pemeriksaan** dengan komunitas.*",
    );
  });

  it("picks the most formatted variant among word-equivalent ones", () => {
    const plainV = "## A\nAnda dapat menggunakan Pertanyaan Penerjemahan.\n";
    const richV = "## A\nAnda dapat menggunakan **Pertanyaan Penerjemahan**.\n";
    const other = "## A\nTeks yang sama sekali berbeda di sini.\n";
    expect(pickSharedVariant([plainV, plainV, plainV, richV, other])).toBe(
      richV,
    );
    expect(pickSharedVariant([plainV, plainV, other])).toBe(plainV);
  });
});

describe("rev-5 #8 minor", () => {
  it("movement_3: example label on its own line, period inside italics", () => {
    const md = normalizeSharedTransclusion(
      [
        "### Pemeriksaan Tim",
        "*Gunakan pertanyaan berikut untuk memeriksa naskah awal terjemahan anda*.",
        "**Contoh Kalimat yang Membantu Menjelaskan Keputusan Penerjemahan Anda.** Gunakan contoh kalimat berikut ini:",
      ].join("\n"),
    );
    expect(md).toContain(
      "*Gunakan pertanyaan berikut untuk memeriksa naskah awal terjemahan anda.*",
    );
    expect(md).toContain(
      "**Contoh Kalimat yang Membantu Menjelaskan Keputusan Penerjemahan Anda**\n\nGunakan contoh kalimat berikut ini:",
    );
  });

  it("subtitle follows the story heading when the Word title line differs (45)", () => {
    const { storyMarkdown } = convert(
      story({
        header: [
          p("Cerita Alkitab Terbuka", { style: "Title" }),
          p("Dosa Memasuki Dunia and Typo", { style: "Subtitle" }),
        ],
      }),
    );
    const fm = parseYaml(frontMatterOf(storyMarkdown)) as Record<string, unknown>;
    expect(fm.subtitle).toBe("Dosa Memasuki Dunia");
  });
});

// ---------------------------------------------------------------------------
// T-081 review 6 (fourth export review)
// ---------------------------------------------------------------------------

/** Paragraph whose MARK is bold (w:pPr/w:rPr) but whose runs are plain. */
function pMarkBold(text: string): string {
  return `<w:p><w:pPr><w:rPr><w:b w:val="1"/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

describe("rev-6 #1 bold comes from the runs, never the paragraph mark (50)", () => {
  it("frame text with a bold paragraph mark stays plain", () => {
    const { storyMarkdown } = convert(
      story({
        frames: [
          p("02-01"),
          pMarkBold("Adam dan istrinya sangat bahagia."),
          p("02-02"),
          p("Ular itu licik."),
        ],
      }),
    );
    expect(storyMarkdown).toMatch(/^Adam dan istrinya sangat bahagia\.$/m);
    expect(storyMarkdown).not.toMatch(/\*\*Adam dan istrinya/);
    expect(storyFormatDeviations(storyMarkdown, {})).not.toContain("boldFrameText");
    const bad = storyMarkdown.replace(
      "Adam dan istrinya sangat bahagia.",
      "**Adam dan istrinya sangat bahagia.**",
    );
    expect(storyFormatDeviations(bad, {})).toContain("boldFrameText");
  });
});

describe("rev-6 #2 no quotes on instructions", () => {
  it("a book name inside an instruction is not a verse; ### is followed by its text", () => {
    const { markdown } = buildCommunityStudySection(
      "T",
      [
        "### Berpikir Bersama (10 menit)",
        "Allah selalu memenuhi janji-janji-Nya, seperti dalam Kisah Para Rasul dan Roma. Diskusikan bersama.",
        "Allah menunjukkan kasih-Nya kepada kita, oleh karena Kristus telah mati untuk kita. Roma 5:8",
      ].join("\n"),
    );
    expect(markdown).toContain(
      "### Berpikir Bersama (10 menit)\nAllah selalu memenuhi janji-janji-Nya",
    );
    expect(markdown).toContain("> Allah menunjukkan kasih-Nya kepada kita");
    // Only paragraphs Word indents (or verses with their reference) are `>`
    expect(
      quotesWithoutWordSource(
        "> Berdoalah agar Allah menolong komunitas Anda untuk bersatu.\n\n> Ketika saya berpikir tentang dunia, saya melihat ...\n\n> Allah menunjukkan kasih-Nya kepada kita. Roma 5:8\n",
        ["Ketika saya berpikir tentang dunia, saya melihat ..."],
      ),
    ).toEqual(["Berdoalah agar Allah menolong komunitas Anda untuk bersatu."]);
  });
});

describe("rev-6 #3 every Translation Question term is bold", () => {
  it("plain `Term. guidance` lines next to bold ones get the bold term too", () => {
    const { storyMarkdown } = convert(
      story({
        translation: [
          h("02-01", 4),
          p([{ t: "bahagia.", b: true }, " Adam bahagia. Bagaimana?"]),
          p("Kulit domba. Ini adalah kulit domba yang masih tertutup bulu. Bagaimana Anda mengungkapkan kulit domba?"),
          h("02-02", 4),
          p([{ t: "licik.", b: true }, " Ular itu licik. Bagaimana?"]),
        ],
      }),
    );
    expect(storyMarkdown).toMatch(/^\*\*Kulit domba\.\*\* Ini adalah kulit domba/m);
    expect(storyFormatDeviations(storyMarkdown, {})).not.toContain(
      "translationTermNotBold",
    );
    const bad = storyMarkdown.replace("**Kulit domba.** Ini", "Kulit domba. Ini");
    expect(storyFormatDeviations(bad, {})).toContain("translationTermNotBold");
  });
});

describe("rev-6 #4 observation Q/A glued without a space (40)", () => {
  it("splits `Q?A` paragraphs and keeps each answer separate", () => {
    const { storyMarkdown } = convertDocxToObsTfMd({
      language: "id",
      storyNum: 2,
      docxBytes: docx(
        story().map((x) =>
          x.includes("Bagaimana keadaan Adam?")
            ? p("Menurut Yusuf, siapakah Yesus itu?Yusuf percaya bahwa Yesus adalah Mesias")
            : x.includes(">Adam bahagia.<")
              ? p("Apa yang mereka lakukan?Mereka membungkus jenazah itu.")
              : x,
        ),
      ),
    });
    expect(storyMarkdown).toContain(
      "Menurut Yusuf, siapakah Yesus itu?  \nYusuf percaya bahwa Yesus adalah Mesias\n\nApa yang mereka lakukan?  \nMereka membungkus jenazah itu.\n",
    );
    const glued = storyMarkdown.replace(
      "Mesias\n\nApa yang mereka lakukan?  \n",
      "Mesias Apa yang mereka lakukan?  \n",
    );
    expect(storyFormatDeviations(glued, {})).toContain("questionLineFormat");
  });
});

describe("rev-6 #5 creedal reference on its own line where English has it", () => {
  it("splits the trailing reference", () => {
    const md = "### Ayat Pengakuan Iman\nSebab barangsiapa menuruti seluruh hukum itu, ia bersalah terhadap seluruhnya. Yakobus 2:10\n\n### Rangkuman";
    expect(splitCreedalReference(md)).toContain(
      "### Ayat Pengakuan Iman\nSebab barangsiapa menuruti seluruh hukum itu, ia bersalah terhadap seluruhnya.\nYakobus 2:10\n\n### Rangkuman",
    );
    expect(
      splitCreedalReference(
        "### Ayat Pengakuan Iman\n“Kata itu.” Kisah Para Rasul 13: 19-20.\n",
      ),
    ).toContain("“Kata itu.”\nKisah Para Rasul 13: 19-20.\n");
  });

  it("the check compares the layout with English", () => {
    const { storyMarkdown } = convert(story());
    const english = { ...loadEnglishSkeleton()["2"]!, creedalRefOwnLine: true };
    expect(storyFormatDeviations(storyMarkdown, { english })).toContain(
      "creedalReferenceLayout",
    );
    expect(
      storyFormatDeviations(splitCreedalReference(storyMarkdown), { english }),
    ).not.toContain("creedalReferenceLayout");
  });
});

describe("rev-6 #6 discourse / theological / journal headings like English", () => {
  it("no blank after the ### or #####; Teologis/Jurnal headings end with two spaces", () => {
    const { storyMarkdown } = convert(story());
    expect(storyMarkdown).toMatch(/^### Pertanyaan-pertanyaan Diskursus\nGunakan/m);
    expect(storyMarkdown).toMatch(/^##### Mengapa kehidupan di taman bahagia\? \(02-01\)\nAllah memberi/m);
    expect(storyMarkdown).toMatch(/^### Pertanyaan-pertanyaan Teologis  \nJawablah/m);
    expect(storyMarkdown).toMatch(/^### Refleksi Jurnal  \n/m);
    expect(storyFormatDeviations(storyMarkdown, {})).not.toContain("sectionHeadingFormat");
    const bad = storyMarkdown.replace(
      "### Pertanyaan-pertanyaan Teologis  \n",
      "### Pertanyaan-pertanyaan Teologis\n\n",
    );
    expect(storyFormatDeviations(bad, {})).toContain("sectionHeadingFormat");
  });
});

describe("rev-6 #7 skeleton fields: journal, markers, images", () => {
  it("flags journal, marker and image differences from English", () => {
    const { storyMarkdown } = convert(story());
    const en = loadEnglishSkeleton()["2"]!;
    const english = {
      ...en,
      journalCount: 2,
      markers: [...en.markers, "movement_9"],
      images: ["image1.jpeg"],
    };
    const devs = storyFormatDeviations(storyMarkdown, { english });
    expect(devs).toEqual(
      expect.arrayContaining([
        "journalCountMismatch",
        "markerMismatch",
        "imageMismatch",
      ]),
    );
  });
});
