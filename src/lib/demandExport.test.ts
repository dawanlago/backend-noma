import { describe, expect, it } from "vitest";
import { DEMAND_EXPORT_COLUMNS, demandExportRow } from "./demandExport";
import { normalizeDemandRows, readXlsx, splitHeader } from "./demandImport";
import { buildXlsx, columnName } from "./xlsxWriter";

const phases = [{ _id: "p1", name: "Edição" }];
const people = [
  { _id: "u1", name: "Ana Souza" },
  { _id: "u2", name: "Bia Lima" },
];
const task = {
  title: 'Reels <1> & "gancho"',
  notes: "=SOMA(1;2)\nsegunda linha",
  dueDate: "2026-12-20",
  ownerName: "Ana Souza",
  assignees: [{ name: "Bia Lima" }],
  phaseId: "p1",
  steps: [{ text: "Roteiro; versão 2" }, { text: "Gravação" }],
  briefingUrl: "https://exemplo.com/b?a=1&b=2",
  done: true,
  doneAt: "2026-12-18T15:00:00.000Z",
  labelIds: ["l1"],
};

describe("exportar demandas", () => {
  it("gera um .xlsx que a importação lê de volta com as mesmas colunas", () => {
    const row = demandExportRow(task, new Map([["p1", "Edição"]]), new Map([["l1", "Urgente"]]));
    const table = readXlsx(buildXlsx("Demandas", DEMAND_EXPORT_COLUMNS, [row]));
    expect(table[0].cells).toEqual(DEMAND_EXPORT_COLUMNS.map((column) => column.title));
    expect(table[1].cells.slice(-3)).toEqual(["Concluída", "Urgente", "2026-12-18"]);
    const { body, mapping } = splitHeader(table);
    const [read] = normalizeDemandRows(body, mapping, people, phases);
    expect(read.errors).toEqual([]);
    expect(read).toMatchObject({
      title: task.title,
      notes: task.notes,
      dueDate: "2026-12-20",
      ownerId: "u1",
      assigneeIds: ["u2"],
      phaseId: "p1",
      steps: ["Roteiro, versão 2", "Gravação"],
      briefingUrl: task.briefingUrl,
    });
  });
  it("nomes das colunas do Excel", () => {
    expect([0, 25, 26, 51, 52].map(columnName)).toEqual(["A", "Z", "AA", "AZ", "BA"]);
  });
});
