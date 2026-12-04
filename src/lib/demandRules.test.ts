import { describe, expect, it } from "vitest";
import { extractDemandsLocal, fold } from "./demandRules";

// 03/12/2026 é uma quinta-feira; 10h em Brasília.
const now = new Date("2026-12-03T13:00:00Z");
const people = ["Ana Souza", "Bruno Lima", "Marina Costa", "João Pedro Alves"];
const run = (content: string) => extractDemandsLocal({ content, people, now });
const brief = (content: string) => run(content).map(({ title, responsible, dueDate, priority, confidence }) => ({ title, responsible, dueDate, priority, confidence }));

describe("demandas da ata: leitura local (sem IA)", () => {
  it("ata completa: compromissos no texto, seção Próximos passos e decisões ignoradas", () => {
    const ata = [
      "# Reunião de pauta — cliente Aurora",
      "Participantes: Ana, Bruno, Marina",
      "",
      "Discutimos o cronograma da campanha. O cliente gostou do primeiro corte e pediu mais cenas externas.",
      "A Ana vai enviar o roteiro revisado até sexta. Bruno ficou de orçar a locação do drone.",
      "",
      "## Decisões",
      "- Gravação externa no Parque Ibirapuera",
      "- Trilha fica a mesma",
      "",
      "## Próximos passos",
      "- Agendar a diária de gravação com o cliente (Marina) até 10/12",
      "- Bruno: revisar o orçamento de pós — urgente",
      "- Contratar maquiadora, se possível",
      "- Ajuste de cor aprovado pelo cliente",
    ].join("\n");
    expect(brief(ata)).toEqual([
      { title: "Enviar o roteiro revisado", responsible: "Ana Souza", dueDate: "2026-12-04", priority: "alta", confidence: "media" },
      { title: "Orçar a locação do drone", responsible: "Bruno Lima", dueDate: "", priority: "media", confidence: "media" },
      { title: "Agendar a diária de gravação com o cliente", responsible: "Marina Costa", dueDate: "2026-12-10", priority: "media", confidence: "alta" },
      { title: "Revisar o orçamento de pós", responsible: "Bruno Lima", dueDate: "", priority: "alta", confidence: "alta" },
      { title: "Contratar maquiadora", responsible: "", dueDate: "", priority: "baixa", confidence: "alta" },
    ]);
    expect(run(ata)[0].context).toBe("A Ana vai enviar o roteiro revisado até sexta.");
  });

  it("checklist: abertos viram demanda, marcados como feitos não; @menção, resp.: e datas", () => {
    const ata = [
      "- [ ] Enviar proposta comercial @ana amanhã",
      "- [x] Mandar contrato assinado",
      "- [ ] Gravar depoimento do CEO na próxima semana !!",
      "☐ Publicar teaser no Instagram dia 20",
      "- [ ] Revisar legendas (resp.: João Pedro) até 15 de dezembro",
      "[ ] Checar backup do HD",
    ].join("\n");
    expect(brief(ata)).toEqual([
      { title: "Enviar proposta comercial", responsible: "Ana Souza", dueDate: "2026-12-04", priority: "alta", confidence: "alta" },
      { title: "Gravar depoimento do CEO", responsible: "", dueDate: "2026-12-07", priority: "alta", confidence: "alta" },
      { title: "Publicar teaser no Instagram", responsible: "", dueDate: "2026-12-20", priority: "media", confidence: "alta" },
      { title: "Revisar legendas", responsible: "João Pedro Alves", dueDate: "2026-12-15", priority: "media", confidence: "alta" },
      { title: "Checar backup do HD", responsible: "", dueDate: "", priority: "media", confidence: "alta" },
    ]);
  });

  it("checklist do editor em HTML (tiptap)", () => {
    const html =
      '<ul data-type="taskList"><li data-checked="false" data-type="taskItem"><p>Enviar o corte final pro cliente</p></li>' +
      '<li data-checked="true" data-type="taskItem"><p>Fazer backup</p></li></ul><p>Precisamos agendar a reunião de aprovação até quarta.</p>';
    expect(brief(html)).toEqual([
      { title: "Enviar o corte final pro cliente", responsible: "", dueDate: "", priority: "media", confidence: "alta" },
      { title: "Agendar a reunião de aprovação", responsible: "", dueDate: "2026-12-09", priority: "media", confidence: "media" },
    ]);
  });

  it("marcadores (Ação:, TODO, Pendente:) e lista numerada com verbo", () => {
    const ata = [
      "Ação: ligar para a produtora de elenco",
      "TODO definir paleta de cores com a Marina",
      "Pendente: aprovação do figurino pelo cliente",
      "1. Editar o vídeo institucional até o fim do mês",
      "2. Organizar arquivos no drive quando der",
      "3. Ajustes finos de som foram feitos",
    ].join("\n");
    expect(brief(ata)).toEqual([
      { title: "Ligar para a produtora de elenco", responsible: "", dueDate: "", priority: "media", confidence: "alta" },
      { title: "Definir paleta de cores", responsible: "Marina Costa", dueDate: "", priority: "media", confidence: "alta" },
      { title: "Aprovação do figurino pelo cliente", responsible: "", dueDate: "", priority: "media", confidence: "alta" },
      { title: "Editar o vídeo institucional", responsible: "", dueDate: "2026-12-31", priority: "media", confidence: "media" },
      { title: "Organizar arquivos no drive", responsible: "", dueDate: "", priority: "baixa", confidence: "media" },
    ]);
  });

  it("blocos por pessoa ('Ana:' sozinho na linha) e dia da semana sem preposição", () => {
    const ata = ["Ana:", "- enviar briefing", "- revisar roteiro segunda-feira", "Bruno:", "- comprar HD externo terça"].join("\n");
    expect(brief(ata)).toEqual([
      { title: "Enviar briefing", responsible: "Ana Souza", dueDate: "", priority: "media", confidence: "media" },
      { title: "Revisar roteiro", responsible: "Ana Souza", dueDate: "2026-12-07", priority: "media", confidence: "media" },
      { title: "Comprar HD externo", responsible: "Bruno Lima", dueDate: "2026-12-08", priority: "media", confidence: "media" },
    ]);
  });

  it("texto corrido sem sinal de ação (e negações) não vira demanda", () => {
    const ata = [
      "Hoje a reunião foi ótima, conversamos sobre o mercado e as tendências de vídeo curto.",
      "O cliente comentou que o último projeto teve bom resultado.",
      "Fazer vídeo vertical é a tendência do ano.",
      "Ninguém vai enviar nada por enquanto e não vamos contratar ninguém agora.",
      "- Orçamento aprovado",
      "- Segunda versão do logo ficou boa",
    ].join("\n");
    expect(run(ata)).toEqual([]);
  });

  it("junta demandas repetidas, ficando com a mais explícita", () => {
    const ata = ["A Marina vai revisar o roteiro do episódio 2.", "", "Próximos passos:", "- Revisar o roteiro do episódio 2 até 05/12"].join("\n");
    expect(brief(ata)).toEqual([{ title: "Revisar o roteiro do episódio 2", responsible: "Marina Costa", dueDate: "2026-12-05", priority: "media", confidence: "alta" }]);
  });

  it("resolve datas relativas a hoje (Brasília)", () => {
    const due = (text: string) => run(`- Enviar o arquivo ${text}`)[0]?.dueDate;
    expect(due("hoje")).toBe("2026-12-03");
    expect(due("depois de amanhã")).toBe("2026-12-05");
    expect(due("até sexta-feira")).toBe("2026-12-04");
    expect(due("na quinta que vem")).toBe("2026-12-10");
    expect(due("até o dia 2")).toBe("2027-01-02");
    expect(due("até 10/01")).toBe("2027-01-10");
    expect(due("até 15/12/2026")).toBe("2026-12-15");
    expect(due("até 31/02")).toBe("");
    expect(due("até o fim da semana")).toBe("2026-12-04");
    expect(due("em 10 dias")).toBe("2026-12-13");
    // 23h de quarta em Brasília já é quinta em UTC: "amanhã" continua sendo quinta.
    expect(extractDemandsLocal({ content: "- Enviar o arquivo amanhã", people, now: new Date("2026-12-03T02:00:00Z") })[0].dueDate).toBe("2026-12-03");
  });

  it("nome fora da equipe fica como citado; título longo é cortado", () => {
    const [demand] = run("- [ ] Enviar a proposta @carla.mendes");
    expect(demand.responsible).toBe("Carla Mendes");
    const [long] = run(`- [ ] Revisar ${"cena muito longa ".repeat(20)}`);
    expect(long.title.length).toBeLessThanOrEqual(120);
    expect(long.title.endsWith("…")).toBe(true);
  });

  it("fold mantém o comprimento do texto", () => {
    const text = "Ação: orçar câmera — João ☐ ✅";
    expect(fold(text)).toHaveLength(text.length);
    expect(fold("ÉÇÃO")).toBe("ecao");
  });
});
