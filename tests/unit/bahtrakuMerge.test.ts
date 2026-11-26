import { describe, expect, it } from "vitest";
import {
  buildMergeReport,
  extractTheirCommunityStudy,
  mergeBahtrakuCommunity,
  mergeBahtrakuStory,
  normalizeForCompare,
  textsEqual,
} from "../../src/content/bahtrakuMerge.js";

/** Minimal story in our (uW) layout. */
function ours(n: number, parts: {
  summaryHeading?: string;
  frames?: Array<[string, string]>;
  obsHeading?: string;
  obsIntro?: string;
  obs?: Array<[string, string[]]>;
  trans?: Array<[string, string[]]>;
  disc?: Array<[string, string[]]>;
  theo?: string[];
}): string {
  const nn = String(n).padStart(2, "0");
  const frames = parts.frames ?? [[`${nn}-01`, "Teks cerita satu."]];
  const out: string[] = [
    "---",
    "title: Cerita Alkitab Terbuka",
    "subtitle: Uji",
    "layout: obs_story",
    `story_num: ${n}`,
    "---",
    "## Pengantar",
    "",
    "### Pokok Pikiran Utama",
    "Pokok pikiran.",
    "",
    `### ${parts.summaryHeading ?? "Rangkuman Metanarasi"}`,
    "Ringkasan cerita.",
    "",
    "<!-- page break -->",
    "",
    "### Cerita Alkitab Terbuka: Uji",
    "",
  ];
  frames.forEach(([id, text], i) => {
    out.push(`######### ${id}`, `![[image${i + 2}.jpeg]]`, "", text, "");
  });
  out.push(
    "*Sebuah Cerita Alkitab dari: Kejadian 1*",
    "",
    "<!-- page break -->",
    "",
    `![[obs-devotionals-unit-3#Studi Komunitas: Uji]]`,
    "",
    "## Penafsiran Alkitab: Mengamati Detail-detail Cerita",
    "Pengantar gerakan satu.",
    "",
    `### ${parts.obsHeading ?? "Pertanyaan-Pertanyaan Observasi"}`,
    parts.obsIntro ?? "Jawablah pertanyaan-pertanyaan observasi berikut ini.",
    "",
  );
  for (const [id, items] of parts.obs ?? [[`${nn}-01`, ["Apa? ", "Jawab."]]]) {
    out.push(`#### ${id}  `);
    for (let i = 0; i < items.length; i += 2) {
      out.push(`${items[i]!.trim()}  `, items[i + 1]!, "");
    }
  }
  out.push(
    "### Pertanyaan-Pertanyaan Penerjemahan",
    "Gunakan pertanyaan-pertanyaan penerjemahan berikut ini.",
    "",
  );
  for (const [id, lines] of parts.trans ?? []) {
    out.push(`#### ${id}  `);
    for (const l of lines) out.push(l, "");
  }
  out.push(
    "<!-- page break -->",
    "",
    "## Dialog Teologis: Membahas Makna dari Cerita Tersebut",
    "Pengantar gerakan dua.",
    "",
    "### Pertanyaan-pertanyaan Diskursus",
    "Gunakan pertanyaan-pertanyaan diskursus berikut ini.",
    "",
  );
  for (const [q, paras] of parts.disc ?? [["Bagaimana? (01-01)", ["Jawaban."]]]) {
    out.push(`##### ${q}`);
    for (const p of paras) out.push(p, "");
  }
  out.push("### Pertanyaan-pertanyaan Teologis  ", "Jawablah.", "");
  (parts.theo ?? ["Satu?", "Dua?", "Tiga?"]).forEach((t, i) =>
    out.push(`${i + 1}. ${t}`),
  );
  out.push("", "![[movement_2_drafting]]", "");
  return out.join("\n");
}

/** Same story in the Bahtraku layout (#### frames, CDN images, links, `_…_`). */
function theirs(n: number, parts: Parameters<typeof ours>[1] & {
  community?: string;
}): string {
  const nn = String(n).padStart(2, "0");
  const frames = parts.frames ?? [[`${nn}-01`, "Teks cerita satu."]];
  const out: string[] = [
    "---",
    "title: Open Bible Stories",
    "subtitle: Uji",
    "layout: obsstory",
    `storynum: ${n}`,
    "---",
    "",
    "## Pengantar",
    "",
    "### Pokok Pikiran Utama",
    "",
    "Pokok pikiran.",
    "",
    `### ${parts.summaryHeading ?? "Rangkuman Metanarasi"}`,
    "",
    "Ringkasan cerita.",
    "",
    "### Cerita Alkitab Terbuka: Uji",
    "",
  ];
  for (const [id, text] of frames) {
    out.push(`#### ${id}`, "", `![OBS Image](https://cdn.door43.org/obs/jpg/360px/obs-en-${id}.jpg)`, "", text, "");
  }
  out.push("_Sebuah Cerita Alkitab dari: Kejadian 1_", "");
  if (parts.community) out.push(parts.community, "");
  out.push(
    "## Penafsiran Alkitab: Mengamati Detail-detail Cerita",
    "",
    "Pengantar gerakan satu.",
    "",
    `### ${parts.obsHeading ?? "Pertanyaan-Pertanyaan Observasi"}`,
    "",
    parts.obsIntro ?? "Jawablah pertanyaan-pertanyaan observasi berikut ini.",
    "",
  );
  for (const [id, items] of parts.obs ?? [[`${nn}-01`, ["Apa? ", "Jawab."]]]) {
    out.push(`#### ${id}`, "");
    for (let i = 0; i < items.length; i += 2) {
      out.push(items[i]!.trim(), items[i + 1]!, "");
    }
  }
  out.push(
    "### Pertanyaan-Pertanyaan Penerjemahan",
    "",
    "Gunakan pertanyaan-pertanyaan penerjemahan berikut ini.",
    "",
  );
  for (const [id, lines] of parts.trans ?? []) {
    out.push(`#### ${id}`, "");
    for (const l of lines) out.push(l, "");
  }
  out.push(
    "## Dialog Teologis: Membahas Makna dari Cerita Tersebut",
    "",
    "Pengantar gerakan dua.",
    "",
    "### Pertanyaan-pertanyaan Diskursus",
    "",
    "Gunakan pertanyaan-pertanyaan diskursus berikut ini.",
    "",
  );
  for (const [q, paras] of parts.disc ?? [["Bagaimana? (01-01)", ["Jawaban."]]]) {
    out.push(`##### ${q}`, "");
    for (const p of paras) out.push(p, "");
  }
  out.push("### Pertanyaan-pertanyaan Teologis", "", "Jawablah.", "");
  (parts.theo ?? ["Satu?", "Dua?", "Tiga?"]).forEach((t, i) =>
    out.push(`${i + 1}\\. ${t}`),
  );
  out.push("", "### [Menulis Naskah Awal Terjemahan](./sources/movement_2_drafting.md)", "");
  return out.join("\n");
}

describe("normalizeForCompare", () => {
  it("treats `**term.**` and `**term**. text` alike and drops list numbers", () => {
    expect(textsEqual("**Roti.** Roti adalah", "**Roti**. Roti adalah")).toBe(true);
    expect(textsEqual("1. Satu?", "1\\. Satu?")).toBe(true);
    expect(textsEqual("Apa?  \nJawab.", "Apa?\nJawab.")).toBe(true);
    expect(normalizeForCompare("> “Kutipan.” Ibrani 11:28")).toBe("“Kutipan.” Ibrani 11:28");
  });

  it("matches a bolded term with a period against the same text without bold", () => {
    expect(textsEqual("Memanggil Firaun menyuruh", "**Memanggil**. Firaun menyuruh")).toBe(true);
    expect(textsEqual("- **Ayat Kunci**: Filipi 4:8", "- Ayat Kunci: Filipi 4:8")).toBe(true);
  });

  it("distinguishes case", () => {
    expect(textsEqual("Ketika ia", "ketika ia")).toBe(false);
  });
});

describe("mergeBahtrakuStory — rule 1 (same text)", () => {
  it("keeps our structure and adds their term bold where our line has none", () => {
    const t = [["13-01", ["Mereka harus memanggang dagingnya Kata harus menjelaskan sesuatu."]]] as Array<[string, string[]]>;
    const t2 = [["13-01", ["**Mereka harus memanggang dagingnya**. Kata harus menjelaskan sesuatu."]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(13, { trans: t }), theirs(13, { trans: t2 }), 13);
    expect(r.markdown).toContain(
      "**Mereka harus memanggang dagingnya.** Kata harus menjelaskan sesuatu.",
    );
    // Our structure stays: 9-level frames and our image transclusions
    expect(r.markdown).toContain("######### 13-01\n![[image2.jpeg]]");
    expect(r.markdown).toContain("*Sebuah Cerita Alkitab dari: Kejadian 1*");
    expect(r.markdown).not.toContain("cdn.door43.org");
    expect(r.boldBefore).toBe(0);
    expect(r.boldAfter).toBe(1);
    expect(r.bolds.filter((b) => b.action === "added")).toHaveLength(1);
    expect(r.diffs.filter((d) => d.rule === "unclassified")).toHaveLength(0);
  });

  it("never removes or moves our bold", () => {
    const t = [["13-04", ["**Allah pergi ke seluruh** Mesir Allah pergi ke setiap tempat."]]] as Array<[string, string[]]>;
    const t2 = [["13-04", ["**Allah pergi ke seluruh Mesir**. Allah pergi ke setiap tempat."]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(13, { trans: t }), theirs(13, { trans: t2 }), 13);
    expect(r.markdown).toContain("**Allah pergi ke seluruh** Mesir Allah pergi ke setiap tempat.");
    expect(r.boldAfter).toBe(r.boldBefore);
  });

  it("does not copy an invalid bold and lists why", () => {
    const t = [["13-02", [
      ". Titik saja di sini.",
      "Cakrawala Cakrawala adalah ruang kosong.",
      "Seluruh baris ini tebal.",
      "Teks dengan istilah di tengah.",
    ]]] as Array<[string, string[]]>;
    const t2 = [["13-02", [
      "**.** Titik saja di sini.",
      "**Cakrawala**. Cakrawala adalah ruang kosong.",
      "**Seluruh baris ini tebal.**",
      "Teks dengan **istilah** di tengah.",
    ]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(13, { trans: t }), theirs(13, { trans: t2 }), 13);
    expect(r.boldAfter).toBe(0);
    const reasons = r.bolds.filter((b) => b.action === "rejected").map((b) => b.reason).sort();
    expect(reasons).toEqual(["no-letters", "repeated-label", "whole-line"]);
    expect(r.markdown).toContain("Cakrawala Cakrawala adalah ruang kosong.");
    expect(r.markdown).not.toContain("**istilah**");
  });
});

describe("mergeBahtrakuStory — rule 2 (theirs wins, listed cases only)", () => {
  const ourT = [["11-02", ["**Anak domba yang sempurna** Anak domba ini tidak becacat."]]] as Array<[string, string[]]>;
  const theirT = [["11-02", ["**Anak domba yang sempurna**. Anak domba ini tidak bercacat."]]] as Array<[string, string[]]>;

  it("takes their translation question in stories 11 and 12, in our term form", () => {
    const r = mergeBahtrakuStory(ours(11, { trans: ourT }), theirs(11, { trans: theirT }), 11);
    expect(r.markdown).toContain("**Anak domba yang sempurna.** Anak domba ini tidak bercacat.");
    const d = r.diffs.find((x) => x.rule === "2:translation-11-12")!;
    expect(d.winner).toBe("theirs");
    expect(d.ours).toContain("becacat");
    expect(d.theirs).toContain("bercacat");
  });

  it("keeps ours for the same difference outside 11–12 (unclassified)", () => {
    const r = mergeBahtrakuStory(
      ours(13, { trans: [["13-02", ourT[0]![1]]] }),
      theirs(13, { trans: [["13-02", theirT[0]![1]]] }),
      13,
    );
    expect(r.markdown).toContain("tidak becacat");
    const d = r.diffs.find((x) => x.rule === "unclassified")!;
    expect(d.winner).toBe("ours");
  });

  it("fixes kebuAllah → kebutuhan in 6 and 19 only", () => {
    const o = [["06-03", ["**Istilah.** Sesuai kebuAllah mereka."]]] as Array<[string, string[]]>;
    const t = [["06-03", ["**Istilah**. Sesuai kebutuhan mereka."]]] as Array<[string, string[]]>;
    const r6 = mergeBahtrakuStory(ours(6, { trans: o }), theirs(6, { trans: t }), 6);
    expect(r6.markdown).toContain("**Istilah.** Sesuai kebutuhan mereka.");
    expect(r6.diffs.map((d) => d.rule)).toContain("2:kebutuhan");
    const r7 = mergeBahtrakuStory(ours(7, { trans: o }), theirs(7, { trans: t }), 7);
    expect(r7.markdown).toContain("kebuAllah");
  });

  it("fixes the word but lists any other change in the same line as unclassified", () => {
    const o = [["06-03", ["**Istilah.** KebuAllah apa? Memenuhi kebuAllah orang lain."]]] as Array<[string, string[]]>;
    const t = [["06-03", ["**Istilah**. Kebutuhan apa? Memenuhi Kebutuhan orang lain."]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(6, { trans: o }), theirs(6, { trans: t }), 6);
    expect(r.markdown).toContain("**Istilah.** Kebutuhan apa? Memenuhi kebutuhan orang lain.");
    expect(r.diffs.map((d) => d.rule).sort()).toEqual(["2:kebutuhan", "unclassified"]);
    const u = r.diffs.find((d) => d.rule === "unclassified")!;
    expect(u.ours).toContain("Memenuhi kebutuhan orang lain");
    expect(u.theirs).toContain("Memenuhi Kebutuhan orang lain");
  });

  it("fixes diskurus → diskursus keeping each case (7, 22–29)", () => {
    const o = ours(22, {});
    const oDis = o
      .replace("### Pertanyaan-pertanyaan Diskursus", "### Pertanyaan-pertanyaan Diskurus")
      .replace("pertanyaan-pertanyaan diskursus berikut", "pertanyaan-pertanyaan diskurus berikut");
    const r = mergeBahtrakuStory(oDis, theirs(22, {}), 22);
    expect(r.markdown).toContain("### Pertanyaan-pertanyaan Diskursus");
    expect(r.markdown).toContain("pertanyaan-pertanyaan diskursus berikut");
    expect(r.diffs.filter((d) => d.rule === "2:diskursus")).toHaveLength(2);
  });

  it("takes Observasi heading and intro in 30–32", () => {
    const r = mergeBahtrakuStory(
      ours(30, {
        obsHeading: "Pertanyaan-pertanyaan Pengamatan",
        obsIntro: "Jawablah pertanyaan-pertanyaan pengamatan berikut ini.",
      }),
      theirs(30, {}),
      30,
    );
    expect(r.markdown).toContain("### Pertanyaan-Pertanyaan Observasi");
    expect(r.markdown).toContain("Jawablah pertanyaan-pertanyaan observasi berikut ini.");
    expect(r.diffs.filter((d) => d.rule === "2:observasi-30-32")).toHaveLength(2);
  });

  it("takes «Rangkuman Metanarasi» in 32, 33 and 39 only", () => {
    const r = mergeBahtrakuStory(
      ours(33, { summaryHeading: "Ringkasan Metanarasi" }),
      theirs(33, {}),
      33,
    );
    expect(r.markdown).toContain("### Rangkuman Metanarasi");
    const r34 = mergeBahtrakuStory(
      ours(34, { summaryHeading: "Ringkasan Metanarasi" }),
      theirs(34, {}),
      34,
    );
    expect(r34.markdown).toContain("### Ringkasan Metanarasi");
    expect(r34.diffs[0]!.rule).toBe("unclassified");
  });
});

describe("mergeBahtrakuStory — rule 3 (ours always wins)", () => {
  it("keeps our frame 04-04 and says which rule", () => {
    const r = mergeBahtrakuStory(
      ours(4, { frames: [["04-04", "Teks kita yang benar."]] }),
      theirs(4, { frames: [["04-04", "Teks bingkai 04-03 yang terulang."]] }),
      4,
    );
    expect(r.markdown).toContain("Teks kita yang benar.");
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({ rule: "3:frame-04-04", winner: "ours" });
  });

  it("keeps our discourse items in 25 when theirs lost one, but still aligns the section heading", () => {
    const oursMd = ours(25, {
      disc: [["Satu? (25-01)", ["A."]], ["Dua? (25-02)", ["B."]]],
    }).replace("### Pertanyaan-pertanyaan Diskursus", "### Pertanyaan-Pertanyaan Diskurus");
    const theirMd = theirs(25, { disc: [["Satu? (25-01)", ["A.", "Dua? (25-02)", "B."]]] })
      .replace("### Pertanyaan-pertanyaan Diskursus", "### Pertanyaan-Pertanyaan Diskursus");
    const r = mergeBahtrakuStory(oursMd, theirMd, 25);
    expect(r.markdown).toContain("### Pertanyaan-Pertanyaan Diskursus");
    expect(r.markdown).toContain("##### Dua? (25-02)");
    const rules = r.diffs.map((d) => d.rule);
    expect(rules).toContain("2:diskursus");
    expect(rules.filter((x) => x === "3:discourse-headings-25-39").length).toBeGreaterThan(0);
    expect(rules).not.toContain("unclassified");
  });

  it("keeps our fused observation Q/A in 48–50", () => {
    const r = mergeBahtrakuStory(
      ours(48, { obs: [["48-01", ["Apa? Jawab. Siapa?", "Dia."]]] }),
      theirs(48, { obs: [["48-01", ["Apa?", "Jawab.", "Siapa?", "Dia."]]] }),
      48,
    );
    expect(r.diffs.map((d) => d.rule)).toEqual(["3:observation-48-50"]);
  });

  it("keeps our community study in 1, 2 and 6", () => {
    const oursCs = "## Studi Komunitas: Uji\n\n- **Pokok Pikiran Utama**: pokok\n\n### Berdoa (5 menit)\nBerdoalah bersama.";
    const theirCs = "## Studi Komunitas: Uji\n\n- Pokok Pikiran Utama: pokok\n\n### Berdoa (5 menit)\n\nBerdoalah bersama-sama.";
    const r6 = mergeBahtrakuCommunity(oursCs, theirCs, 6);
    expect(r6.markdown).toBe(oursCs);
    expect(r6.diffs[0]).toMatchObject({ rule: "3:community-1-2-6", winner: "ours" });
    const r9 = mergeBahtrakuCommunity(oursCs, theirCs, 9);
    expect(r9.markdown).toBe(oursCs);
    expect(r9.diffs[0]!.rule).toBe("unclassified");
  });

  it("never replaces a line carrying an AI-translation comment", () => {
    const ai = "<!-- Diterjemahkan oleh AI (Claude Opus 5.5) dari bahasa Inggris; perlu ditinjau oleh penutur asli -->";
    const r = mergeBahtrakuStory(
      ours(47, { theo: [`Pertanyaan AI satu? ${ai}`, `Dua? ${ai}`, `Tiga? ${ai}`] }),
      theirs(47, { theo: ["Teks naskah awal."] }),
      47,
    );
    expect(r.markdown).toContain(`Pertanyaan AI satu? ${ai}`);
    expect(r.diffs.every((d) => d.winner === "ours")).toBe(true);
    expect(r.diffs[0]!.rule).toBe("3:theological-47");
  });
});

describe("unclassified differences", () => {
  it("lists a case-only change with both texts and lets ours win", () => {
    const r = mergeBahtrakuStory(
      ours(13, { obs: [["13-01", ["Apa yang dilakukan Firaun Ketika ia mendengar?", "Menolak."]]] }),
      theirs(13, { obs: [["13-01", ["Apa yang dilakukan Firaun ketika ia mendengar?", "Menolak."]]] }),
      13,
    );
    expect(r.markdown).toContain("Firaun Ketika ia");
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({
      story: 13,
      block: "obs:13-01",
      rule: "unclassified",
      winner: "ours",
    });
    expect(r.diffs[0]!.theirs).toContain("ketika ia");
  });

  it("lists items that cannot be aligned (one more paragraph)", () => {
    const r = mergeBahtrakuStory(
      ours(13, { disc: [["Bagaimana? (13-01)", ["Satu."]]] }),
      theirs(13, { disc: [["Bagaimana? (13-01)", ["Satu.", "Dua."]]] }),
      13,
    );
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({ block: "disc:0", rule: "unclassified", winner: "ours" });
    expect(r.markdown).not.toContain("Dua.");
  });

  it("reports them in the merge report, sorted and without dates", () => {
    const r = mergeBahtrakuStory(
      ours(13, { obs: [["13-01", ["Ketika?", "Ya."]]] }),
      theirs(13, { obs: [["13-01", ["ketika?", "Ya."]]] }),
      13,
    );
    const report = buildMergeReport({
      source: { repo: "x", commit: "1992881" },
      stories: [{ story: 13, results: [r] }],
    });
    expect(report.unclassified).toHaveLength(1);
    expect(report.stories["13"]!.byRule.unclassified).toBe(1);
    expect(JSON.stringify(report)).not.toMatch(/generatedAt|\d{4}-\d{2}-\d{2}T/);
  });
});

describe("extractTheirCommunityStudy", () => {
  it("reads an inline study and resolves a link into their unit files", () => {
    const inline = theirs(20, { community: "## Studi Komunitas: Uji\n\n### Berdoa (5 menit)\n\nBerdoalah." });
    expect(extractTheirCommunityStudy(inline, new Map())).toMatch(/^## Studi Komunitas: Uji[\s\S]*Berdoalah\.$/);
    const linked = theirs(4, {
      community: "## [Studi Komunitas: Satu Tubuh](./obs-devotionals-unit/obs-devotionals-unit-4.md#studi-komunitas-satu-tubuh)",
    });
    const units = new Map([[
      "obs-devotionals-unit-4.md",
      "# Unit 4\n\n## Studi Komunitas: Satu Tubuh\n\n### Berdoa\n\nIsi.\n\n## Studi Komunitas: Lain\n\nLain.",
    ]]);
    expect(extractTheirCommunityStudy(linked, units)).toBe(
      "## Studi Komunitas: Satu Tubuh\n\n### Berdoa\n\nIsi.",
    );
  });
});

describe("correction 1 (T-084 review 1)", () => {
  it("aligns line by line when only blank lines vs hard breaks differ, and still adds the bold", () => {
    const oursMd = ours(13, {
      obs: [["13-01", ["Apa?", "Jawab."]]],
      trans: [["13-02", ["Roti tak beragi Roti ini dibuat tanpa ragi.", "Kata lain Penjelasan lain."]]],
    });
    // Theirs: Q and A as separate paragraphs; the two term lines in one paragraph
    const theirMd = theirs(13, {
      trans: [["13-02", ["**Roti tak beragi**. Roti ini dibuat tanpa ragi.\n**Kata lain**. Penjelasan lain."]]],
    }).replace("Apa?\nJawab.", "Apa?\n\nJawab.");
    const r = mergeBahtrakuStory(oursMd, theirMd, 13);
    expect(r.diffs).toEqual([]);
    expect(r.markdown).toContain("**Roti tak beragi.** Roti ini dibuat tanpa ragi.");
    expect(r.markdown).toContain("**Kata lain.** Penjelasan lain.");
    expect(r.boldAfter).toBe(2);
  });

  it("pairs runs of paragraphs with the same text: bold of a one-to-one pair added, a split item listed", () => {
    const r = mergeBahtrakuStory(
      ours(13, { trans: [["13-03", ["Satu Teks satu.", "Dua Teks dua. Tiga Teks tiga."]]] }),
      theirs(13, { trans: [["13-03", ["**Satu**. Teks satu.", "Dua Teks dua.", "Tiga Teks tiga."]]] }),
      13,
    );
    expect(r.markdown).toContain("**Satu.** Teks satu.\n\nDua Teks dua. Tiga Teks tiga.");
    expect(r.boldAfter).toBe(1);
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({ block: "trans:13-03", unit: 2, rule: "unclassified", winner: "ours" });
    expect(r.diffs[0]!.theirs).toBe("Dua Teks dua.\n\nTiga Teks tiga.");
  });

  it("after a difference that cannot be paired, pairs the next same-text paragraphs again", () => {
    const r = mergeBahtrakuStory(
      ours(13, { trans: [["13-04", ["Satu A. Dua B.", "Tiga Teks tiga."]]] }),
      theirs(13, { trans: [["13-04", ["**Satu**. A.", "**Dua**. B lain.", "**Tiga**. Teks tiga."]]] }),
      13,
    );
    expect(r.markdown).toContain("**Tiga.** Teks tiga.");
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({ block: "trans:13-04", unit: 1, rule: "unclassified", ours: "Satu A. Dua B." });
  });

  it("keeps items that are really fused on one line unclassified", () => {
    const r = mergeBahtrakuStory(
      ours(13, { theo: ["Satu?", "Dua?", "Tiga?", "Empat?"] }),
      theirs(13, { theo: ["Satu?", "Dua?", "Tiga? 4. Empat?"] }),
      13,
    );
    expect(r.diffs).toHaveLength(1);
    expect(r.diffs[0]).toMatchObject({ block: "theo", unit: 4, rule: "unclassified", winner: "ours" });
    expect(r.diffs[0]!.ours).toBe("3. Tiga?\n\n4. Empat?");
  });

  it("reads their frame ids at level 3 and their ## creedal/summary headings (story 7)", () => {
    const oursMd = ours(7, { trans: [["07-01", ["**Di rumah.** Tempat tinggal."]]] })
      .replace("### Pokok Pikiran Utama\nPokok pikiran.\n", "### Pokok Pikiran Utama\nPokok pikiran.\n\n### Ayat Pengakuan Iman\nAyat.\n");
    const theirMd = theirs(7, { trans: [["07-01", ["**Di rumah**. Tempat tinggal."]]] })
      .replace("### Pokok Pikiran Utama\n\nPokok pikiran.\n", "### Pokok Pikiran Utama\n\nPokok pikiran.\n\n## Ayat Pengakuan Iman\n\nAyat.\n")
      .replace("### Rangkuman Metanarasi", "## Rangkuman Metanarasi")
      .replace("#### 07-01\n\n**Di rumah**", "### 07-01\n\n**Di rumah**");
    const r = mergeBahtrakuStory(oursMd, theirMd, 7);
    expect(r.diffs).toEqual([]);
  });

  it("takes their whole translation block in 12-08, 12-10, 12-13 and 12-14, not elsewhere", () => {
    const o = [["12-13", ["**sangat bersukacita** Orang Israel bersukacita.", "Allah membebaskan mereka. Bagaimana?", "Memuji Allah Orang Israel memuji."]]] as Array<[string, string[]]>;
    const t = [["12-13", ["**Sangat bersukacita**. Orang Israel bersukacita.", "**Membebaskan**. Allah membebaskan mereka. Bagaimana?", "**Memuji Allah**. Orang Israel memuji.", "**Baru**. Satu lagi."]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(12, { trans: o }), theirs(12, { trans: t }), 12);
    expect(r.markdown).toContain("#### 12-13  \n**Sangat bersukacita.** Orang Israel bersukacita.\n\n**Membebaskan.** Allah membebaskan mereka. Bagaimana?\n\n**Memuji Allah.** Orang Israel memuji.\n\n**Baru.** Satu lagi.");
    expect(r.diffs.map((d) => [d.block, d.rule, d.winner])).toEqual([["trans:12-13", "2:translation-12-blocks", "theirs"]]);
    const r5 = mergeBahtrakuStory(
      ours(12, { trans: [["12-06", o[0]![1]]] }),
      theirs(12, { trans: [["12-06", t[0]![1]]] }),
      12,
    );
    expect(r5.diffs[0]).toMatchObject({ block: "trans:12-06", rule: "unclassified", winner: "ours" });
  });

  it("drops the \\| escape when comparing", () => {
    expect("a \\| b").toHaveLength(6);
    expect(textsEqual("a | b", "a \\| b")).toBe(true);
  });

  it("fixes «Mengambara» → «Mengembara» in story 14 (subtitle and heading) only", () => {
    const fix = (md: string, word: string) =>
      md.replace("subtitle: Uji", `subtitle: ${word} di Padang Gurun`)
        .replace("Cerita Alkitab Terbuka: Uji", `Cerita Alkitab Terbuka: ${word} di Padang Gurun`);
    const r = mergeBahtrakuStory(fix(ours(14, {}), "Mengambara"), fix(theirs(14, {}), "Mengembara"), 14);
    expect(r.markdown).toContain("subtitle: Mengembara di Padang Gurun");
    expect(r.markdown).toContain("### Cerita Alkitab Terbuka: Mengembara di Padang Gurun");
    expect(r.markdown).not.toContain("Mengambara");
    expect(r.diffs.map((d) => d.rule)).toEqual(["2:mengembara-14", "2:mengembara-14"]);
    const r15 = mergeBahtrakuStory(fix(ours(15, {}), "Mengambara"), fix(theirs(15, {}), "Mengembara"), 15);
    expect(r15.markdown).toContain("Mengambara");
  });
});

describe("correction 2 (T-084 review 2)", () => {
  it("does not add a period after a term that ends with ? or !", () => {
    const r = mergeBahtrakuStory(
      ours(13, { trans: [["13-02", ["Apakah Allah berkata? Ular bertanya.", "Pergilah! Ini perintah."]]] }),
      theirs(13, { trans: [["13-02", ["**Apakah Allah berkata?** Ular bertanya.", "**Pergilah!**. Ini perintah."]]] }),
      13,
    );
    expect(r.markdown).toContain("**Apakah Allah berkata?** Ular bertanya.");
    expect(r.markdown).toContain("**Pergilah!** Ini perintah.");
    expect(r.markdown).not.toMatch(/[?!]\.\*\*/);
  });

  it("rule 2 in 11-12 cannot lose or duplicate lines when lines pair up only by position", () => {
    const oursT = [["11-02", ["**Satu.** Teks satu yang panjang.", "**Dua.** Teks dua yang panjang.", "**Tiga.** Teks tiga yang panjang."]]] as Array<[string, string[]]>;
    // Theirs: one paragraph with 3 lines, shifted: no «Satu», a new «Empat»
    const theirT = [["11-02", ["**Dua**. Teks dua yang panjang.\n**Tiga**. Teks tiga yang panjang.\n**Empat**. Teks empat baru sekali."]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(11, { trans: oursT }), theirs(11, { trans: theirT }), 11);
    const count = (s: string) => r.markdown.split(s).length - 1;
    expect(count("Teks satu yang panjang.")).toBe(1);
    expect(count("Teks dua yang panjang.")).toBe(1);
    expect(count("Teks tiga yang panjang.")).toBe(1);
    expect(count("Teks empat baru sekali.")).toBe(0);
    expect(r.diffs.every((d) => d.winner === "ours")).toBe(true);
  });

  it("pairs lines by position only when they look alike (community study)", () => {
    const oursCs = "## Studi Komunitas: Uji\n\n### Diskusikan (5 menit)\nPengantar diskusi.\n\n1. Pertanyaan pertama tentang doa?\n2. Pertanyaan kedua tentang iman?";
    const theirCs = "## Studi Komunitas: Uji\n\n### Diskusikan (5 menit)\n\nPengantar diskusi.\n1. Pertanyaan kedua tentang iman?\n2. Hal lain sama sekali berbeda di sini?";
    const r = mergeBahtrakuCommunity(oursCs, theirCs, 9);
    expect(r.markdown).toBe(oursCs);
    // «pertama» is not paired with «kedua»
    expect(r.diffs.some((d) => d.ours.includes("pertama") && d.theirs.includes("kedua") && !d.ours.includes("kedua"))).toBe(false);
  });
});

describe("correction 3 (T-084 review 3)", () => {
  it("takes their whole translation block in 12-05 too", () => {
    const o = [["12-05", ["**Jangan takut!** Musa berkata.", "Allah akan berperang Musa mengatakan. Bergerak", "Bagaimana Anda mengungkapkan bergerak?"]]] as Array<[string, string[]]>;
    const t = [["12-05", ["**Janganlah takut!** Musa berkata.", "**Allah akan berperang**. Musa mengatakan.", "**Bergerak menuju Laut Merah**. Bagaimana Anda mengungkapkan bergerak?"]]] as Array<[string, string[]]>;
    const r = mergeBahtrakuStory(ours(12, { trans: o }), theirs(12, { trans: t }), 12);
    expect(r.markdown).toContain("#### 12-05  \n**Janganlah takut!** Musa berkata.\n\n**Allah akan berperang.** Musa mengatakan.\n\n**Bergerak menuju Laut Merah.** Bagaimana Anda mengungkapkan bergerak?");
    expect(r.diffs.map((d) => [d.block, d.rule])).toEqual([["trans:12-05", "2:translation-12-blocks"]]);
  });
});
