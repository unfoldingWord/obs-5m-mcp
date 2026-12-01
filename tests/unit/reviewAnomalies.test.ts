/**
 * T-086: anomaly detector (plan «Detector de anomalías» + task addendum after
 * the calibration of stories 12, 33 and 37). One test per rule, each built
 * from the shape of a real calibration finding.
 */
import { describe, expect, it } from "vitest";
import {
  buildCorpus,
  outputWordsOf,
  detectAnomalies,
  englishToIdHeadings,
  type Anomaly,
  type DetectPart,
} from "../../src/content/reviewAnomalies.js";

const STORY_HEAD = "---\ntitle: Cerita Alkitab Terbuka\n---\n";

function trans(body: string, id = "37-02"): string {
  return `${STORY_HEAD}### Pertanyaan-Pertanyaan Penerjemahan\nGunakan pertanyaan berikut.\n\n#### ${id}  \n${body}\n`;
}

function run(part: Partial<DetectPart> & { markdown: string }, extra: Parameters<typeof detectAnomalies>[1] = {}): Anomaly[] {
  const corpus = extra.corpus ?? buildCorpus([part.markdown]);
  return detectAnomalies(
    { story: 37, part: "story", english: null, ...part },
    { ...extra, corpus },
  );
}

const rules = (a: Anomaly[]) => a.map((x) => x.rule);

describe("englishToIdHeadings", () => {
  it("maps the English section headings to the Indonesian role headings", () => {
    const md = englishToIdHeadings("### Translation Questions\nx\n\n#### 37-01  \ny\n\n### Theological Questions\n");
    expect(md).toContain("### Pertanyaan Penerjemahan");
    expect(md).toContain("### Pertanyaan Teologis");
  });
});

describe("translation questions", () => {
  it("term repeated without bold in the «Bagaimana…» question (E13, 33 E2)", () => {
    const a = run({ markdown: trans("**telah tertidur** Ketika seseorang meninggal. Bagaimana Anda akan mengungkapkan telah tertidur sebagai cara yang sopan?") });
    expect(rules(a)).toContain("trans-repeat-not-bold");
  });
  it("no finding when the repetition is bold", () => {
    const a = run({ markdown: trans("**telah tertidur** Ketika seseorang meninggal. Bagaimana Anda akan mengungkapkan **telah tertidur** sebagai cara yang sopan?") });
    expect(a).toEqual([]);
  });
  it("question without any bold when the term does not reappear (12 E5)", () => {
    const a = run({ markdown: trans("**Tiang awan** Ini bukan awan biasa. Bagaimana Anda mengungkapkan sesuatu yang lain sebagai tanda?") });
    expect(rules(a)).toContain("trans-question-no-bold");
  });
  it("term glued to its explanation: the repetition is a proper prefix of the term (E01, E04, E07)", () => {
    const a = run({
      markdown: trans(
        "**supaya kamu percaya kepada-Ku, Yesus senang karena mendapat kesempatan** Tujuan dari mukjizat ini. Bagaimana Anda mengungkapkan supaya kamu percaya kepada-Ku yang berarti bahwa Yesus ingin?",
      ),
    });
    expect(rules(a)).toContain("trans-term-glued");
  });
  it("bold cut short: the term is a proper prefix of the repetition and the explanation continues it (E02, E06, E10)", () => {
    const a = run({
      markdown: trans(
        "**tetapi Dia menunggu di mana** Dia berada selama dua hari. Yesus sangat mengasihi Lazarus. Bagaimana Anda akan mengungkapkan tetapi Dia menunggu di mana Dia berada selama dua hari berarti Yesus tetap tinggal?",
      ),
    });
    expect(rules(a)).toContain("trans-term-cut");
  });
  it("term too long against the English term of the same question (12 E5)", () => {
    const a = run({
      markdown: trans(
        "**Tanah Perjanjian Bangsa Israel sedang melakukan perjalanan ke tanah yang telah dijanjikan** Allah. Bagaimana Anda mengungkapkan **Tanah Perjanjian** sebagai tanah?",
        "12-01",
      ),
      english: [
        "---",
        "---",
        "### Translation Questions",
        "Use.",
        "",
        "#### 12-01  ",
        "**the Promised Land** The Israelites were traveling. How would you express **the Promised Land** as land?",
        "",
      ].join("\n"),
    });
    expect(rules(a)).toContain("trans-term-too-long");
  });
  it("translation question that does not start with a bold term (E05)", () => {
    const a = run({ markdown: trans("akan memberikan kepadamu apa saja Marta yakin. Bagaimana Anda mengungkapkan akan memberikan kepadamu apa saja berarti?") });
    expect(rules(a)).toContain("trans-no-leading-bold");
  });
  it("term closing that is the minority of the story (E11, E12; 12 E6)", () => {
    const lines = [
      "**satu** Penjelasan. Bagaimana Anda mengungkapkan **satu** sebagai?",
      "**dua** Penjelasan. Bagaimana Anda mengungkapkan **dua** sebagai?",
      "**tiga** Penjelasan. Bagaimana Anda mengungkapkan **tiga** sebagai?",
      "**empat.** Penjelasan. Bagaimana Anda mengungkapkan **empat** sebagai?",
    ];
    const a = run({ markdown: trans(lines.join("\n\n")) });
    const hits = a.filter((x) => x.rule === "trans-term-close-minority");
    expect(hits.length).toBe(1);
    expect(hits[0]!.unitText).toContain("**empat.**");
  });
  it("explanation that starts in lower case right after the term (33 E1)", () => {
    const a = run({ markdown: trans("**terhimpit** mengelilingi tanaman itu. Bagaimana Anda mengungkapkan **terhimpit** sebagai?") });
    expect(rules(a)).toContain("trans-explanation-lowercase");
  });
  it("bold ending in a period inside the question, followed by more text (33 E3)", () => {
    const a = run({
      markdown: trans(
        "**Jalan** Penjelasan. Bagaimana Anda mengungkapkan adalah **jalan orang yang mendengar firman.** Jalan itu seperti orang?",
      ),
    });
    expect(rules(a)).toContain("trans-question-bold-period");
  });
  it("phase 4: a lowercase «bagaimana» in the explanation is not the question (04-05)", () => {
    const a = run({
      markdown: trans(
        "**Allah menunjukkan kepadanya** Entah bagaimana, Allah menjelaskan. Teks ini tidak menjelaskan bagaimana Allah menunjukkan kepadanya. Bagaimana Anda mengungkapkan bahwa Allah menunjukkan kepadanya berarti itu?",
      ),
    });
    const hits = a.filter((x) => x.rule === "trans-repeat-not-bold");
    expect(hits.length).toBe(1);
    expect(hits[0]!.excerpt.startsWith("Bagaimana Anda")).toBe(true);
  });
  it("phase 4: the bold repetition runs past the term or stops short of it (40-03, 36-07)", () => {
    const longer = run({
      markdown: trans(
        "**Mereka menggenapi nubuat yang mengatakan**. Para nabi telah meramalkan. Bagaimana Anda mengungkapkan bahwa **mereka menggenapi nubuat yang mengatakan bahwa para** prajurit melakukan itu?",
      ),
    });
    expect(rules(longer)).toContain("trans-repeat-bold-mismatch");
    const shorter = run({ markdown: trans("**raja pertama Israel**. Saul. Bagaimana Anda mengungkapkan **raja pertama** Israel sebagai?") });
    expect(rules(shorter)).toContain("trans-repeat-bold-mismatch");
    const same = run({ markdown: trans("**Pergi!** Yesus. Bagaimana Anda mengungkapkan **pergi** sebagai perintah?") });
    expect(rules(same)).not.toContain("trans-repeat-bold-mismatch");
    const reworded = run({ markdown: trans("**aku mengasihi** Dia. Bagaimana Anda mengungkapkan **saya mengasihi** sebagai?") });
    expect(rules(reworded)).not.toContain("trans-repeat-bold-mismatch");
  });
});

describe("marks", () => {
  it("unbalanced asterisks and `**.***` (E17)", () => {
    const a = run({ markdown: `${STORY_HEAD}## Pengantar\nJika ada bagian *perlu dibuat konsisten, buatlah penyesuaian-penyesuaian ini**.***\n` });
    expect(rules(a)).toContain("asterisks-unbalanced");
  });
  it("unbalanced quotes, closing quote used to open, straight quote in a curly paragraph (33 E7, 37 E15, 12 E2)", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\nIa berkata, “Baik sekali. Lalu pergi.\n` }))).toContain("quotes-unbalanced");
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\njawab murid-murid-Nya, ”beberapa waktu lalu.”\n` }))).toContain("quotes-unbalanced");
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\n“Ya,” katanya. “Allah menyelamatkanmu."\n` }))).toContain("quotes-unbalanced");
  });
  it("double space inside a line, not the hard break at its end (12 E12, 33 E4)", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\nCerita ini  berbentuk.\n` }))).toContain("double-space");
    expect(run({ markdown: `${STORY_HEAD}## Pengantar\nCerita ini berbentuk.  \nLagi.\n` })).toEqual([]);
  });
  it("mark followed by a letter (`?d`)", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\nHari keenam?d Allah melihat.\n` }))).toContain("punct-before-letter");
  });
  it("escaped list number", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}### Pertanyaan-pertanyaan Teologis\n1\\. Apa arti cerita ini?\n` }))).toContain("escaped-list-number");
  });
});

describe("typos", () => {
  it("hyphen between two almost equal sides (12 E3 `Detai-detail`)", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}## Penafsiran Alkitab: Mengamati Detai-detail Cerita\nTeks.\n` }))).toContain("hyphen-near-reduplication");
    expect(run({ markdown: `${STORY_HEAD}## Pengantar\nburung-burung dan saudara-saudaranya.\n` })).toEqual([]);
  });
  it("word one letter away from a frequent word of the corpus (12 E8 `seperrti`)", () => {
    const md = `${STORY_HEAD}## Pengantar\nIni sama seperrti melintasi laut.\n`;
    const corpus = buildCorpus([md, Array.from({ length: 30 }, () => "seperti").join(" ")]);
    expect(rules(run({ markdown: md }, { corpus }))).toContain("spelling-near-frequent");
  });
  it("word repeated next to itself (37 E01 «Lazarus Lazarus»), not a term defined by its own word", () => {
    expect(
      rules(run({ markdown: trans("**Penyakit ini berakhir dengan kematian Lazarus Lazarus sangat sakit** Yesus berkata. Bagaimana Anda mengungkapkan **penyakit ini** sebagai?") })),
    ).toContain("repeated-word");
    expect(rules(run({ markdown: trans("**Taat** Taat berarti mengikuti perintah. Bagaimana Anda mengungkapkan **taat** sebagai?") }))).not.toContain("repeated-word");
  });
  it("a clitic `-Nya` is not a near-reduplication", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\nYesus mengorbankan nyawa-Nya.\n` }))).not.toContain("hyphen-near-reduplication");
  });
  it("`-Nya` without hyphen, `disini`/`apapun`, lower-case «anda» (37 E14, E16, E21; 33 E5)", () => {
    const a = run({ markdown: `${STORY_HEAD}## Pengantar\nsahabat-sahabatNya ada disini dan memberikan apapun. Bagaimana anda mengungkapkan?\n` });
    expect(rules(a)).toEqual(expect.arrayContaining(["nya-without-hyphen", "nonstandard-spelling", "anda-lowercase"]));
  });
  it("English left in the text (12 E9 «minutes»)", () => {
    const corpus = buildCorpus([`${STORY_HEAD}### Membaca Bagian Alkitab (5 minutes)\nTeks.\n`], ["Read the passage (5 minutes). Discuss for minutes and minutes."]);
    expect(rules(run({ markdown: `${STORY_HEAD}### Membaca Bagian Alkitab (5 minutes)\nTeks.\n` }, { corpus }))).toContain("english-residual");
  });
});

describe("against the English skeleton", () => {
  it("number of `>` lines different from English: examples joined in one line (12 E11)", () => {
    const md = `${STORY_HEAD}## Pengantar\n> Jika saya bertumbuh... Jika saya melayani...\n`;
    const en = `---\n---\n## Introduction\n> If I grow...\n> If I serve...\n`;
    expect(rules(run({ markdown: md, english: en }))).toContain("quote-lines-vs-english");
  });
  it("hyphen between different words where English has a dash (37 E17, E20)", () => {
    const md = trans("**seandainya** Marta menyatakan situasi hipotesis-apa yang bisa terjadi. Bagaimana Anda mengungkapkan **seandainya** sebagai?", "37-04");
    const en = englishToIdHeadings(
      "---\n---\n### Translation Questions\nUse.\n\n#### 37-04  \n**if only** Martha is stating a hypothetical situation---what could have happened. How would you express **if only** as?\n",
    );
    expect(rules(run({ markdown: md, english: en }))).toContain("hyphen-where-english-dash");
  });
  it("paragraph without final mark where English has one (37 E18)", () => {
    const md = `${STORY_HEAD}## Penafsiran Alkitab: Mengamati\nSetelah membaca cerita, jawablah detail-detail dari cerita tersebut\n`;
    const en = englishToIdHeadings("---\n---\n## Biblical Interpretation: Observing\nAfter reading the story, answer the details of the story.\n");
    expect(rules(run({ markdown: md, english: en }))).toContain("final-punct-vs-english");
  });
  it("discourse reference without the period English has before it, or with a period after it (37 E19, 33 E6)", () => {
    const md = `${STORY_HEAD}### Pertanyaan-pertanyaan Diskursus\nIntro.\n\n##### Bagaimana?\nIa melakukan sesuatu yang luar biasa (37-04) Lalu ia pergi. Mereka percaya. (37-05).\n`;
    const en = englishToIdHeadings(
      "---\n---\n### Discourse Questions\nIntro.\n\n##### How?\nHe did something amazing. (37-04) Then he left. They believed (37-05).\n",
    );
    const a = run({ markdown: md, english: en }).filter((x) => x.rule === "ref-punct");
    expect(a.length).toBe(2);
  });
  it("Bible reference closing a quote with a period English does not have (12 E13, 33 E8)", () => {
    const md = `${STORY_HEAD}## Pengantar\n> Sebab hidup kami adalah hidup yang berbuah. Kolose 1:10.\n`;
    const en = englishToIdHeadings("---\n---\n## Introduction\n> So as to walk in a manner worthy. Colossians 1:10\n");
    expect(rules(run({ markdown: md, english: en }))).toContain("bibleref-period");
  });
});

describe("against the Word", () => {
  it("marks lost or added against the Word paragraph (37 E03, E11, E01)", () => {
    const md = trans(
      "**Beberapa waktu yang lalu orang-orang di sana ingin membunuh Engkau** Para murid khawatir. Bagaimana Anda akan mengungkapkan **beberapa waktu yang lalu orang-orang di sana ingin membunuh Engkau** sebagai sebuah pernyataan?",
    );
    const word = [
      "Beberapa waktu yang lalu orang-orang di sana ingin membunuh Engkau! Para murid khawatir. Bagaimana Anda akan mengungkapkan beberapa waktu yang lalu orang-orang di sana ingin membunuh Engkau sebagai sebuah pernyataan?",
    ];
    const a = run({ markdown: md }, { wordParagraphs: word }).filter((x) => x.rule === "punct-vs-word");
    expect(a.length).toBe(1);
    expect(a[0]!.detail).toContain("!");
  });
  it("Word sentence missing from the output, inside an otherwise present paragraph (12 E4, E7)", () => {
    const md = trans("**Mereka tidak lagi menjadi budak.** Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan **mereka tidak lagi menjadi budak** sebagai?", "12-11");
    const word = [
      "Mereka tidak lagi menjadi budak. Bangsa Israel bukan lagi budak sekarang. Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan mereka tidak lagi menjadi budak sebagai?",
    ];
    const a = run({ markdown: md, story: 12 }, { wordParagraphs: word }).filter((x) => x.rule === "word-sentence-missing");
    expect(a.length).toBe(1);
    expect(a[0]!.source).toBe("Bangsa Israel bukan lagi budak sekarang.");
  });
});

describe("plan rules on structure", () => {
  it("question and answer glued in one observation line", () => {
    const md = `${STORY_HEAD}### Pertanyaan-Pertanyaan Observasi\nJawab.\n\n#### 32-01  \nKe mana Yesus pergi? Yesus pergi ke Gerasa.\n`;
    expect(rules(run({ markdown: md }))).toContain("qa-glued");
  });
  it("empty or repeated frame", () => {
    const md = `${STORY_HEAD}### Cerita Alkitab Terbuka: X\n######### 04-03\nTeks yang sama di sini.\n\n######### 04-04\nTeks yang sama di sini.\n\n######### 04-05\n`;
    const a = rules(run({ markdown: md }));
    expect(a.filter((r) => r === "frame-empty-or-repeated").length).toBe(2);
  });
  it("duplicated paragraph", () => {
    const p = "Ini adalah paragraf yang cukup panjang untuk dihitung sebagai duplikat.";
    expect(rules(run({ markdown: `${STORY_HEAD}## Pengantar\n${p}\n\n### Pokok Pikiran Utama\n${p}\n` }))).toContain("duplicate-paragraph");
  });
});

describe("keys and cards", () => {
  it("every finding has a key, the unit text and an excerpt found in it", () => {
    const a = run({ markdown: trans("**telah tertidur** Ketika. Bagaimana anda akan mengungkapkan telah tertidur sebagai cara?") });
    expect(a.length).toBeGreaterThan(0);
    for (const x of a) {
      expect(x.key.startsWith("anomaly|37|trans:37-02|")).toBe(true);
      expect(x.unitText).toContain(x.excerpt);
    }
  });
});

describe("T-086 correction 1", () => {
  it("item 6: a Word sentence present elsewhere in the story is not missing", () => {
    const md = trans("**Mereka tidak lagi menjadi budak.** Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan **mereka tidak lagi menjadi budak** sebagai?", "12-11");
    const word = [
      "Mereka tidak lagi menjadi budak. Bangsa Israel bukan lagi budak sekarang. Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan mereka tidak lagi menjadi budak sebagai?",
    ];
    const elsewhere = `${md}\nBangsa Israel bukan lagi budak sekarang.\n`;
    const a = run({ markdown: md, story: 12 }, { wordParagraphs: word, outputWords: outputWordsOf([elsewhere]) });
    expect(a.filter((x) => x.rule === "word-sentence-missing")).toEqual([]);
  });
  it("phase 4: our «-Nya», «apa pun», «di sana» fixes do not make a Word sentence look missing", () => {
    const md = `${STORY_HEAD}## Pengantar\nKita membaca cerita ini bersama hari ini. Allah memanggil umat-Nya ke sana. Apa pun yang terjadi, mereka tinggal di sana bersama-Nya.\n`;
    const word = ["Kita membaca cerita ini bersama hari ini. Allah memanggil umatNya ke sana. Apapun yang terjadi, mereka tinggal disana bersamaNya."];
    expect(run({ markdown: md }, { wordParagraphs: word }).filter((x) => x.rule === "word-sentence-missing")).toEqual([]);
  });
  it("1 dic: the KBBI «mukjizat» does not make a Word sentence with «mujizat» look missing", () => {
    const md = `${STORY_HEAD}## Pengantar\nKita membaca cerita ini bersama hari ini. Yesus melakukan banyak mukjizat di Galilea.\n`;
    const word = ["Kita membaca cerita ini bersama hari ini. Yesus melakukan banyak mujizat di Galilea."];
    expect(run({ markdown: md }, { wordParagraphs: word }).filter((x) => x.rule === "word-sentence-missing")).toEqual([]);
  });
  it("item 6: the Word spelling fixes of T-084 apply on both sides", () => {
    const md = `${STORY_HEAD}## Pengantar\nIni adalah pertanyaan diskursus yang penting bagi kita. Kita membaca bersama hari ini.\n`;
    const word = ["Ini adalah pertanyaan diskurus yang penting bagi kita. Kita membaca bersama hari ini."];
    expect(run({ markdown: md }, { wordParagraphs: word }).filter((x) => x.rule === "word-sentence-missing")).toEqual([]);
  });
  it("item 6: the card says how many sentences the English unit has", () => {
    const md = trans("**Mereka tidak lagi menjadi budak.** Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan **mereka tidak lagi menjadi budak** sebagai?", "12-11");
    const en = englishToIdHeadings(
      "---\n---\n### Translation Questions\nUse.\n\n#### 12-11  \n**not slaves anymore** The Israelites were not slaves anymore. When they were in Egypt, they were slaves. How would you express **not slaves anymore** as?\n",
    );
    const word = [
      "Mereka tidak lagi menjadi budak. Bangsa Israel bukan lagi budak sekarang. Ketika mereka berada di Mesir, mereka adalah budak. Bagaimana Anda mengungkapkan mereka tidak lagi menjadi budak sebagai?",
    ];
    const hit = run({ markdown: md, story: 12, english: en }, { wordParagraphs: word }).find((x) => x.rule === "word-sentence-missing")!;
    expect(hit.detail).toMatch(/English unit: 3 sentences; ours: 2/);
  });
  it("item 9: hyphen followed by a space in a heading", () => {
    expect(rules(run({ markdown: `${STORY_HEAD}### Pertanyaan- Pertanyaan Observasi\nJawab.\n` }))).toContain("heading-hyphen-space");
  });
  it("item 8: a bold cut before a capitalized word the question repeats (13-11)", () => {
    const a = run({ markdown: trans("**pengganti** Allah Bangsa itu menyembah berhala emas. Bagaimana Anda akan mengungkapkan pengganti Allah yang berarti bangsa itu menyembah?", "13-11") });
    expect(rules(a)).toContain("trans-term-cut");
  });
});

describe("T-086 correction 1, item 10: safe repetitions without bold", () => {
  it("safe: the only finding of its unit and the term once after «Bagaimana…»", async () => {
    const { splitRepeatBoldSafe } = await import("../../src/content/reviewAnomalies.js");
    const safe = run({ markdown: trans("**telah tertidur** Ketika. Bagaimana Anda mengungkapkan telah tertidur sebagai cara?") });
    const twice = run({ markdown: trans("**tidur** Ketika. Bagaimana Anda mengungkapkan tidur sebagai tidur yang lain?") });
    const other = run({ markdown: trans("**telah tertidur** Ketika  ada. Bagaimana Anda mengungkapkan telah tertidur sebagai cara?") });
    const s = splitRepeatBoldSafe([...safe, ...twice, ...other]);
    expect(s.safe.map((x) => x.unitText)).toEqual([safe[0]!.unitText]);
    expect(s.safe[0]!.text).toBe("Bagaimana Anda mengungkapkan **telah tertidur**");
    expect(s.rest.filter((x) => x.rule === "trans-repeat-not-bold")).toHaveLength(2);
  });
});
