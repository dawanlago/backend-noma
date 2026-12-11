import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  detectDemandMapping,
  excelSerialToDate,
  googleSheetCsvUrl,
  importedTaskFields,
  matchPerson,
  matchTemplate,
  matchPhase,
  normalizeDemandRows,
  parseCsv,
  parseImportDate,
  parseImportLink,
  readTableFile,
  readXlsx,
  sanitizeMapping,
  splitHeader,
  splitPeople,
  splitSteps,
  type ImportTemplate,
} from "./demandImport";

/** Zip mínimo (deflate) para montar um .xlsx de teste. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const XLSX = {
  "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Demandas" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>Título</t></si><si><t>Prazo</t></si><si><t>Responsável</t></si><si><r><t>Reels </t></r><r><t>&amp; stories</t></r></si></sst>`,
  "xl/styles.xml": `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
    <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" s="1"><v>46387</v></c><c r="C2" t="inlineStr"><is><t>Ana</t></is></c></row>
    <row r="4"><c r="A4" t="str"><v>Sem prazo</v></c><c r="C4"><v>12</v></c></row>
  </sheetData></worksheet>`,
};

describe("leitura da planilha", () => {
  it("lê CSV com ponto e vírgula, aspas e quebra de linha dentro de aspas", () => {
    const rows = parseCsv('Título;Descrição\n"Reels 1";"linha 1\nlinha 2"\n\nCarrossel;"diz ""oi"""');
    expect(rows).toEqual([
      { line: 1, cells: ["Título", "Descrição"] },
      { line: 2, cells: ["Reels 1", "linha 1\nlinha 2"] },
      { line: 5, cells: ["Carrossel", 'diz "oi"'] },
    ]);
  });

  it("lê CSV com vírgula (exportação do Google)", () => {
    expect(parseCsv("Título,Prazo\nVídeo,10/12/2026\n").map((row) => row.cells)).toEqual([
      ["Título", "Prazo"],
      ["Vídeo", "10/12/2026"],
    ]);
  });

  it("lê a primeira aba do .xlsx: textos compartilhados, texto rico, inline e datas", () => {
    const rows = readXlsx(zip(XLSX));
    expect(rows).toEqual([
      { line: 1, cells: ["Título", "Prazo", "Responsável"] },
      { line: 2, cells: ["Reels & stories", "2026-12-31", "Ana"] },
      { line: 4, cells: ["Sem prazo", "", "12"] },
    ]);
  });

  it("escolhe o leitor pelo arquivo e recusa .xls antigo", () => {
    expect(readTableFile("demandas.xlsx", zip(XLSX))[1].cells[1]).toBe("2026-12-31");
    expect(readTableFile("demandas.csv", Buffer.from("Título\nA\n"))).toHaveLength(2);
    expect(() => readTableFile("velho.xls", Buffer.from("x"))).toThrow(/xlsx/);
    expect(() => readXlsx(Buffer.from("não é zip"))).toThrow();
  });

  it("converte número de série do Excel", () => {
    expect(excelSerialToDate(46387)).toBe("2026-12-31");
    expect(excelSerialToDate(0)).toBe("");
  });
});

describe("link do Google Planilhas", () => {
  it("vira o link de exportação CSV com a aba (gid)", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=42`)).toBe(
      `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=42`,
    );
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`)).toBe(
      `https://docs.google.com/spreadsheets/d/${id}/export?format=csv`,
    );
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?gid=7#gid=7`)).toContain("gid=7");
    expect(googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/e/2PACX-abc_DEF/pubhtml")).toBe(
      "https://docs.google.com/spreadsheets/d/e/2PACX-abc_DEF/pub?output=csv",
    );
  });

  it("recusa outros sites e links que não são de planilha", () => {
    expect(googleSheetCsvUrl("https://evil.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBe("");
    expect(googleSheetCsvUrl("http://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBe("");
    expect(googleSheetCsvUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBe("");
    expect(googleSheetCsvUrl("não é link")).toBe("");
  });
});

describe("colunas", () => {
  it("reconhece os nomes comuns (e 'Etapas da demanda' não confunde com 'Etapa')", () => {
    expect(detectDemandMapping(["Título", "Descrição", "Prazo", "Responsável", "Etapa", "Etapas da demanda"])).toEqual({
      title: 0,
      notes: 1,
      dueDate: 2,
      owner: 3,
      phase: 4,
      steps: 5,
      briefingUrl: -1,
      videosUrl: -1,
      finalUrl: -1,
      template: -1,
    });
    expect(detectDemandMapping(["Fase do projeto", "Nome da demanda", "E-mail", "Checklist"])).toMatchObject({ phase: 0, title: 1, owner: 2, steps: 3 });
    expect(detectDemandMapping(["Coisa", "Outra"]).title).toBe(-1);
  });

  it("reconhece as colunas de links (modelo e variações) sem confundir com a descrição", () => {
    expect(
      detectDemandMapping(["Título", "Descrição", "Prazo", "Responsável", "Etapa", "Etapas da demanda", "Link do briefing", "Link dos vídeos"]),
    ).toEqual({ title: 0, notes: 1, dueDate: 2, owner: 3, phase: 4, steps: 5, briefingUrl: 6, videosUrl: 7, finalUrl: -1, template: -1 });
    expect(detectDemandMapping(["Demanda", "Briefing", "Vídeos"])).toMatchObject({ title: 0, briefingUrl: 1, videosUrl: 2, notes: -1 });
    expect(detectDemandMapping(["Título", "Link do vídeo", "Observações"])).toMatchObject({ title: 0, videosUrl: 1, notes: 2 });
    expect(detectDemandMapping(["Título", "Link do briefing (Drive)"])).toMatchObject({ briefingUrl: 1 });
  });

  it("acha o cabeçalho mesmo com linhas antes", () => {
    const { headers, body, mapping } = splitHeader([
      { line: 1, cells: ["Planejamento de dezembro"] },
      { line: 2, cells: ["Demanda", "Prazo"] },
      { line: 3, cells: ["Reels", "01/12/2026"] },
    ]);
    expect(headers).toEqual(["Demanda", "Prazo"]);
    expect(body).toHaveLength(1);
    expect(mapping.title).toBe(0);
  });

  it("mapeamento do navegador: ignora índices inválidos e colunas repetidas", () => {
    expect(sanitizeMapping({ title: 0, notes: 0, dueDate: 9, owner: "2", phase: -1, steps: "x" }, 3)).toEqual({
      title: 0,
      notes: -1,
      dueDate: -1,
      owner: 2,
      phase: -1,
      steps: -1,
      briefingUrl: -1,
      videosUrl: -1,
      finalUrl: -1,
      template: -1,
    });
  });
});

describe("validação das linhas", () => {
  const people = [
    { _id: "u1", name: "Ana Souza", email: "ana@noma.com" },
    { _id: "u2", name: "Bruno Lima", email: "bruno@noma.com" },
    { _id: "u3", name: "Bruno Alves", email: "alves@noma.com" },
  ];
  const phases = [
    { _id: "p1", name: "Edição" },
    { _id: "p2", name: "Aprovação interna" },
    { _id: "p3", name: "Finalizado" },
  ];

  it("datas: formatos brasileiros, ISO, série do Excel e erros", () => {
    expect(parseImportDate("05/12/2026")).toEqual({ date: "2026-12-05" });
    expect(parseImportDate("5/1/27")).toEqual({ date: "2027-01-05" });
    expect(parseImportDate("2026-12-05")).toEqual({ date: "2026-12-05" });
    expect(parseImportDate("46387")).toEqual({ date: "2026-12-31" });
    expect(parseImportDate("")).toEqual({ date: "" });
    expect(parseImportDate("31/02/2026").error).toBeTruthy();
    expect(parseImportDate("amanhã").error).toMatch(/dd\/mm\/aaaa/);
  });

  it("pessoa por e-mail, nome, primeiro nome único (sem acento e maiúsculas)", () => {
    expect(matchPerson("ANA@noma.com", people)?._id).toBe("u1");
    expect(matchPerson("ana souza", people)?._id).toBe("u1");
    expect(matchPerson("Ana", people)?._id).toBe("u1");
    expect(matchPerson("Bruno", people)).toBeNull(); // dois Brunos
    expect(matchPerson("Bruno Lima", people)?._id).toBe("u2");
    expect(matchPerson("Carla", people)).toBeNull();
  });

  it("etapa por nome, número ou '2. Nome'", () => {
    expect(matchPhase("edicao", phases)?._id).toBe("p1");
    expect(matchPhase("2", phases)?._id).toBe("p2");
    expect(matchPhase("2. Aprovação interna", phases)?._id).toBe("p2");
    expect(matchPhase("3 - Finalizado", phases)?._id).toBe("p3");
    expect(matchPhase("9", phases)).toBeNull();
    expect(matchPhase("Gravação", phases)).toBeNull();
  });

  it("etapas da demanda separadas por ; ou linhas", () => {
    expect(splitSteps("Roteiro; Gravação ;; - Edição\n• Envio")).toEqual(["Roteiro", "Gravação", "Edição", "Envio"]);
    expect(splitSteps("")).toEqual([]);
  });

  it("links: vazio, http(s), www. e inválidos", () => {
    expect(parseImportLink("", "Link do briefing")).toEqual({ url: "" });
    expect(parseImportLink(" https://drive.google.com/x ", "Link do briefing")).toEqual({ url: "https://drive.google.com/x" });
    expect(parseImportLink("http://exemplo.com/v?a=1", "Link dos vídeos")).toEqual({ url: "http://exemplo.com/v?a=1" });
    expect(parseImportLink("www.frame.io/abc", "Link dos vídeos")).toEqual({ url: "https://www.frame.io/abc" });
    expect(parseImportLink("javascript:alert(1)", "Link dos vídeos").error).toMatch(/Link dos vídeos inválido/);
    expect(parseImportLink("ftp://x.com/a", "Link do briefing").error).toMatch(/http/);
    expect(parseImportLink("pasta do drive", "Link do briefing").error).toMatch(/Link do briefing inválido/);
  });

  it("monta as linhas com erros por linha", () => {
    const mapping = { title: 0, notes: 1, dueDate: 2, owner: 3, phase: 4, steps: 5, briefingUrl: 6, videosUrl: 7 };
    const rows = normalizeDemandRows(
      [
        { line: 2, cells: ["Reels 1", "Gancho forte", "10/12/2026", "ana@noma.com", "Edição", "Roteiro;Gravação", "https://drive.google.com/briefing", ""] },
        { line: 3, cells: ["", "", "32/12/2026", "Carla", "Gravação", ""] },
        { line: 4, cells: ["Carrossel"] },
        { line: 5, cells: ["Teaser", "", "", "", "", "", "briefing.docx", "https://vimeo.com/1"] },
      ],
      mapping,
      people,
      phases,
    );
    expect(rows[0]).toEqual({
      line: 2,
      title: "Reels 1",
      notes: "Gancho forte",
      dueDate: "2026-12-10",
      ownerId: "u1",
      ownerName: "Ana Souza",
      assigneeIds: [],
      phaseId: "p1",
      phaseName: "Edição",
      steps: ["Roteiro", "Gravação"],
      briefingUrl: "https://drive.google.com/briefing",
      videosUrl: "",
      finalUrl: "",
      templateId: "",
      templateName: "",
      stepsFromTemplate: false,
      selected: true,
      errors: [],
    });
    expect(rows[1].errors).toHaveLength(4);
    expect(rows[1].errors.join(" ")).toMatch(/Sem título.*Prazo inválido.*Carla.*Gravação/);
    expect(rows[2]).toMatchObject({ title: "Carrossel", ownerId: "", phaseId: "", dueDate: "", steps: [], briefingUrl: "", videosUrl: "", errors: [] });
    expect(rows[3]).toMatchObject({ briefingUrl: "", videosUrl: "https://vimeo.com/1" });
    expect(rows[3].errors).toEqual([expect.stringMatching(/Link do briefing inválido/)]);
  });
});

describe("responsáveis múltiplos e duplicadas", () => {
  const people = [
    { _id: "1", name: "Lai Novais", email: "lai@x.com" },
    { _id: "2", name: "Ícaro Morbeck", email: "icaro@x.com" },
  ];
  const mapping = { title: 0, notes: -1, dueDate: -1, owner: 1, phase: -1, steps: -1, briefingUrl: -1, videosUrl: -1 };
  it("separa 'Lai e Ícaro' em responsável e equipe", () => {
    expect(splitPeople("Lai e Ícaro")).toEqual(["Lai", "Ícaro"]);
    const [row] = normalizeDemandRows([{ line: 2, cells: ["Reels", "Lai e Ícaro"] }], mapping, people, []);
    expect(row.errors).toEqual([]);
    expect(row.ownerId).toBe("1");
    expect(row.assigneeIds).toEqual(["2"]);
  });
  it("não cria título que já existe no projeto nem repetido na planilha", () => {
    const rows = normalizeDemandRows(
      [
        { line: 2, cells: ["P01.12 - Se você é mãe", ""] },
        { line: 3, cells: ["Nova", ""] },
        { line: 4, cells: ["nova ", ""] },
      ],
      mapping,
      people,
      [],
      ["P01.12 - Se voce e mae"],
    );
    expect(rows[0].errors[0]).toContain("Já existe");
    expect(rows[1].errors).toEqual([]);
    expect(rows[2].errors[0]).toContain("repetido");
  });
});

describe("link da entrega final", () => {
  it("reconhece as variações do cabeçalho sem confundir com o prazo", () => {
    expect(
      detectDemandMapping(["Título", "Descrição", "Prazo", "Responsável", "Etapa", "Etapas da demanda", "Link do briefing", "Link dos vídeos", "Link da entrega final"]),
    ).toEqual({ title: 0, notes: 1, dueDate: 2, owner: 3, phase: 4, steps: 5, briefingUrl: 6, videosUrl: 7, finalUrl: 8, template: -1 });
    expect(detectDemandMapping(["Demanda", "Entrega", "Entrega final"])).toMatchObject({ title: 0, dueDate: 1, finalUrl: 2 });
    expect(detectDemandMapping(["Demanda", "Prazo de entrega", "Link da entrega"])).toMatchObject({ dueDate: 1, finalUrl: 2 });
    expect(detectDemandMapping(["Título", "Link da entrega final (Drive)"])).toMatchObject({ finalUrl: 1, dueDate: -1 });
  });

  it("valida o link e grava como campo adicionado", () => {
    const mapping = { title: 0, notes: -1, dueDate: -1, owner: -1, phase: -1, steps: -1, briefingUrl: -1, videosUrl: -1, finalUrl: 1, template: -1 };
    const [ok, bad] = normalizeDemandRows(
      [
        { line: 2, cells: ["Reels", "www.frame.io/final"] },
        { line: 3, cells: ["Teaser", "pasta final"] },
      ],
      mapping,
      [],
      [],
    );
    expect(ok.finalUrl).toBe("https://www.frame.io/final");
    expect(bad.errors).toEqual([expect.stringMatching(/Link da entrega final inválido/)]);
    // O link vai para o link fixo "vídeo final" da demanda (não vira campo extra).
    const fields = importedTaskFields(ok, null, { deliveryType: "Reels", format: "9:16" });
    expect(fields.customFields).toEqual([]);
    expect(fields.finalUrl).toBe("https://www.frame.io/final");
  });
});

describe("seleção das linhas", () => {
  const mapping = { title: 0, notes: -1, dueDate: -1, owner: -1, phase: -1, steps: -1, briefingUrl: -1, videosUrl: -1, finalUrl: -1, template: -1 };
  const table = [
    { line: 2, cells: ["Reels"] },
    { line: 3, cells: ["Reels"] },
    { line: 4, cells: ["Carrossel"] },
  ];
  it("sem seleção, todas marcadas (repetida só a primeira)", () => {
    const rows = normalizeDemandRows(table, mapping, [], []);
    expect(rows.map((row) => row.selected)).toEqual([true, true, true]);
    expect(rows[1].errors[0]).toContain("repetido");
  });
  it("desmarcar a primeira libera a repetida; desmarcadas ficam de fora", () => {
    const rows = normalizeDemandRows(table, mapping, [], [], [], { selected: new Set([3]) });
    expect(rows.map((row) => row.selected)).toEqual([false, true, false]);
    expect(rows[1].errors).toEqual([]);
  });
});

describe("modelo de demanda na importação", () => {
  const template: ImportTemplate = {
    id: "task:1",
    name: "Reels padrão · MODELO",
    keys: ["Reels padrão"],
    source: "demand",
    notes: "Gancho nos 3s",
    type: "Reels",
    deliveryType: "Reels",
    format: "9:16",
    materialsUrl: "https://drive.example/materiais",
    referenceUrl: "",
    customFields: [
      { label: "Trilha", value: "Lo-fi" },
      { label: "Link do briefing", value: "https://modelo/briefing" },
    ],
    attachments: [{ name: "logo.png", url: "https://cdn.example/logo.png" }],
    useStandardCard: true,
    steps: ["Roteiro", "Gravação", "Edição"],
  };
  const other: ImportTemplate = { ...template, id: "card:9:0:0", name: "Carrossel · Mensal", keys: ["Carrossel"], source: "card", steps: ["Arte"], customFields: [] };
  const mapping = { title: 0, notes: 1, dueDate: -1, owner: -1, phase: -1, steps: 2, briefingUrl: 3, videosUrl: -1, finalUrl: -1, template: 4 };

  it("aplica o modelo padrão; etapas da linha substituem as do modelo; coluna Modelo tem preferência", () => {
    const rows = normalizeDemandRows(
      [
        { line: 2, cells: ["Reels 1", "", "", "https://drive/briefing-1", ""] },
        { line: 3, cells: ["Reels 2", "Texto próprio", "Captação; Corte", "", ""] },
        { line: 4, cells: ["Carrossel 1", "", "", "", "carrossel"] },
        { line: 5, cells: ["Story", "", "", "", "Inexistente"] },
      ],
      mapping,
      [],
      [],
      [],
      { templates: [template, other], defaultTemplateId: "task:1" },
    );
    expect(rows[0]).toMatchObject({ templateId: "task:1", steps: ["Roteiro", "Gravação", "Edição"], stepsFromTemplate: true, errors: [] });
    expect(rows[1]).toMatchObject({ templateId: "task:1", steps: ["Captação", "Corte"], stepsFromTemplate: false });
    expect(rows[2]).toMatchObject({ templateId: "card:9:0:0", templateName: "Carrossel · Mensal", steps: ["Arte"] });
    expect(rows[3].errors).toEqual([expect.stringMatching(/Modelo não encontrado/)]);

    const first = importedTaskFields(rows[0], template, { deliveryType: "Projeto", format: "" });
    expect(first).toMatchObject({
      title: "Reels 1",
      notes: "Gancho nos 3s",
      type: "Reels",
      deliveryType: "Reels",
      format: "9:16",
      materialsUrl: "https://drive.example/materiais",
      attachments: [{ name: "logo.png", url: "https://cdn.example/logo.png" }],
      steps: [
        { text: "Roteiro", done: false },
        { text: "Gravação", done: false },
        { text: "Edição", done: false },
      ],
      isTemplate: false,
    });
    // Link da planilha substitui o do modelo e vai para o link fixo da demanda.
    expect(first.customFields).toEqual([{ label: "Trilha", value: "Lo-fi" }]);
    expect(first.briefingUrl).toBe("https://drive/briefing-1");
    // Sem link na planilha: o campo extra de link do modelo também vira link fixo.
    expect(importedTaskFields(rows[1], template, { deliveryType: "", format: "" }).briefingUrl).toBe("https://modelo/briefing");
    expect(importedTaskFields(rows[1], template, { deliveryType: "", format: "" }).notes).toBe("Texto próprio");
  });

  it("sem modelo: tipo de entrega e formato do projeto", () => {
    const [row] = normalizeDemandRows([{ line: 2, cells: ["Avulsa"] }], mapping, [], []);
    expect(importedTaskFields(row, null, { deliveryType: "Reels", format: "9:16" })).toMatchObject({ deliveryType: "Reels", format: "9:16", steps: [], customFields: [], isTemplate: false });
  });

  it("acha o modelo pelo título ou pelo nome completo", () => {
    expect(matchTemplate("reels padrao", [template])?.id).toBe("task:1");
    expect(matchTemplate("Reels padrão · MODELO", [template])?.id).toBe("task:1");
    expect(matchTemplate("x", [template])).toBeNull();
  });
});
