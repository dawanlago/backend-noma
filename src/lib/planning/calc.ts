/*
 * Planejamento Estratégico: motor de cálculo (puro, sem dependências).
 *
 * FONTE ÚNICA: backend-noma/src/lib/planning/calc.ts. O frontend usa uma cópia idêntica
 * (frontend-noma/src/lib/planning/calc.ts) para o cálculo ao vivo enquanto a pessoa digita;
 * o teste calc.sync.test.ts falha se as duas cópias divergirem. Edite aqui e copie para lá.
 *
 * Regras (especificação, seção 7; nas dúvidas a planilha do template prevalece):
 *  - Receita bruta do ano = projetos × ticket do cenário ativo; por trimestre = ano × % do trimestre;
 *    por mês = trimestre ÷ 3.
 *  - Impostos conforme o regime; receita líquida = bruta − impostos.
 *  - Custo variável = % × receita líquida, menos desconto à vista (tesouraria) e economia da produção executiva.
 *  - Comissões: vendas (% da receita líquida vendida), tesouraria (% do desconto), produção executiva (% da economia).
 *  - Margem de contribuição = receita líquida − custo variável − comissões.
 *  - Despesas fixas = parceiros + custos fixos + equipe (colaboradores) + assinaturas + mídia + extras
 *    (inclui a verba extra de X% da receita líquida) + pró-labore.
 *  - EBITDA = margem − despesas fixas; lucro líquido = EBITDA − dívidas.
 *  - Distribuição = % × lucro líquido; caixa = caixa inicial + lucro retido − investimentos ± efeito do prazo, mês a mês.
 *  - Ponto de equilíbrio (projetos) = despesas fixas do ano (sem dívidas, por padrão) ÷ margem por projeto.
 */

export type Num = number | null;

export const SCENARIOS = ["pessimista", "realista", "otimista"] as const;
export type ScenarioKey = (typeof SCENARIOS)[number];
export const SCENARIO_LABELS: Record<ScenarioKey, string> = {
  pessimista: "Pessimista",
  realista: "Realista",
  otimista: "Otimista",
};

export const TAX_REGIMES = ["mei", "simples", "simples_hibrido", "presumido", "real"] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];
export const TAX_REGIME_LABELS: Record<TaxRegime, string> = {
  mei: "MEI",
  simples: "Simples Nacional",
  simples_hibrido: "Simples híbrido",
  presumido: "Lucro Presumido",
  real: "Lucro Real",
};

export const MONTH_LABELS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
export const MONTH_NAMES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

/** Item de custo: quantidade × valor unitário = total, dividido igualmente pelos meses marcados. */
export interface CostItem {
  id: string;
  name: string;
  qty: Num;
  unit: Num;
  /** 12 marcadores (jan..dez): meses em que o custo acontece. Todos marcados = "todos os meses". */
  months: boolean[];
}

export const FIXED_GROUPS = ["partners", "structure", "subscriptions", "media", "extras", "proLabore"] as const;
export type FixedGroup = (typeof FIXED_GROUPS)[number];
export const FIXED_GROUP_LABELS: Record<FixedGroup | "team", string> = {
  partners: "Parceiros externos",
  structure: "Custos fixos",
  team: "Equipe fixa",
  subscriptions: "Assinaturas",
  media: "Mídia",
  extras: "Extras",
  proLabore: "Pró-labore",
};

/** Compra à vista paga num mês (entra no caixa do mês, não no resultado). */
export interface Investment {
  id: string;
  name: string;
  value: Num;
  /** 1..12 */
  month: number;
}

export type AdjustmentKind = "mantido" | "percentual" | "valor" | "novo";
export const ADJUSTMENT_LABELS: Record<AdjustmentKind, string> = {
  mantido: "Mantido",
  percentual: "Reajuste de X%",
  valor: "Novo valor (digitado)",
  novo: "Contratação nova",
};
export type CommissionKind = "none" | "sales_gross" | "sales_net" | "treasury" | "exec";
export const COMMISSION_LABELS: Record<CommissionKind, string> = {
  none: "Sem comissão",
  sales_gross: "Vendas (% do faturamento)",
  sales_net: "Vendas (% da receita líquida)",
  treasury: "Tesouraria (% do desconto à vista)",
  exec: "Produção executiva (% da economia)",
};

export interface Collaborator {
  id: string;
  name: string;
  role: string;
  /** Fixo mensal hoje (ano anterior: "de onde partimos"). */
  currentFixed: Num;
  adjustment: AdjustmentKind;
  adjustmentPct: Num;
  /** Fixo mensal planejado quando o reajuste é "valor" ou "novo". */
  plannedFixed: Num;
  commission: CommissionKind;
  commissionPct: Num;
  /** Cachê por diária e diárias por mês em cada cenário (já estão no custo variável: não somam na despesa fixa). */
  dailyRate: Num;
  dailies: Record<ScenarioKey, Num>;
  /** Meses de atuação (contratação planejada: a partir do mês de entrada). */
  months: boolean[];
  fields: { label: string; value: string }[];
  notes: string;
}

/** Campos do Realizado que a pessoa digita (cada um pode ficar vazio = não informado). */
export const ACTUAL_FIELDS = [
  { key: "projects", label: "Projetos fechados", unit: "int" },
  { key: "gross", label: "Receita bruta", unit: "currency" },
  { key: "taxes", label: "Impostos", unit: "currency" },
  { key: "variableCost", label: "Custo variável dos projetos (já com as economias)", unit: "currency" },
  { key: "treasurySaving", label: "Economia da tesouraria", unit: "currency" },
  { key: "execSaving", label: "Economia da produção executiva", unit: "currency" },
  { key: "commissions", label: "Comissões", unit: "currency" },
  { key: "partners", label: "Parceiros externos", unit: "currency" },
  { key: "structure", label: "Estrutura (escritório e banco)", unit: "currency" },
  { key: "team", label: "Equipe fixa", unit: "currency" },
  { key: "subscriptions", label: "Assinaturas", unit: "currency" },
  { key: "mediaExtras", label: "Mídia e extras", unit: "currency" },
  { key: "proLabore", label: "Pró-labore", unit: "currency" },
  { key: "debts", label: "Dívidas", unit: "currency" },
  { key: "distribution", label: "Distribuição de lucros aos sócios", unit: "currency" },
  { key: "cash", label: "Caixa no banco (fim do mês)", unit: "currency" },
] as const;
export type ActualKey = (typeof ACTUAL_FIELDS)[number]["key"];
export type MonthActual = Record<ActualKey, Num>;

/** Linhas das grades Projetado / Realizado (mesma ordem da planilha). */
export const ROW_KEYS = [
  "projects",
  "gross",
  "taxes",
  "net",
  "variableCost",
  "treasurySaving",
  "execSaving",
  "commissions",
  "cm",
  "partners",
  "structure",
  "team",
  "subscriptions",
  "mediaExtras",
  "proLabore",
  "fixedTotal",
  "ebitda",
  "debts",
  "netProfit",
  "distribution",
  "cash",
  "ticket",
  "vcPct",
  "cmPct",
  "savingTotal",
] as const;
export type RowKey = (typeof ROW_KEYS)[number];
export type Row = Record<RowKey, Num>;

export type RowUnit = "int" | "currency" | "pct";
export const ROW_META: Record<RowKey, { label: string; unit: RowUnit; subtotal?: boolean; indicator?: boolean; computed?: boolean }> = {
  projects: { label: "Projetos fechados", unit: "int" },
  gross: { label: "Receita bruta", unit: "currency" },
  taxes: { label: "Impostos", unit: "currency" },
  net: { label: "RECEITA LÍQUIDA", unit: "currency", subtotal: true, computed: true },
  variableCost: { label: "Custo variável dos projetos (já com as economias)", unit: "currency" },
  treasurySaving: { label: "Economia da tesouraria", unit: "currency" },
  execSaving: { label: "Economia da produção executiva", unit: "currency" },
  commissions: { label: "Comissões", unit: "currency" },
  cm: { label: "MARGEM DE CONTRIBUIÇÃO", unit: "currency", subtotal: true, computed: true },
  partners: { label: "Parceiros externos", unit: "currency" },
  structure: { label: "Estrutura (escritório e banco)", unit: "currency" },
  team: { label: "Equipe fixa", unit: "currency" },
  subscriptions: { label: "Assinaturas", unit: "currency" },
  mediaExtras: { label: "Mídia e extras", unit: "currency" },
  proLabore: { label: "Pró-labore", unit: "currency" },
  fixedTotal: { label: "Total despesas fixas", unit: "currency", subtotal: true, computed: true },
  ebitda: { label: "EBITDA", unit: "currency", subtotal: true, computed: true },
  debts: { label: "Dívidas", unit: "currency" },
  netProfit: { label: "LUCRO LÍQUIDO", unit: "currency", subtotal: true, computed: true },
  distribution: { label: "Distribuição de lucros aos sócios", unit: "currency" },
  cash: { label: "CAIXA NO BANCO (fim do mês)", unit: "currency", subtotal: true },
  ticket: { label: "Ticket médio", unit: "currency", indicator: true, computed: true },
  vcPct: { label: "Custo variável (% da receita líquida)", unit: "pct", indicator: true, computed: true },
  cmPct: { label: "Margem de contribuição (% da receita líquida)", unit: "pct", indicator: true, computed: true },
  savingTotal: { label: "Saving total", unit: "currency", indicator: true, computed: true },
};

/* ------------------------------------------------------------------ OKRs */

export type KrCount = "ytd" | "month" | "avg";
export const KR_COUNT_LABELS: Record<KrCount, string> = { ytd: "Acumulado no ano", month: "Valor do mês", avg: "Média dos meses" };
export type KrType = "advance" | "maintain";
export const KR_TYPE_LABELS: Record<KrType, string> = { advance: "Avanço", maintain: "Manutenção" };
export type KrUnit = "number" | "currency" | "percent" | "score";

export type SourceKind = "flow" | "balance" | "ratio" | "manual";
export interface SourceInfo {
  label: string;
  kind: Exclude<SourceKind, "manual">;
  unit: KrUnit;
  /** 1 = mais é melhor; −1 = menos é melhor. */
  dir: 1 | -1;
  key?: RowKey;
  num?: RowKey;
  den?: RowKey;
  scale?: number;
}

export const KR_SOURCES = {
  projects: { label: "Projetos fechados", kind: "flow", unit: "number", dir: 1, key: "projects" },
  gross: { label: "Receita bruta", kind: "flow", unit: "currency", dir: 1, key: "gross" },
  taxes: { label: "Impostos", kind: "flow", unit: "currency", dir: -1, key: "taxes" },
  net: { label: "Receita líquida", kind: "flow", unit: "currency", dir: 1, key: "net" },
  variableCost: { label: "Custo variável", kind: "flow", unit: "currency", dir: -1, key: "variableCost" },
  treasurySaving: { label: "Economia da tesouraria", kind: "flow", unit: "currency", dir: 1, key: "treasurySaving" },
  execSaving: { label: "Economia da produção executiva", kind: "flow", unit: "currency", dir: 1, key: "execSaving" },
  savingTotal: { label: "Saving total", kind: "flow", unit: "currency", dir: 1, key: "savingTotal" },
  commissions: { label: "Comissões", kind: "flow", unit: "currency", dir: -1, key: "commissions" },
  cm: { label: "Margem de contribuição", kind: "flow", unit: "currency", dir: 1, key: "cm" },
  team: { label: "Equipe fixa", kind: "flow", unit: "currency", dir: -1, key: "team" },
  fixedTotal: { label: "Total despesas fixas", kind: "flow", unit: "currency", dir: -1, key: "fixedTotal" },
  ebitda: { label: "EBITDA", kind: "flow", unit: "currency", dir: 1, key: "ebitda" },
  netProfit: { label: "Lucro líquido", kind: "flow", unit: "currency", dir: 1, key: "netProfit" },
  distribution: { label: "Distribuição de lucros", kind: "flow", unit: "currency", dir: 1, key: "distribution" },
  cash: { label: "Caixa no banco", kind: "balance", unit: "currency", dir: 1, key: "cash" },
  ticket: { label: "Ticket médio", kind: "ratio", unit: "currency", dir: 1, num: "gross", den: "projects", scale: 1 },
  vcPct: { label: "Custo variável % da receita líquida", kind: "ratio", unit: "percent", dir: -1, num: "variableCost", den: "net", scale: 100 },
  cmPct: { label: "Margem de contribuição % da receita líquida", kind: "ratio", unit: "percent", dir: 1, num: "cm", den: "net", scale: 100 },
  savingPct: { label: "Saving % da receita líquida", kind: "ratio", unit: "percent", dir: 1, num: "savingTotal", den: "net", scale: 100 },
  ebitdaPct: { label: "EBITDA % da receita líquida", kind: "ratio", unit: "percent", dir: 1, num: "ebitda", den: "net", scale: 100 },
  netPctNet: { label: "Lucro líquido % da receita líquida", kind: "ratio", unit: "percent", dir: 1, num: "netProfit", den: "net", scale: 100 },
  netPctGross: { label: "Lucro líquido % da receita bruta", kind: "ratio", unit: "percent", dir: 1, num: "netProfit", den: "gross", scale: 100 },
} satisfies Record<string, SourceInfo>;
export type SourceKey = keyof typeof KR_SOURCES;
export const SOURCE_KIND_LABELS: Record<SourceKind, string> = { flow: "Fluxo", balance: "Saldo", ratio: "Razão", manual: "Manual" };

export interface KeyResult {
  id: string;
  title: string;
  owner: string;
  source: SourceKey | "manual";
  count: KrCount;
  type: KrType;
  unit: KrUnit;
  /** De onde partimos (vazio = ainda não se sabe; conta como 0). */
  start: Num;
  target: Num;
  /** Lançamentos mensais (só para fonte manual). */
  manual: Num[];
  /** Valor digitado por cima da fonte automática ("Digitar eu mesma"); null = automático. */
  override: Num;
}

export interface Objective {
  id: string;
  title: string;
  owner: string;
  krs: KeyResult[];
}

/* ------------------------------------------------------------------ Entradas do plano */

export interface TaxSettings {
  regime: TaxRegime;
  /** Simples Nacional: alíquota efetiva do Anexo III (% da receita bruta). */
  simplesRate: Num;
  /** MEI: DAS fixo mensal (R$). */
  meiMonthly: Num;
  /** Simples híbrido: DAS (%) + CBS por fora (%) − créditos de CBS (% da receita bruta). */
  hybridDasRate: Num;
  hybridCbsRate: Num;
  hybridCbsCreditRate: Num;
  /** Presumido e Real: tributos sobre o faturamento (%). */
  issRate: Num;
  pisRate: Num;
  cofinsRate: Num;
  /** Presumido: base de presunção (%), IRPJ (%), adicional (%) acima do limite mensal (R$), CSLL (%). */
  presumptionRate: Num;
  irpjRate: Num;
  irpjAdditionalRate: Num;
  irpjAdditionalThreshold: Num;
  csllRate: Num;
  /** Lucro Real: IRPJ + CSLL sobre o lucro (%). */
  realIncomeRate: Num;
}

export interface VariableSettings {
  /** Custo variável (% da receita líquida). */
  costPct: Num;
  /** Parte do custo negociada à vista (%) e desconto à vista conseguido (%). */
  cashPortionPct: Num;
  cashDiscountPct: Num;
  /** Economia da produção executiva (% do custo variável). */
  execSavingPct: Num;
  /** Comissão de vendas (% da receita líquida) sobre a parte vendida pela vendedora (%). */
  salesCommissionPct: Num;
  salesSharePct: Num;
  /** Comissão de tesouraria (% do desconto à vista) e de produção executiva (% da economia). */
  treasuryCommissionPct: Num;
  execCommissionPct: Num;
}

export interface CashSettings {
  initial: Num;
  /** A receber em 1º/jan (faturado nos dois últimos meses do ano anterior). */
  receivableJan1: Num;
  /** Prazo médio de recebimento (dias). */
  avgReceivableDays: Num;
  /** Efeito do prazo no caixa do ano (R$, com sinal). null = usar a estimativa automática. */
  termEffect: Num;
}

export interface PlanInputs {
  scenario: ScenarioKey;
  scenarios: Record<ScenarioKey, { projects: Num; ticket: Num }>;
  /** % da receita em cada trimestre (somam 100). */
  quarterSplit: Num[];
  taxes: TaxSettings;
  variable: VariableSettings;
  fixed: Record<FixedGroup, CostItem[]>;
  /** Verba extra (% da receita líquida) para confraternização, brindes e imprevistos (grupo Extras). */
  extraBudgetPct: Num;
  debts: CostItem[];
  profitDistributionPct: Num;
  investments: Investment[];
  cash: CashSettings;
  collaborators: Collaborator[];
  /** Ponto de equilíbrio somando as dívidas às despesas fixas (protótipo) ou não (especificação, padrão). */
  breakevenWithDebt: boolean;
  /** 12 meses do Realizado. */
  actuals: MonthActual[];
  okrs: Objective[];
  /** Comentários de desvio: chave "mês:indicador" (ex.: "3:gross"). */
  comments: Record<string, string>;
  /** Passo a passo inicial concluído ou pulado. */
  setupDone: boolean;
}

export const allMonths = () => Array.from({ length: 12 }, () => true);

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function emptyActual(): MonthActual {
  return Object.fromEntries(ACTUAL_FIELDS.map((field) => [field.key, null])) as MonthActual;
}

/** Plano vazio: alíquotas e percentuais com os padrões editáveis do template (valide com a contabilidade). */
export function emptyInputs(): PlanInputs {
  return {
    scenario: "realista",
    scenarios: {
      pessimista: { projects: null, ticket: null },
      realista: { projects: null, ticket: null },
      otimista: { projects: null, ticket: null },
    },
    quarterSplit: [22, 24, 26, 28],
    taxes: {
      regime: "simples",
      simplesRate: null,
      meiMonthly: null,
      hybridDasRate: null,
      hybridCbsRate: null,
      hybridCbsCreditRate: null,
      issRate: null,
      pisRate: null,
      cofinsRate: null,
      presumptionRate: 32,
      irpjRate: 15,
      irpjAdditionalRate: 10,
      irpjAdditionalThreshold: 20000,
      csllRate: 9,
      realIncomeRate: 34,
    },
    variable: {
      costPct: null,
      cashPortionPct: null,
      cashDiscountPct: null,
      execSavingPct: null,
      salesCommissionPct: null,
      salesSharePct: 100,
      treasuryCommissionPct: null,
      execCommissionPct: null,
    },
    fixed: { partners: [], structure: [], subscriptions: [], media: [], extras: [], proLabore: [] },
    extraBudgetPct: null,
    debts: [],
    profitDistributionPct: null,
    investments: [],
    cash: { initial: null, receivableJan1: null, avgReceivableDays: null, termEffect: null },
    collaborators: [],
    breakevenWithDebt: false,
    actuals: Array.from({ length: 12 }, emptyActual),
    okrs: [],
    comments: {},
    setupDone: false,
  };
}

/* ------------------------------------------------------------------ Helpers */

const n = (value: Num | undefined): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const pct = (value: Num | undefined): number => n(value) / 100;
const isNum = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Valor de um item em cada mês: total (qtd × unitário) dividido igualmente pelos meses marcados. */
export function itemMonthly(item: CostItem): number[] {
  const total = n(item.qty) * n(item.unit);
  const flags = Array.from({ length: 12 }, (_, index) => item.months?.[index] !== false);
  const active = flags.filter(Boolean).length;
  return flags.map((on) => (on && active ? total / active : 0));
}

export const itemTotal = (item: CostItem) => n(item.qty) * n(item.unit);

/** Fixo mensal planejado do colaborador conforme o reajuste. */
export function plannedFixed(person: Collaborator): number {
  if (person.adjustment === "percentual") return n(person.currentFixed) * (1 + pct(person.adjustmentPct));
  if (person.adjustment === "valor" || person.adjustment === "novo") return n(person.plannedFixed);
  return n(person.currentFixed);
}

/** Fixo do colaborador em cada mês (só nos meses de atuação). Alimenta a linha "Equipe fixa". */
export function collaboratorFixedMonthly(person: Collaborator): number[] {
  const value = plannedFixed(person);
  return Array.from({ length: 12 }, (_, index) => (person.months?.[index] !== false ? value : 0));
}

/* ------------------------------------------------------------------ Projeção */

export interface ProjectionDetail {
  variableCostGross: number;
  media: number;
  extras: number;
  extraBudget: number;
  investments: number;
  termEffect: number;
  retained: number;
  incomeTax: number;
}

export interface Projection {
  scenario: ScenarioKey;
  projects: number;
  ticket: number;
  months: Row[];
  detail: ProjectionDetail[];
  quarters: Row[];
  year: Row;
  termEffect: number;
  termEffectEstimate: number;
  termEffectIsEstimate: boolean;
  investmentsTotal: number;
  /** Soma dos 4 percentuais de trimestre. */
  quarterSplitTotal: number;
}

/** Estimativa do efeito do prazo de recebimento: entra o que estava a receber em 1º/jan e fica de fora
 * o faturamento dos últimos {prazo} dias do ano (receita de dezembro ÷ 30 × prazo). */
export function estimateTermEffect(cash: CashSettings, decemberGross: number): number {
  return n(cash.receivableJan1) - (decemberGross / 30) * n(cash.avgReceivableDays);
}

interface MonthContext {
  inputs: PlanInputs;
  fixedByGroup: Record<FixedGroup, number[]>;
  team: number[];
  debts: number[];
}

function revenueTaxes(gross: number, taxes: TaxSettings): number {
  switch (taxes.regime) {
    case "mei":
      return n(taxes.meiMonthly);
    case "simples":
      return gross * pct(taxes.simplesRate);
    case "simples_hibrido":
      return gross * (pct(taxes.hybridDasRate) + pct(taxes.hybridCbsRate) - pct(taxes.hybridCbsCreditRate));
    case "presumido": {
      const onRevenue = gross * (pct(taxes.issRate) + pct(taxes.pisRate) + pct(taxes.cofinsRate));
      const base = gross * pct(taxes.presumptionRate);
      const irpj = base * pct(taxes.irpjRate) + Math.max(0, base - n(taxes.irpjAdditionalThreshold)) * pct(taxes.irpjAdditionalRate);
      return onRevenue + irpj + base * pct(taxes.csllRate);
    }
    case "real":
      return gross * (pct(taxes.issRate) + pct(taxes.pisRate) + pct(taxes.cofinsRate));
    default:
      return 0;
  }
}

/** Um mês da projeção, dado o faturamento e o total de impostos. */
function monthCore(index: number, gross: number, projects: number, taxes: number, ctx: MonthContext) {
  const { inputs } = ctx;
  const variable = inputs.variable;
  const net = gross - taxes;
  const variableCostGross = net * pct(variable.costPct);
  const treasurySaving = variableCostGross * pct(variable.cashPortionPct) * pct(variable.cashDiscountPct);
  const execSaving = variableCostGross * pct(variable.execSavingPct);
  const variableCost = variableCostGross - treasurySaving - execSaving;
  const commissions =
    net * pct(variable.salesSharePct) * pct(variable.salesCommissionPct) +
    treasurySaving * pct(variable.treasuryCommissionPct) +
    execSaving * pct(variable.execCommissionPct);
  const cm = net - variableCost - commissions;
  const extraBudget = net * pct(inputs.extraBudgetPct);
  const g = ctx.fixedByGroup;
  const media = g.media[index];
  const extras = g.extras[index] + extraBudget;
  const mediaExtras = media + extras;
  const fixedTotal = g.partners[index] + g.structure[index] + ctx.team[index] + g.subscriptions[index] + mediaExtras + g.proLabore[index];
  const ebitda = cm - fixedTotal;
  const netProfit = ebitda - ctx.debts[index];
  return {
    projects,
    gross,
    taxes,
    net,
    variableCostGross,
    variableCost,
    treasurySaving,
    execSaving,
    commissions,
    cm,
    partners: g.partners[index],
    structure: g.structure[index],
    team: ctx.team[index],
    subscriptions: g.subscriptions[index],
    media,
    extras,
    extraBudget,
    mediaExtras,
    proLabore: g.proLabore[index],
    fixedTotal,
    ebitda,
    debts: ctx.debts[index],
    netProfit,
  };
}

/** Projeção mês a mês do cenário escolhido (padrão: o cenário ativo do plano). */
export function computeProjection(inputs: PlanInputs, scenario: ScenarioKey = inputs.scenario): Projection {
  const sc = inputs.scenarios[scenario] || { projects: null, ticket: null };
  const projects = n(sc.projects);
  const ticket = n(sc.ticket);
  const grossYear = projects * ticket;
  const split = [0, 1, 2, 3].map((q) => n(inputs.quarterSplit?.[q]));
  const fixedByGroup = Object.fromEntries(
    FIXED_GROUPS.map((group) => {
      const monthly = Array.from({ length: 12 }, () => 0);
      for (const item of inputs.fixed[group] || []) itemMonthly(item).forEach((value, index) => (monthly[index] += value));
      return [group, monthly];
    }),
  ) as Record<FixedGroup, number[]>;
  const team = Array.from({ length: 12 }, () => 0);
  for (const person of inputs.collaborators || []) collaboratorFixedMonthly(person).forEach((value, index) => (team[index] += value));
  const debts = Array.from({ length: 12 }, () => 0);
  for (const item of inputs.debts || []) itemMonthly(item).forEach((value, index) => (debts[index] += value));
  const investments = Array.from({ length: 12 }, () => 0);
  for (const item of inputs.investments || []) {
    const month = Math.min(12, Math.max(1, Math.round(n(item.month) || 1)));
    investments[month - 1] += n(item.value);
  }
  const ctx: MonthContext = { inputs, fixedByGroup, team, debts };

  const cores = Array.from({ length: 12 }, (_, index) => {
    const share = split[Math.floor(index / 3)] / 100 / 3;
    const gross = grossYear * share;
    const monthProjects = projects * share;
    let taxes = revenueTaxes(gross, inputs.taxes);
    let incomeTax = 0;
    if (inputs.taxes.regime === "real") {
      // IRPJ + CSLL sobre o lucro: o imposto reduz a receita líquida, que muda o lucro; ponto fixo (converge rápido).
      const base = taxes;
      for (let step = 0; step < 60; step += 1) {
        const core = monthCore(index, gross, monthProjects, base + incomeTax, ctx);
        const next = pct(inputs.taxes.realIncomeRate) * Math.max(0, core.netProfit + incomeTax);
        if (Math.abs(next - incomeTax) < 1e-9) break;
        incomeTax = next;
      }
      taxes = base + incomeTax;
    }
    return { core: monthCore(index, gross, monthProjects, taxes, ctx), incomeTax };
  });

  const decemberGross = cores[11].core.gross;
  const estimate = estimateTermEffect(inputs.cash, decemberGross);
  const termEffectIsEstimate = !isNum(inputs.cash.termEffect);
  const termEffect = termEffectIsEstimate ? estimate : (inputs.cash.termEffect as number);

  let cash = n(inputs.cash.initial);
  const months: Row[] = [];
  const detail: ProjectionDetail[] = [];
  cores.forEach(({ core, incomeTax }, index) => {
    const distribution = core.netProfit * pct(inputs.profitDistributionPct);
    const retained = core.netProfit - distribution;
    cash += retained - investments[index] + termEffect / 12;
    months.push(
      withIndicators({
        projects: core.projects,
        gross: core.gross,
        taxes: core.taxes,
        net: core.net,
        variableCost: core.variableCost,
        treasurySaving: core.treasurySaving,
        execSaving: core.execSaving,
        commissions: core.commissions,
        cm: core.cm,
        partners: core.partners,
        structure: core.structure,
        team: core.team,
        subscriptions: core.subscriptions,
        mediaExtras: core.mediaExtras,
        proLabore: core.proLabore,
        fixedTotal: core.fixedTotal,
        ebitda: core.ebitda,
        debts: core.debts,
        netProfit: core.netProfit,
        distribution,
        cash,
      }),
    );
    detail.push({
      variableCostGross: core.variableCostGross,
      media: core.media,
      extras: core.extras,
      extraBudget: core.extraBudget,
      investments: investments[index],
      termEffect: termEffect / 12,
      retained,
      incomeTax,
    });
  });

  return {
    scenario,
    projects,
    ticket,
    months,
    detail,
    quarters: [0, 1, 2, 3].map((q) => aggregate(months, q * 3 + 1, q * 3 + 3) as Row),
    year: aggregate(months, 1, 12) as Row,
    termEffect,
    termEffectEstimate: estimate,
    termEffectIsEstimate,
    investmentsTotal: sum(investments),
    quarterSplitTotal: sum(split),
  };
}

/* ------------------------------------------------------------------ Linhas, agregação e Realizado */

const FLOW_KEYS: RowKey[] = [
  "projects",
  "gross",
  "taxes",
  "net",
  "variableCost",
  "treasurySaving",
  "execSaving",
  "commissions",
  "cm",
  "partners",
  "structure",
  "team",
  "subscriptions",
  "mediaExtras",
  "proLabore",
  "fixedTotal",
  "ebitda",
  "debts",
  "netProfit",
  "distribution",
  "savingTotal",
];

const div = (a: Num, b: Num, scale = 1): Num => (isNum(a) && isNum(b) && b !== 0 ? (a / b) * scale : null);
const add = (...values: Num[]): Num => (values.every(isNum) ? sum(values as number[]) : null);

/** Completa os indicadores (ticket, % e saving) a partir das linhas-base. */
function withIndicators(base: Omit<Row, "ticket" | "vcPct" | "cmPct" | "savingTotal">): Row {
  return {
    ...base,
    ticket: div(base.gross, base.projects),
    vcPct: div(base.variableCost, base.net, 100),
    cmPct: div(base.cm, base.net, 100),
    savingTotal: add(base.treasurySaving, base.execSaving),
  };
}

/** Realizado de um mês: os campos digitados e os calculados. Vazio ≠ zero: um calculado só existe se tudo de que depende foi informado. */
export function actualRow(actual: MonthActual | undefined): Row {
  const a = actual || emptyActual();
  const net = add(a.gross, a.taxes === null ? null : -a.taxes);
  const cm = isNum(net) && isNum(a.variableCost) && isNum(a.commissions) ? net - a.variableCost - a.commissions : null;
  const fixedTotal = add(a.partners, a.structure, a.team, a.subscriptions, a.mediaExtras, a.proLabore);
  const ebitda = isNum(cm) && isNum(fixedTotal) ? cm - fixedTotal : null;
  const netProfit = isNum(ebitda) && isNum(a.debts) ? ebitda - a.debts : null;
  return withIndicators({
    projects: a.projects,
    gross: a.gross,
    taxes: a.taxes,
    net,
    variableCost: a.variableCost,
    treasurySaving: a.treasurySaving,
    execSaving: a.execSaving,
    commissions: a.commissions,
    cm,
    partners: a.partners,
    structure: a.structure,
    team: a.team,
    subscriptions: a.subscriptions,
    mediaExtras: a.mediaExtras,
    proLabore: a.proLabore,
    fixedTotal,
    ebitda,
    debts: a.debts,
    netProfit,
    distribution: a.distribution,
    cash: a.cash,
  });
}

/** Mês lançado = pelo menos um campo informado. */
export function isLaunched(actual: MonthActual | undefined): boolean {
  return !!actual && ACTUAL_FIELDS.some((field) => isNum(actual[field.key]));
}

/**
 * Soma os meses `from..to` (1..12). Fluxos somam; o caixa pega o fim do período; indicadores são recalculados.
 * strict = true: se algum mês do período não tiver o valor, o total fica vazio (usado no Realizado).
 * strict = false: soma só o que existe (vazio se nada existir).
 */
export function aggregate(rows: Row[], from: number, to: number, strict = true): Row {
  const slice = rows.slice(from - 1, to);
  const out = {} as Row;
  for (const key of FLOW_KEYS) {
    const values = slice.map((row) => row[key]);
    const present = values.filter(isNum);
    out[key] = !slice.length ? null : strict ? (present.length === values.length ? sum(present) : null) : present.length ? sum(present) : null;
  }
  out.cash = slice.length ? slice[slice.length - 1].cash : null;
  out.ticket = div(out.gross, out.projects);
  out.vcPct = div(out.variableCost, out.net, 100);
  out.cmPct = div(out.cm, out.net, 100);
  return out;
}

/* ------------------------------------------------------------------ Status (semáforo) */

export type Status = "ok" | "warn" | "bad" | "none";
export const STATUS_LABELS: Record<Status, string> = { ok: "No alvo", warn: "Atenção", bad: "Fora do alvo", none: "Sem dado" };

/**
 * Status de um indicador. dir 1 = mais é melhor; −1 = menos é melhor (custos).
 * Valores em R$/quantidade: atenção até 10% pior que o projetado. Percentuais: atenção até 1 ponto.
 */
export function statusOf(projected: Num, actual: Num, dir: 1 | -1, unit: RowUnit | KrUnit = "currency"): Status {
  if (!isNum(projected) || !isNum(actual)) return "none";
  const better = dir * (actual - projected);
  if (better >= -1e-9) return "ok";
  if (unit === "pct" || unit === "percent") return -better <= 1 + 1e-9 ? "warn" : "bad";
  const base = Math.abs(projected);
  if (base === 0) return "bad";
  return -better / base <= 0.1 + 1e-9 ? "warn" : "bad";
}

/* ------------------------------------------------------------------ Projetado × Realizado */

export const PXR_INDICATORS: { key: RowKey; dir: 1 | -1 }[] = [
  { key: "projects", dir: 1 },
  { key: "gross", dir: 1 },
  { key: "ticket", dir: 1 },
  { key: "net", dir: 1 },
  { key: "variableCost", dir: -1 },
  { key: "vcPct", dir: -1 },
  { key: "cm", dir: 1 },
  { key: "cmPct", dir: 1 },
  { key: "fixedTotal", dir: -1 },
  { key: "ebitda", dir: 1 },
  { key: "netProfit", dir: 1 },
  { key: "cash", dir: 1 },
];

export interface ComparisonLine {
  key: RowKey;
  label: string;
  unit: RowUnit;
  dir: 1 | -1;
  projected: Num;
  actual: Num;
  diff: Num;
  /** Variação % (ou pontos percentuais, nos indicadores em %). */
  variation: Num;
  status: Status;
}

function compareRows(projected: Row, actual: Row): ComparisonLine[] {
  return PXR_INDICATORS.map(({ key, dir }) => {
    const p = projected[key];
    const a = actual[key];
    const unit = ROW_META[key].unit;
    const diff = isNum(p) && isNum(a) ? a - p : null;
    const variation = !isNum(diff) ? null : unit === "pct" ? diff : isNum(p) && p !== 0 ? (diff / Math.abs(p)) * 100 : null;
    return { key, label: ROW_META[key].label, unit, dir, projected: p, actual: a, diff, variation, status: statusOf(p, a, dir, unit) };
  });
}

export interface Comparison {
  refMonth: number;
  month: ComparisonLine[];
  ytd: ComparisonLine[];
  forecast: ComparisonLine[];
  counts: Record<Status, number>;
}

/** Fechamento previsto = realizado até o mês + projetado dos meses seguintes (caixa: fim projetado ajustado pela diferença no mês). */
export function forecastRow(projected: Row[], actual: Row[], ref: number): Row {
  const done = aggregate(actual, 1, ref, true);
  const rest = ref < 12 ? aggregate(projected, ref + 1, 12, true) : null;
  const out = {} as Row;
  for (const key of FLOW_KEYS) out[key] = rest ? add(done[key], rest[key]) : done[key];
  const actualCash = actual[ref - 1]?.cash;
  const projectedCash = projected[ref - 1]?.cash;
  out.cash = isNum(actualCash) && isNum(projectedCash) && isNum(projected[11].cash) ? projected[11].cash + (actualCash - projectedCash) : null;
  out.ticket = div(out.gross, out.projects);
  out.vcPct = div(out.variableCost, out.net, 100);
  out.cmPct = div(out.cm, out.net, 100);
  return out;
}

export function compare(projected: Row[], actual: Row[], ref: number): Comparison {
  const month = compareRows(projected[ref - 1], actual[ref - 1]);
  const ytd = compareRows(aggregate(projected, 1, ref), aggregate(actual, 1, ref));
  const forecast = compareRows(aggregate(projected, 1, 12), forecastRow(projected, actual, ref));
  const counts: Record<Status, number> = { ok: 0, warn: 0, bad: 0, none: 0 };
  for (const line of ytd) counts[line.status] += 1;
  return { refMonth: ref, month, ytd, forecast, counts };
}

/* ------------------------------------------------------------------ OKRs */

const mean = (values: number[]): Num => (values.length ? sum(values) / values.length : null);

function sourceSeries(rows: Row[], info: SourceInfo): Num[] {
  if (info.kind === "ratio") return rows.map((row) => div(row[info.num!], row[info.den!], info.scale || 1));
  return rows.map((row) => row[info.key!]);
}

/** Valor de uma fonte no mês de referência, conforme "como conta". */
export function sourceValue(rows: Row[], info: SourceInfo | null, manual: Num[], count: KrCount, ref: number): Num {
  const upTo = Math.min(12, Math.max(1, ref));
  if (!info) {
    const series = manual.slice(0, 12);
    if (count === "month") return isNum(series[upTo - 1]) ? series[upTo - 1] : null;
    const present = series.slice(0, upTo).filter(isNum);
    if (count === "avg") return mean(present);
    return present.length ? sum(present) : null;
  }
  if (count === "month") return sourceSeries(rows, info)[upTo - 1] ?? null;
  if (count === "avg") return mean(sourceSeries(rows.slice(0, upTo), info).filter(isNum));
  // Acumulado no ano.
  const slice = rows.slice(0, upTo);
  if (info.kind === "balance") {
    const present = slice.map((row) => row[info.key!]).filter(isNum);
    return present.length ? present[present.length - 1] : null;
  }
  if (info.kind === "ratio") {
    const pairs = slice.filter((row) => isNum(row[info.num!]) && isNum(row[info.den!]));
    return pairs.length ? div(sum(pairs.map((row) => row[info.num!] as number)), sum(pairs.map((row) => row[info.den!] as number)), info.scale || 1) : null;
  }
  const present = slice.map((row) => row[info.key!]).filter(isNum);
  return present.length ? sum(present) : null;
}

export interface KrResult {
  id: string;
  sourceKind: SourceKind;
  /** Direção usada no status (1 = mais é melhor). */
  dir: 1 | -1;
  automatic: Num;
  actual: Num;
  projection: Num;
  expected: Num;
  /** 0..1 */
  progress: Num;
  expectedProgress: Num;
  status: Status;
}

export function evaluateKr(kr: KeyResult, projected: Row[], actual: Row[], ref: number): KrResult {
  const info: SourceInfo | null = kr.source === "manual" ? null : (KR_SOURCES as Record<string, SourceInfo>)[kr.source] || null;
  const automatic = sourceValue(actual, info, kr.manual || [], kr.count, ref);
  const value = isNum(kr.override) ? kr.override : automatic;
  const projection = info ? sourceValue(projected, info, [], kr.count, kr.count === "month" ? ref : 12) : null;
  const start = n(kr.start);
  const target = kr.target;
  const sourceDir = info ? info.dir : 1;
  let dir: 1 | -1 = sourceDir;
  if (kr.type === "advance" && isNum(target) && target !== start) dir = target > start ? 1 : -1;
  const expected = !isNum(target) ? null : kr.type === "maintain" ? target : start + ((target - start) * Math.min(12, Math.max(1, ref))) / 12;
  let progress: Num = null;
  if (isNum(value) && isNum(target)) {
    if (kr.type === "maintain") progress = dir > 0 ? (target === 0 ? 1 : value / target) : value <= target ? 1 : value === 0 ? 0 : target / value;
    else progress = target === start ? (dir * (value - target) >= 0 ? 1 : 0) : (value - start) / (target - start);
    progress = Math.min(1, Math.max(0, progress));
  }
  const expectedProgress = isNum(target) ? (kr.type === "maintain" ? 1 : Math.min(12, Math.max(1, ref)) / 12) : null;
  const unit = kr.unit === "percent" ? "percent" : "currency";
  return {
    id: kr.id,
    sourceKind: info ? info.kind : "manual",
    dir,
    automatic,
    actual: value,
    projection,
    expected,
    progress,
    expectedProgress,
    status: statusOf(expected, value, dir, unit),
  };
}

export interface ObjectiveResult {
  id: string;
  status: Status;
  onTargetPct: Num;
  avgProgress: Num;
  krs: KrResult[];
}

export function evaluateObjective(objective: Objective, projected: Row[], actual: Row[], ref: number): ObjectiveResult {
  const krs = objective.krs.map((kr) => evaluateKr(kr, projected, actual, ref));
  const statuses = krs.map((kr) => kr.status);
  const status: Status = statuses.includes("bad") ? "bad" : statuses.includes("warn") ? "warn" : statuses.includes("ok") ? "ok" : "none";
  const progresses = krs.map((kr) => kr.progress).filter(isNum);
  return {
    id: objective.id,
    status,
    onTargetPct: krs.length ? (statuses.filter((item) => item === "ok").length / krs.length) * 100 : null,
    avgProgress: mean(progresses),
    krs,
  };
}

/* ------------------------------------------------------------------ Dashboard */

export interface Summary {
  scenario: ScenarioKey;
  projects: number;
  ticket: number;
  projectsPerMonth: number;
  gross: number;
  taxes: number;
  net: number;
  cm: number;
  cmPctNet: Num;
  ebitda: number;
  ebitdaPctGross: Num;
  ebitdaPctNet: Num;
  netProfit: number;
  netPctGross: Num;
  netPctNet: Num;
  distribution: number;
  retained: number;
  initialCash: number;
  finalCash: number;
  fixedTotal: number;
  fixedPerMonth: number;
  fixedPctNet: Num;
  debts: number;
  cmPerProject: Num;
  breakevenWithDebt: boolean;
  breakevenBase: number;
  /** Projetos para empatar no ano (exato e arredondado para cima). */
  breakevenExact: Num;
  breakevenProjects: Num;
  breakevenPerMonth: Num;
  /** A outra regra (com/sem dívidas), para comparação. */
  breakevenAltExact: Num;
  slackProjects: Num;
  slackPct: Num;
  worstQuarter: { index: number; netProfit: number };
  whereRevenueGoes: { key: string; label: string; value: number }[];
}

export function summarize(inputs: PlanInputs, projection: Projection): Summary {
  const y = projection.year as Record<RowKey, number>;
  const projects = projection.projects;
  const cmPerProject = projects > 0 ? y.cm / projects : null;
  const withDebt = !!inputs.breakevenWithDebt;
  const base = y.fixedTotal + (withDebt ? y.debts : 0);
  const altBase = y.fixedTotal + (withDebt ? 0 : y.debts);
  const breakevenExact = isNum(cmPerProject) && cmPerProject > 0 ? base / cmPerProject : null;
  const breakevenAltExact = isNum(cmPerProject) && cmPerProject > 0 ? altBase / cmPerProject : null;
  const breakevenProjects = isNum(breakevenExact) ? Math.ceil(breakevenExact - 1e-9) : null;
  const slackProjects = isNum(breakevenProjects) ? projects - breakevenProjects : null;
  const quarters = projection.quarters.map((row, index) => ({ index, netProfit: row.netProfit as number }));
  const worstQuarter = quarters.reduce((worst, item) => (item.netProfit < worst.netProfit ? item : worst), quarters[0]);
  const ratio = (a: number, b: number) => (b ? (a / b) * 100 : null);
  return {
    scenario: projection.scenario,
    projects,
    ticket: projection.ticket,
    projectsPerMonth: projects / 12,
    gross: y.gross,
    taxes: y.taxes,
    net: y.net,
    cm: y.cm,
    cmPctNet: ratio(y.cm, y.net),
    ebitda: y.ebitda,
    ebitdaPctGross: ratio(y.ebitda, y.gross),
    ebitdaPctNet: ratio(y.ebitda, y.net),
    netProfit: y.netProfit,
    netPctGross: ratio(y.netProfit, y.gross),
    netPctNet: ratio(y.netProfit, y.net),
    distribution: y.distribution,
    retained: y.netProfit - y.distribution,
    initialCash: n(inputs.cash.initial),
    finalCash: y.cash,
    fixedTotal: y.fixedTotal,
    fixedPerMonth: y.fixedTotal / 12,
    fixedPctNet: ratio(y.fixedTotal, y.net),
    debts: y.debts,
    cmPerProject,
    breakevenWithDebt: withDebt,
    breakevenBase: base,
    breakevenExact,
    breakevenProjects,
    breakevenPerMonth: isNum(breakevenExact) ? breakevenExact / 12 : null,
    breakevenAltExact,
    slackProjects,
    slackPct: isNum(slackProjects) && projects > 0 ? (slackProjects / projects) * 100 : null,
    worstQuarter,
    whereRevenueGoes: [
      { key: "variableCost", label: "Custos variáveis dos projetos", value: y.variableCost },
      { key: "taxes", label: "Impostos", value: y.taxes },
      { key: "team", label: "Equipe fixa", value: y.team },
      { key: "proLabore", label: "Pró-labore", value: y.proLabore },
      { key: "structure", label: "Estrutura e parceiros", value: y.partners + y.structure },
      { key: "debts", label: "Dívidas", value: y.debts },
      { key: "commissions", label: "Comissões, mídia e extras", value: y.commissions + y.mediaExtras },
      { key: "subscriptions", label: "Assinaturas", value: y.subscriptions },
      { key: "netProfit", label: "Lucro líquido", value: y.netProfit },
    ],
  };
}

/* ------------------------------------------------------------------ Colaboradores */

export interface CollaboratorMonth {
  fixed: number;
  commission: number;
  dailies: number;
  total: number;
}

/** Remuneração mês a mês do colaborador no cenário (comissão e diárias são informativas: já estão no custo variável). */
export function collaboratorMonths(person: Collaborator, projection: Projection): CollaboratorMonth[] {
  const fixed = collaboratorFixedMonthly(person);
  const dailies = n(person.dailies?.[projection.scenario]) * n(person.dailyRate);
  return projection.months.map((row, index) => {
    const base =
      person.commission === "sales_gross"
        ? n(row.gross)
        : person.commission === "sales_net"
          ? n(row.net)
          : person.commission === "treasury"
            ? n(row.treasurySaving)
            : person.commission === "exec"
              ? n(row.execSaving)
              : 0;
    const active = person.months?.[index] !== false;
    const commission = person.commission === "none" ? 0 : base * pct(person.commissionPct);
    const daily = active ? dailies : 0;
    return { fixed: fixed[index], commission, dailies: daily, total: fixed[index] + commission + daily };
  });
}

/* ------------------------------------------------------------------ Tudo junto */

export interface PlanResults {
  projection: Projection;
  summary: Summary;
  scenarios: Record<ScenarioKey, { gross: number; cm: number; ebitda: number; netProfit: number; finalCash: number; breakevenExact: Num; projects: number }>;
  actualRows: Row[];
  actualYear: Row | null;
  launched: boolean[];
  refMonth: number;
  comparison: Comparison;
  objectives: ObjectiveResult[];
}

/** Mês de referência padrão: o último mês lançado (ou janeiro, se nada foi lançado). */
export function defaultRefMonth(inputs: PlanInputs): number {
  let last = 0;
  (inputs.actuals || []).forEach((actual, index) => {
    if (isLaunched(actual)) last = index + 1;
  });
  return last || 1;
}

export function computePlan(inputs: PlanInputs, refMonth?: number): PlanResults {
  const projection = computeProjection(inputs);
  const summary = summarize(inputs, projection);
  const scenarios = Object.fromEntries(
    SCENARIOS.map((key) => {
      const p = key === projection.scenario ? projection : computeProjection(inputs, key);
      const s = key === projection.scenario ? summary : summarize(inputs, p);
      return [key, { gross: s.gross, cm: s.cm, ebitda: s.ebitda, netProfit: s.netProfit, finalCash: s.finalCash, breakevenExact: s.breakevenExact, projects: s.projects }];
    }),
  ) as PlanResults["scenarios"];
  const actualRows = Array.from({ length: 12 }, (_, index) => actualRow(inputs.actuals?.[index]));
  const launched = Array.from({ length: 12 }, (_, index) => isLaunched(inputs.actuals?.[index]));
  const ref = Math.min(12, Math.max(1, Math.round(refMonth || defaultRefMonth(inputs))));
  return {
    projection,
    summary,
    scenarios,
    actualRows,
    actualYear: launched.some(Boolean) ? aggregate(actualRows, 1, 12, false) : null,
    launched,
    refMonth: ref,
    comparison: compare(projection.months, actualRows, ref),
    objectives: (inputs.okrs || []).map((objective) => evaluateObjective(objective, projection.months, actualRows, ref)),
  };
}
