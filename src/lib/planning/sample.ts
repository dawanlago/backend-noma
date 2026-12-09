import { allMonths, emptyInputs, type CostItem, type Collaborator, type PlanInputs } from "./calc";

/*
 * Dados de exemplo do template ("PRODUTORA EXEMPLO") usados no teste de aceitação.
 * Não vão para a produção: a página nasce vazia.
 *
 * Reconstrução a partir dos documentos (a planilha não veio junto):
 *  - Realista 40 × R$ 15.000; Pessimista 32; Otimista 48. Simples Nacional 10,56%; custo variável 35%.
 *  - A "comissão de 1% da receita líquida" do protótipo é a verba extra de 1% (grupo Extras) da especificação:
 *    com ela a margem de contribuição fica em 65% da receita líquida (348.816), como no teste.
 *  - Despesas fixas sem a verba = R$ 246.860/ano (despesas do ano 252.226,40 − 1% de 536.640).
 *  - Dívidas 12 × R$ 500; distribuição 50%; caixa inicial R$ 25.000; efeito do prazo −R$ 16.000 (protótipo).
 * A divisão das despesas por item abaixo é ilustrativa; só o total importa para o teste.
 */

const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[^\w]+/g, "-")
    .toLowerCase();
const item = (name: string, qty: number, unit: number): CostItem => ({ id: slug(name), name, qty, unit, months: allMonths() });

const person = (id: string, name: string, role: string, current: number, extra: Partial<Collaborator> = {}): Collaborator => ({
  id,
  name,
  role,
  currentFixed: current,
  adjustment: "mantido",
  adjustmentPct: null,
  plannedFixed: null,
  commission: "none",
  commissionPct: null,
  dailyRate: null,
  dailies: { pessimista: null, realista: null, otimista: null },
  months: allMonths(),
  fields: [],
  notes: "",
  ...extra,
});

export function sampleInputs(): PlanInputs {
  const base = emptyInputs();
  return {
    ...base,
    scenario: "realista",
    scenarios: {
      pessimista: { projects: 32, ticket: 15000 },
      realista: { projects: 40, ticket: 15000 },
      otimista: { projects: 48, ticket: 15000 },
    },
    quarterSplit: [22, 24, 26, 28],
    taxes: { ...base.taxes, regime: "simples", simplesRate: 10.56 },
    variable: { ...base.variable, costPct: 35 },
    fixed: {
      partners: [item("Contabilidade", 12, 800), item("Mentoria e cursos", 12, 500)],
      structure: [item("Escritório", 12, 1500), item("Internet e energia", 12, 300), item("Tarifas bancárias", 12, 150)],
      subscriptions: [item("Assinaturas e ferramentas", 12, 1200)],
      media: [item("Anúncios Meta e Google", 12, 1000)],
      extras: [item("Camisetas e uniforme", 1, 1460)],
      proLabore: [item("Pró-labore sócia", 12, 4300)],
    },
    extraBudgetPct: 1,
    debts: [item("Pronampe", 12, 500)],
    profitDistributionPct: 50,
    cash: { initial: 25000, receivableJan1: 40000, avgReceivableDays: 30, termEffect: -16000 },
    collaborators: [
      person("coord", "Coordenação de produção", "Coordenação de produção", 3300, { adjustment: "valor", plannedFixed: 3500 }),
      person("editor", "Edição de vídeo", "Editor de vídeo", 4000, {
        dailyRate: 300,
        dailies: { pessimista: 8, realista: 12, otimista: 16 },
      }),
      person("social", "Social media", "Social media", 2000),
      person("vendas", "Vendas meio período", "Vendas", 1200, { commission: "sales_net", commissionPct: 1 }),
      person("film", "Filmmaker", "Filmmaker", 0, {
        adjustment: "novo",
        plannedFixed: null,
        months: allMonths().map((_, index) => index >= 5),
      }),
    ],
    setupDone: true,
  };
}
