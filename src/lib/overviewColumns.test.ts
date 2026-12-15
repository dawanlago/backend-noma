import { describe, expect, it } from "vitest";
import { Types } from "mongoose";
import { DEFAULT_OVERVIEW_COLUMNS, MAX_OVERVIEW_COLUMNS, sanitizeManualIds, sanitizeOverviewColumns } from "./overviewColumns";

describe("colunas da visão geral", () => {
  const id = new Types.ObjectId().toString();

  it("padrão = as quatro colunas fixas", () => {
    expect(DEFAULT_OVERVIEW_COLUMNS.map((column) => column.value)).toEqual(["prazo", "andamento", "alteracao", "entregues"]);
  });

  it("mantém colunas válidas e descarta as inválidas", () => {
    const result = sanitizeOverviewColumns([
      { name: "  Atrasadas ", kind: "due", value: "late" },
      { name: "Edição", kind: "phase", value: " edição " },
      { name: "Etiqueta", kind: "label", value: id },
      { name: "Minha lista", kind: "manual", value: "x", taskIds: [id, id, "nope"] },
      { name: "", kind: "due", value: "late" },
      { name: "Sem regra", kind: "qualquer", value: "x" },
      { name: "Prazo ruim", kind: "due", value: "ontem" },
      { name: "Etiqueta ruim", kind: "label", value: "abc" },
      { name: "Fase vazia", kind: "phase", value: "  " },
      "lixo",
    ]);
    expect(result).toEqual([
      { name: "Atrasadas", kind: "due", value: "late", taskIds: [] },
      { name: "Edição", kind: "phase", value: "edição", taskIds: [] },
      { name: "Etiqueta", kind: "label", value: id, taskIds: [] },
      { name: "Minha lista", kind: "manual", value: "", taskIds: [id] },
    ]);
  });

  it("mantém o _id válido e limita a quantidade", () => {
    const [first] = sanitizeOverviewColumns([{ _id: id, name: "A", kind: "status", value: "open" }]);
    expect(first._id).toBe(id);
    expect(sanitizeOverviewColumns([{ _id: "padrao-0", name: "A", kind: "builtin", value: "prazo" }])[0]._id).toBeUndefined();
    const many = Array.from({ length: 20 }, (_, index) => ({ name: `C${index}`, kind: "status", value: "open" }));
    expect(sanitizeOverviewColumns(many)).toHaveLength(MAX_OVERVIEW_COLUMNS);
    expect(sanitizeOverviewColumns("x")).toEqual([]);
  });

  it("ids da coluna manual", () => {
    expect(sanitizeManualIds([id, "x", id, 3])).toEqual([id]);
    expect(sanitizeManualIds(null)).toEqual([]);
  });
});
