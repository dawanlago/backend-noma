import { describe, expect, it } from "vitest";
import { Types } from "mongoose";
import {
  attentionCounts,
  canApproveScript,
  canRequestDeliveryChanges,
  canRequestScriptChange,
  clientCanToggleTask,
  deliveryOpen,
  formatTimecode,
  isAreaToken,
  meetingPendingForClient,
  meetingTaskDone,
  newAreaToken,
  phaseStep,
  recordingState,
  sortScripts,
  validChangeRequest,
  validRescheduleRequest,
  validTimecodeComment,
  videoProgress,
} from "./clientArea";
import { recordingScripts } from "./clientAreaData";

describe("área do cliente: link", () => {
  it("gera tokens longos e únicos no formato aceito", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => newAreaToken()));
    expect(tokens.size).toBe(100);
    for (const token of tokens) {
      expect(token).toHaveLength(32);
      expect(isAreaToken(token)).toBe(true);
    }
  });

  it("recusa tokens fora do formato (inclusive objetos de consulta)", () => {
    expect(isAreaToken("curto")).toBe(false);
    expect(isAreaToken({ $ne: null })).toBe(false);
    expect(isAreaToken("a".repeat(65))).toBe(false);
    expect(isAreaToken("../../etc/passwd-aaaaaaaaaaaaaaaaaa")).toBe(false);
  });
});

describe("área do cliente: roteiros", () => {
  it("só aprova roteiro enviado; em elaboração não", () => {
    expect(canApproveScript("aguardando")).toBe(true);
    expect(canApproveScript("elaboracao")).toBe(false);
    expect(canApproveScript("aprovado")).toBe(false);
    expect(canApproveScript("alteracao")).toBe(false);
  });

  it("pedido de alteração exige texto e só vale em roteiro enviado", () => {
    expect(validChangeRequest("gancho", "   ")).toBeNull();
    expect(validChangeRequest("gancho", "Trocar a abertura")).toEqual({ part: "gancho", text: "Trocar a abertura" });
    expect(validChangeRequest("inventada", "x")).toEqual({ part: "geral", text: "x" });
    expect(canRequestScriptChange("aguardando")).toBe(true);
    expect(canRequestScriptChange("alteracao")).toBe(true);
    expect(canRequestScriptChange("elaboracao")).toBe(false);
    expect(canRequestScriptChange("aprovado")).toBe(false);
  });

  it("lista na ordem Aguardando, Alteração, Em elaboração, Aprovado", () => {
    const sorted = sortScripts([
      { status: "aprovado" as const },
      { status: "elaboracao" as const },
      { status: "aguardando" as const },
      { status: "alteracao" as const },
    ]);
    expect(sorted.map((item) => item.status)).toEqual(["aguardando", "alteracao", "elaboracao", "aprovado"]);
  });
});

describe("área do cliente: gravações", () => {
  const approved = { id: "1", code: "P01", title: "A", status: "aprovado" as const };
  const waiting = { id: "2", code: "P02", title: "B", status: "aguardando" as const };

  it("só confirma quando todos os roteiros do dia estão aprovados", () => {
    const blocked = recordingState("agendada", [approved, waiting]);
    expect(blocked.canConfirm).toBe(false);
    expect(blocked.displayStatus).toBe("aguardando_roteiros");
    expect(blocked.pendingScripts.map((script) => script.code)).toEqual(["P02"]);

    const ok = recordingState("agendada", [approved]);
    expect(ok.canConfirm).toBe(true);
    expect(ok.displayStatus).toBe("agendada");
    expect(recordingState("remarcada", []).canConfirm).toBe(true);
  });

  it("confirmar aparece só em agendada ou remarcada", () => {
    for (const status of ["confirmada", "remarcacao_pedida", "realizada"] as const) {
      expect(recordingState(status, [approved]).canConfirm).toBe(false);
    }
    expect(recordingState("realizada", []).canReschedule).toBe(false);
    expect(recordingState("confirmada", []).canReschedule).toBe(true);
  });

  it("roteiros do dia: os ligados direto e os das demandas gravadas", () => {
    const taskId = new Types.ObjectId();
    const direct = { _id: new Types.ObjectId(), taskId: undefined };
    const byTask = { _id: new Types.ObjectId(), taskId };
    const other = { _id: new Types.ObjectId(), taskId: new Types.ObjectId() };
    const result = recordingScripts({ scriptIds: [direct._id], taskIds: [taskId] }, [direct, byTask, other] as never);
    expect(result).toHaveLength(2);
    expect(result).not.toContain(other);
  });

  it("pedido de remarcação exige data futura; horário e motivo opcionais", () => {
    expect(validRescheduleRequest({}, "2026-12-11")).toBe("Escolha a nova data.");
    expect(validRescheduleRequest({ date: "2026-12-01" }, "2026-12-11")).toBe("Escolha uma data a partir de hoje.");
    expect(validRescheduleRequest({ date: "2026-12-20", time: "9h" }, "2026-12-11")).toBe("Horário inválido.");
    expect(validRescheduleRequest({ date: "2026-12-20", time: "09:30", reason: " viagem " }, "2026-12-11")).toEqual({ date: "2026-12-20", time: "09:30", reason: "viagem" });
  });
});

describe("área do cliente: entregas", () => {
  it("enviar ajustes exige ao menos um comentário", () => {
    expect(canRequestDeliveryChanges({ status: "revisar", comments: [] })).toBe(false);
    expect(canRequestDeliveryChanges({ status: "revisar", comments: [{}] })).toBe(true);
  });

  it("trava comentários depois de aprovado ou em ajuste", () => {
    expect(deliveryOpen("revisar")).toBe(true);
    expect(deliveryOpen("ajuste")).toBe(false);
    expect(deliveryOpen("aprovado")).toBe(false);
    expect(canRequestDeliveryChanges({ status: "ajuste", comments: [{}] })).toBe(false);
  });

  it("comentário precisa de texto e momento válidos", () => {
    expect(validTimecodeComment(12.34, "Cortar aqui")).toEqual({ seconds: 12.3, text: "Cortar aqui" });
    expect(validTimecodeComment(-1, "x")).toBeNull();
    expect(validTimecodeComment("abc", "x")).toBeNull();
    expect(validTimecodeComment(10, "  ")).toBeNull();
    expect(formatTimecode(75)).toBe("1:15");
    expect(formatTimecode(3725)).toBe("1:02:05");
  });
});

describe("área do cliente: atas", () => {
  it("cliente só marca tarefas manuais dele", () => {
    expect(clientCanToggleTask({ owner: "clinica", kind: "manual", done: false })).toBe(true);
    expect(clientCanToggleTask({ owner: "noma", kind: "manual", done: false })).toBe(false);
    expect(clientCanToggleTask({ owner: "clinica", kind: "aprovar_roteiros", done: false })).toBe(false);
  });

  it("'Aprovar roteiros' se marca sozinha quando não há roteiro esperando", () => {
    const task = { owner: "clinica" as const, kind: "aprovar_roteiros" as const, done: false };
    expect(meetingTaskDone(task, 2)).toBe(false);
    expect(meetingTaskDone(task, 0)).toBe(true);
  });

  it("ata nova ou com tarefa do cliente pendente conta como atenção", () => {
    const tasks = [
      { owner: "clinica" as const, kind: "manual" as const, done: false },
      { owner: "noma" as const, kind: "manual" as const, done: false },
    ];
    expect(meetingPendingForClient({ published: false, tasks }, 0)).toBe(0);
    expect(meetingPendingForClient({ published: true, tasks }, 0)).toBe(2);
    expect(meetingPendingForClient({ published: true, acknowledgedAt: new Date(), tasks }, 0)).toBe(1);
    expect(meetingPendingForClient({ published: true, acknowledgedAt: new Date(), tasks: [{ ...tasks[0], done: true }] }, 0)).toBe(0);
  });
});

describe("área do cliente: vídeos", () => {
  it("lê a etapa pelo nome da etapa do projeto", () => {
    expect(phaseStep("Roteiro")).toBe(0);
    expect(phaseStep("Gravação")).toBe(1);
    expect(phaseStep("Edição")).toBe(2);
    expect(phaseStep("Revisão do cliente")).toBe(3);
    expect(phaseStep("Entregue")).toBe(4);
    expect(phaseStep("Outra coisa")).toBe(-1);
  });

  it("define etapa e quem está com a vez", () => {
    expect(videoProgress({ scriptStatus: "aguardando" })).toMatchObject({ step: 0, turn: "cliente" });
    expect(videoProgress({ scriptStatus: "elaboracao" })).toMatchObject({ step: 0, turn: "noma" });
    expect(videoProgress({ scriptStatus: "aprovado", recordingStatus: "agendada", recordingCanConfirm: true })).toMatchObject({ step: 1, turn: "cliente" });
    expect(videoProgress({ recordingStatus: "realizada" })).toMatchObject({ step: 2, turn: "noma" });
    expect(videoProgress({ deliveryStatus: "revisar" })).toMatchObject({ step: 3, turn: "cliente" });
    expect(videoProgress({ deliveryStatus: "ajuste", phaseName: "Revisão" })).toMatchObject({ step: 2, turn: "noma" });
    expect(videoProgress({ deliveryStatus: "aprovado" })).toMatchObject({ step: 4, turn: "concluido" });
    expect(videoProgress({ phaseName: "Edição" })).toMatchObject({ step: 2 });
    expect(videoProgress({ deliveryStatus: "revisar", phaseName: "Entregue" })).toMatchObject({ step: 3, turn: "cliente" });
  });

  it("conta a atenção por aba", () => {
    const counts = attentionCounts([
      { kind: "script", id: "1", title: "", subtitle: "", action: "" },
      { kind: "script", id: "2", title: "", subtitle: "", action: "" },
      { kind: "delivery", id: "3", title: "", subtitle: "", action: "" },
    ]);
    expect(counts).toEqual({ total: 3, roteiros: 2, gravacoes: 0, reunioes: 0, entregas: 1 });
  });
});
