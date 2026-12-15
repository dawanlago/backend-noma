import { describe, expect, it } from "vitest";
import {
  STAGE_PRESETS,
  attentionCounts,
  autoStageId,
  canDecideApproval,
  cardApprovalState,
  decisionTarget,
  defaultStages,
  deliveryApprovalState,
  displayStageId,
  normalizeStages,
  scriptApprovalState,
  videoStageList,
  type VideoStage,
} from "./clientArea";

const withIds = (drafts: ReturnType<typeof defaultStages>, prefix = "s"): VideoStage[] => drafts.map((draft, index) => ({ ...draft, id: `${prefix}${index}` }));
const stages = withIds(defaultStages());
const [roteiro, gravacao, edicao, revisao, entregue] = stages as [VideoStage, VideoStage, VideoStage, VideoStage, VideoStage];

describe("etapas da área: configuração", () => {
  it("padrão = as cinco etapas de sempre, com a Revisão na vez do cliente", () => {
    expect(defaultStages().map((item) => item.name)).toEqual(["Roteiro", "Gravação", "Edição", "Revisão", "Entregue"]);
    expect(defaultStages().find((item) => item.name === "Revisão")?.clientTurn).toBe(true);
    expect(STAGE_PRESETS.every((preset) => preset.stages.length >= 2)).toBe(true);
  });

  it("valida nomes, quantidade, tipos repetidos e ids desconhecidos", () => {
    expect(normalizeStages("x")).toBeTypeOf("string");
    expect(normalizeStages([{ name: "Só uma" }])).toBeTypeOf("string");
    expect(normalizeStages(Array.from({ length: 21 }, (_, i) => ({ name: `E${i}` })))).toBeTypeOf("string");
    const result = normalizeStages(
      [
        { id: "s0", name: "  Briefing ", kind: "roteiro", clientTurn: true, phaseName: "Pré-produção" },
        { id: "forjado", name: "Captação", kind: "roteiro", optional: true },
        { name: "" },
        { name: "Publicado", kind: "invalido", optional: true },
      ],
      ["s0"],
    );
    expect(Array.isArray(result)).toBe(true);
    const list = result as Exclude<typeof result, string>;
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ id: "s0", name: "Briefing", kind: "roteiro", clientTurn: true, phaseName: "Pré-produção" });
    // id inventado não passa; tipo repetido fica só na primeira etapa.
    expect(list[1]!.id).toBeUndefined();
    expect(list[1]!.kind).toBe("");
    // A última etapa (concluído) nunca é opcional.
    expect(list[2]).toMatchObject({ kind: "", optional: false });
  });
});

describe("etapas da área: etapas de cada vídeo", () => {
  const extra: VideoStage = { id: "x", name: "Legendas", clientTurn: false, phaseName: "", kind: "", optional: true };
  const withExtra = [roteiro, gravacao, edicao, extra, revisao, entregue];

  it("sem escolha: etapas que valem para todos (sem as extras)", () => {
    expect(videoStageList(withExtra).map((item) => item.id)).toEqual(["s0", "s1", "s2", "s3", "s4"]);
  });

  it("com escolha: só as escolhidas, na ordem da área, sempre com a final", () => {
    expect(videoStageList(withExtra, ["s2", "x", "s0"]).map((item) => item.id)).toEqual(["s0", "s2", "x", "s4"]);
    // Ids que não existem mais caem no padrão.
    expect(videoStageList(withExtra, ["apagada"]).map((item) => item.id)).toEqual(["s0", "s1", "s2", "s3", "s4"]);
  });
});

describe("etapas da área: onde o cartão aparece", () => {
  it("etapa automática: concluído, etapa do projeto ligada, sinal antigo ou a anterior mais próxima", () => {
    expect(autoStageId(stages, { legacyStep: 0, done: true })).toBe("s4");
    expect(autoStageId(stages, { legacyStep: 4 })).toBe("s4");
    expect(autoStageId(stages, { legacyStep: 2 })).toBe("s2");
    const mapped = stages.map((item) => (item.id === "s3" ? { ...item, phaseName: "Aprovação do cliente" } : item));
    expect(autoStageId(mapped, { legacyStep: 0, phaseName: "aprovacao  do CLIENTE" })).toBe("s3");
    // Vídeo sem Gravação: passo 1 fica no Roteiro.
    expect(autoStageId([roteiro, edicao, entregue], { legacyStep: 1 })).toBe("s0");
    // Etapas sem tipo: começa na primeira.
    const custom = withIds(STAGE_PRESETS[1]!.stages, "c");
    expect(autoStageId(custom, { legacyStep: 0 })).toBe("c0");
  });

  it("colocação manual vale até a etapa automática mudar", () => {
    expect(displayStageId(stages, "s2", { stageId: "s0", autoStageId: "s2" })).toBe("s0");
    expect(displayStageId(stages, "s3", { stageId: "s0", autoStageId: "s2" })).toBe("s3");
    expect(displayStageId(stages, "s2", { stageId: "apagada", autoStageId: "s2" })).toBe("s2");
    expect(displayStageId(stages, "s2", null)).toBe("s2");
  });
});

describe("etapas da área: decisões do cliente", () => {
  it("aprovado → próxima etapa; ajustes → etapa anterior", () => {
    expect(decisionTarget(stages, "s3", "approve")).toBe("s4");
    expect(decisionTarget(stages, "s3", "changes")).toBe("s2");
    expect(decisionTarget(stages, "s0", "changes")).toBe("s0");
    expect(decisionTarget(stages, "s4", "approve")).toBe("s4");
    // Vídeo com etapas próprias anda dentro da lista dele.
    expect(decisionTarget([roteiro, revisao, entregue], "s0", "approve")).toBe("s3");
  });

  it("selo do cartão: aguardando ganha; senão vale a decisão mais recente", () => {
    expect(cardApprovalState([])).toBeNull();
    expect(cardApprovalState([{ state: scriptApprovalState("elaboracao") }])).toBeNull();
    expect(
      cardApprovalState([
        { state: "aprovado", at: "2026-12-10" },
        { state: deliveryApprovalState("revisar"), at: "2026-12-01" },
      ]),
    ).toBe("aguardando");
    expect(
      cardApprovalState([
        { state: scriptApprovalState("aprovado"), at: "2026-12-01" },
        { state: deliveryApprovalState("ajuste"), at: "2026-12-12" },
      ]),
    ).toBe("ajustes");
    expect(scriptApprovalState("alteracao")).toBe("ajustes");
    expect(deliveryApprovalState("aprovado")).toBe("aprovado");
  });

  it("só item aguardando aceita decisão e conta na aba Entregas", () => {
    expect(canDecideApproval("aguardando")).toBe(true);
    expect(canDecideApproval("aprovado")).toBe(false);
    expect(canDecideApproval("ajustes")).toBe(false);
    expect(attentionCounts([{ kind: "approval", id: "1", title: "", subtitle: "", action: "" }])).toMatchObject({ total: 1, entregas: 1 });
  });
});
