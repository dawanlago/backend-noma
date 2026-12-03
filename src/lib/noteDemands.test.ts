import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const aiClient = vi.fn();
vi.mock("./ai", () => ({ FALLBACK_MODELS: ["claude-opus-5-5"], aiClient }));

const { DemandsFailedError, DemandsUnavailableError, extractDemands, matchUser, normalizeDemands, noteToPlainText, taskNotes, todayLabel } = await import(
  "./noteDemands"
);

const reply = (payload: unknown, stop_reason = "end_turn") => ({ stop_reason, content: [{ type: "text", text: JSON.stringify(payload) }] });
// 03/12/2026 é uma quinta-feira; 10h em Brasília.
const now = new Date("2026-12-03T13:00:00Z");
const input = { title: "Reunião de pauta", content: "Ana vai **enviar o roteiro** até sexta.\n\n<p>Bruno revisa o orçamento.</p>", companyName: "Noma", people: ["Ana Souza", "Bruno Lima"], now };

describe("demandas da ata: extração com o Claude", () => {
  beforeEach(() => {
    create.mockReset();
    aiClient.mockReset();
    aiClient.mockResolvedValue({ client: { beta: { messages: { create } } }, model: "claude-opus-5-5", bookingPrompt: "" });
  });

  it("sem chave da Anthropic, avisa onde configurar", async () => {
    aiClient.mockResolvedValueOnce(null);
    await expect(extractDemands(input)).rejects.toBeInstanceOf(DemandsUnavailableError);
    expect(create).not.toHaveBeenCalled();
  });

  it("pede saída estruturada com a data de hoje e a equipe, e normaliza a resposta", async () => {
    create.mockResolvedValueOnce(
      reply({
        demandas: [
          { titulo: "Enviar o roteiro", contexto: "Ana vai enviar o roteiro até sexta.", responsavel: "Ana Souza", prazo: "2026-12-04", prioridade: "alta", confianca: "alta" },
          { titulo: "Revisar orçamento", contexto: "Bruno revisa o orçamento.", responsavel: "Bruno Lima", prazo: "sexta", prioridade: "Média", confianca: "x" },
          { titulo: "  ", contexto: "", responsavel: "", prazo: "", prioridade: "baixa", confianca: "baixa" },
        ],
      }),
    );
    const demands = await extractDemands(input);
    expect(demands).toEqual([
      { title: "Enviar o roteiro", context: "Ana vai enviar o roteiro até sexta.", responsible: "Ana Souza", dueDate: "2026-12-04", priority: "alta", confidence: "alta" },
      // Prazo fora do formato vira vazio; "Média" vira "media"; confiança desconhecida vira "media".
      { title: "Revisar orçamento", context: "Bruno revisa o orçamento.", responsible: "Bruno Lima", dueDate: "", priority: "media", confidence: "media" },
    ]);

    const [params, options] = create.mock.calls[0];
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.output_config.format.schema.required).toEqual(["demandas"]);
    expect(params.tool_choice).toBeUndefined();
    expect(params.fallbacks).toBe("default");
    expect(options).toMatchObject({ timeout: 120_000 });
    const message = params.messages[0].content as string;
    expect(message).toContain("Hoje é quinta-feira, 03/12/2026 (2026-12-03).");
    expect(message).toContain("Equipe: Ana Souza, Bruno Lima.");
    // HTML do editor sai; o texto fica.
    expect(message).toContain("Bruno revisa o orçamento.");
    expect(message).not.toContain("<p>");
    expect(params.system).toContain("Não invente demandas");
  });

  it("lista vazia quando a ata não tem demandas", async () => {
    create.mockResolvedValueOnce(reply({ demandas: [] }));
    await expect(extractDemands(input)).resolves.toEqual([]);
  });

  it("recusa, resposta cortada ou JSON inválido viram erro amigável", async () => {
    create.mockResolvedValueOnce({ stop_reason: "refusal", content: [] });
    await expect(extractDemands(input)).rejects.toBeInstanceOf(DemandsFailedError);
    create.mockResolvedValueOnce({ stop_reason: "max_tokens", content: [{ type: "text", text: '{"demandas": [' }] });
    await expect(extractDemands(input)).rejects.toBeInstanceOf(DemandsFailedError);
    create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "não é json" }] });
    await expect(extractDemands(input)).rejects.toThrow("Não foi possível ler a resposta do Claude");
  });

  it("erros da API (ex.: chave inválida) sobem para o controller tratar", async () => {
    const error = new Error("401");
    create.mockRejectedValueOnce(error);
    await expect(extractDemands(input)).rejects.toBe(error);
  });
});

describe("demandas da ata: utilitários", () => {
  const users = [
    { _id: "1", name: "Ana Souza" },
    { _id: "2", name: "Ana Paula Ribeiro" },
    { _id: "3", name: "Bruno Lima" },
    { _id: "4", name: "Cíntia Melo" },
  ];

  it("acha o usuário pelo nome citado, sem chutar quando é ambíguo", () => {
    expect(matchUser("Ana Souza", users)?._id).toBe("1");
    expect(matchUser("bruno", users)?._id).toBe("3");
    expect(matchUser("Cintia", users)?._id).toBe("4");
    expect(matchUser("Ana", users)).toBeUndefined();
    expect(matchUser("Carlos", users)).toBeUndefined();
    expect(matchUser("", users)).toBeUndefined();
  });

  it("descarta respostas fora do formato", () => {
    expect(normalizeDemands(null)).toEqual([]);
    expect(normalizeDemands({ demandas: "x" })).toEqual([]);
    expect(normalizeDemands({ demandas: [{ titulo: "Ligar", prazo: "2026-02-30x" }] })).toEqual([
      { title: "Ligar", context: "", responsible: "", dueDate: "", priority: "media", confidence: "media" },
    ]);
  });

  it("limpa HTML e imagens do texto", () => {
    expect(noteToPlainText("<h2>Pauta</h2><ul><li>Item&nbsp;1</li></ul>![foto](https://x/y.png)")).toBe("Pauta\nItem 1");
  });

  it("monta as notas da atividade com o caminho de volta para a anotação", () => {
    const notes = taskNotes({ context: "Ana envia sexta.", responsible: "Ana", priority: "media", noteTitle: "Reunião", noteId: "abc" });
    expect(notes).toContain('Trecho da ata: "Ana envia sexta."');
    expect(notes).toContain("Prioridade: média");
    expect(notes).toContain('/anotacoes?nota=abc');
  });

  it("data de hoje no fuso de São Paulo", () => {
    // 02h UTC de 04/12 ainda é 03/12 em Brasília.
    expect(todayLabel(new Date("2026-12-04T02:00:00Z"))).toBe("quinta-feira, 03/12/2026 (2026-12-03)");
  });
});
