import { describe, expect, it } from "vitest";
import { ALL_SECTIONS, isOwnTask, sanitizeMemberAccess, sectionsFor, stripHiddenBody, stripProject } from "./projectMemberAccess";

const OWNER = "64b7f0c2a1b2c3d4e5f60701";
const SUP = "64b7f0c2a1b2c3d4e5f60702";
const ANA = "64b7f0c2a1b2c3d4e5f60703";
const BIA = "64b7f0c2a1b2c3d4e5f60704";
const project = {
  ownerId: OWNER,
  supervisorId: SUP,
  memberIds: [ANA, BIA],
  memberAccess: [{ userId: ANA, sections: ["informacoes", "atualizacoes"] }],
};

describe("projetos: o que cada pessoa da equipe vê", () => {
  it("padrão = tudo; responsável, supervisão e admin sempre veem tudo", () => {
    expect(sectionsFor(project, BIA, false)).toEqual(ALL_SECTIONS);
    expect(sectionsFor(project, OWNER, false)).toEqual(ALL_SECTIONS);
    expect(sectionsFor(project, SUP, false)).toEqual(ALL_SECTIONS);
    expect(sectionsFor({ ...project, memberAccess: [{ userId: ANA, sections: [] }] }, ANA, true)).toEqual(ALL_SECTIONS);
    expect(sectionsFor(project, ANA, false)).toEqual(["informacoes", "atualizacoes"]);
  });

  it("sanitiza: só pessoas da equipe, seções válidas, sem repetir; tudo marcado sai da lista", () => {
    expect(
      sanitizeMemberAccess(
        [
          { userId: ANA, sections: ["financeiro", "xyz"] },
          { userId: ANA, sections: [] },
          { userId: OWNER, sections: [] },
          { userId: "64b7f0c2a1b2c3d4e5f60799", sections: [] },
          { userId: BIA, sections: ALL_SECTIONS },
          "lixo",
        ],
        project,
      ),
    ).toEqual([{ userId: ANA, sections: ["financeiro"] }]);
    expect(sanitizeMemberAccess("x", project)).toEqual([]);
  });

  it("demanda da pessoa: responsável, membro ou etapa atribuída", () => {
    expect(isOwnTask({ ownerId: ANA }, ANA)).toBe(true);
    expect(isOwnTask({ ownerId: BIA, assigneeIds: [ANA] }, ANA)).toBe(true);
    expect(isOwnTask({ ownerId: BIA, steps: [{ assigneeId: ANA }] }, ANA)).toBe(true);
    expect(isOwnTask({ ownerId: BIA, steps: [{}] }, ANA)).toBe(false);
  });

  it("remove valor, documentos, informações e demandas dos outros", () => {
    const detail = {
      value: 5000,
      notes: "segredo",
      leadId: "l1",
      lead: { _id: "l1" },
      proposalId: "p1",
      proposal: { _id: "p1" },
      briefing: { _id: "b1" },
      script: null,
      files: [{ name: "a.pdf" }],
      memberAccess: project.memberAccess,
      tasks: [
        { _id: "t1", ownerId: ANA, files: [{ name: "x" }], attachments: [{ name: "y" }], scriptId: "s1" },
        { _id: "t2", ownerId: BIA },
      ],
    };
    const out = stripProject(detail, ["atualizacoes"], ANA) as Record<string, unknown>;
    expect(out.value).toBeUndefined();
    expect(out.notes).toBeUndefined();
    expect(out.leadId).toBeUndefined();
    expect(out.lead).toBeNull();
    expect(out.proposal).toBeNull();
    expect(out.proposalId).toBeUndefined();
    expect(out.files).toBeUndefined();
    expect(out.memberAccess).toBeUndefined();
    expect(out.tasks).toEqual([{ _id: "t1", ownerId: ANA, files: [], attachments: [] }]);
    // Tudo liberado: devolve o mesmo objeto.
    expect(stripProject(detail, ALL_SECTIONS, ANA)).toBe(detail);
  });

  it("não deixa alterar o que não vê", () => {
    expect(stripHiddenBody({ value: 1, notes: "x", name: "N", memberAccess: [] }, ["informacoes", "demandas"])).toEqual({ notes: "x", name: "N" });
    const body = { value: 1 };
    expect(stripHiddenBody(body, ALL_SECTIONS)).toBe(body);
  });
});
