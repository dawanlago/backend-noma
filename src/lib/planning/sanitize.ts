import {
  ACTUAL_FIELDS,
  FIXED_GROUPS,
  KR_SOURCES,
  SCENARIOS,
  TAX_REGIMES,
  allMonths,
  emptyActual,
  emptyInputs,
  newId,
  type AdjustmentKind,
  type CashSettings,
  type Collaborator,
  type CommissionKind,
  type CostItem,
  type Investment,
  type KeyResult,
  type KrCount,
  type KrType,
  type KrUnit,
  type MonthActual,
  type Num,
  type Objective,
  type PlanInputs,
  type ScenarioKey,
  type TaxSettings,
  type VariableSettings,
} from "./calc";

/*
 * Normaliza o que vem do navegador para o formato do plano: só campos conhecidos, números finitos
 * (ou null = vazio), listas com tamanho certo e textos curtos. Nada daqui confia no cliente.
 */

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const arr = (value: unknown, max = 200): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);
const LIMIT = 1e12;

export function num(value: unknown): Num {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(-LIMIT, Math.min(LIMIT, parsed));
}

const text = (value: unknown, max = 300) => (typeof value === "string" ? value.slice(0, max) : "");
const id = (value: unknown) => (typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : newId());
const oneOf = <T extends string>(value: unknown, list: readonly T[], fallback: T): T => (list.includes(value as T) ? (value as T) : fallback);
const months = (value: unknown): boolean[] => {
  const list = Array.isArray(value) ? value : [];
  return list.length === 12 ? list.map((flag) => flag !== false) : allMonths();
};
const numbers = (value: unknown, length: number): Num[] => Array.from({ length }, (_, index) => num(arr(value, length)[index]));

function costItem(value: unknown): CostItem {
  const item = obj(value);
  return { id: id(item.id), name: text(item.name, 120), qty: num(item.qty), unit: num(item.unit), months: months(item.months) };
}

function investment(value: unknown): Investment {
  const item = obj(value);
  const month = Math.round(num(item.month) ?? 1);
  return { id: id(item.id), name: text(item.name, 120), value: num(item.value), month: Math.min(12, Math.max(1, month)) };
}

function collaborator(value: unknown): Collaborator {
  const item = obj(value);
  const dailies = obj(item.dailies);
  return {
    id: id(item.id),
    name: text(item.name, 120),
    role: text(item.role, 120),
    currentFixed: num(item.currentFixed),
    adjustment: oneOf<AdjustmentKind>(item.adjustment, ["mantido", "percentual", "valor", "novo"], "mantido"),
    adjustmentPct: num(item.adjustmentPct),
    plannedFixed: num(item.plannedFixed),
    commission: oneOf<CommissionKind>(item.commission, ["none", "sales_gross", "sales_net", "treasury", "exec"], "none"),
    commissionPct: num(item.commissionPct),
    dailyRate: num(item.dailyRate),
    dailies: Object.fromEntries(SCENARIOS.map((key) => [key, num(dailies[key])])) as Record<ScenarioKey, Num>,
    months: months(item.months),
    fields: arr(item.fields, 30).map((field) => ({ label: text(obj(field).label, 80), value: text(obj(field).value, 500) })),
    notes: text(item.notes, 5000),
  };
}

function actual(value: unknown): MonthActual {
  const item = obj(value);
  const out = emptyActual();
  for (const field of ACTUAL_FIELDS) out[field.key] = num(item[field.key]);
  return out;
}

const SOURCE_KEYS = [...(Object.keys(KR_SOURCES) as (keyof typeof KR_SOURCES)[]), "manual" as const];

function keyResult(value: unknown): KeyResult {
  const item = obj(value);
  return {
    id: id(item.id),
    title: text(item.title, 300),
    owner: text(item.owner, 120),
    source: oneOf(item.source, SOURCE_KEYS, "manual"),
    count: oneOf<KrCount>(item.count, ["ytd", "month", "avg"], "ytd"),
    type: oneOf<KrType>(item.type, ["advance", "maintain"], "advance"),
    unit: oneOf<KrUnit>(item.unit, ["number", "currency", "percent", "score"], "number"),
    start: num(item.start),
    target: num(item.target),
    manual: numbers(item.manual, 12),
    override: num(item.override),
  };
}

function objective(value: unknown): Objective {
  const item = obj(value);
  return { id: id(item.id), title: text(item.title, 300), owner: text(item.owner, 120), krs: arr(item.krs, 10).map(keyResult) };
}

function pick<T extends object>(defaults: T, value: unknown, special: Partial<Record<keyof T, (v: unknown) => unknown>> = {}): T {
  const source = obj(value);
  const out = { ...defaults } as Record<string, unknown>;
  for (const key of Object.keys(defaults)) {
    const handler = (special as Record<string, (v: unknown) => unknown>)[key];
    out[key] = handler ? handler(source[key]) : key in source ? num(source[key]) : (defaults as Record<string, unknown>)[key];
  }
  return out as T;
}

export function sanitizeInputs(value: unknown): PlanInputs {
  const input = obj(value);
  const base = emptyInputs();
  const scenarios = obj(input.scenarios);
  const fixed = obj(input.fixed);
  const comments = obj(input.comments);
  return {
    scenario: oneOf(input.scenario, SCENARIOS, base.scenario),
    scenarios: Object.fromEntries(
      SCENARIOS.map((key) => [key, { projects: num(obj(scenarios[key]).projects), ticket: num(obj(scenarios[key]).ticket) }]),
    ) as PlanInputs["scenarios"],
    quarterSplit: "quarterSplit" in input ? numbers(input.quarterSplit, 4) : base.quarterSplit,
    taxes: pick<TaxSettings>(base.taxes, input.taxes, { regime: (v) => oneOf(v, TAX_REGIMES, "simples") }),
    variable: pick<VariableSettings>(base.variable, input.variable),
    fixed: Object.fromEntries(FIXED_GROUPS.map((group) => [group, arr(fixed[group]).map(costItem)])) as PlanInputs["fixed"],
    extraBudgetPct: num(input.extraBudgetPct),
    debts: arr(input.debts).map(costItem),
    profitDistributionPct: num(input.profitDistributionPct),
    investments: arr(input.investments).map(investment),
    cash: pick<CashSettings>(base.cash, input.cash),
    collaborators: arr(input.collaborators, 100).map(collaborator),
    breakevenWithDebt: input.breakevenWithDebt === true,
    actuals: Array.from({ length: 12 }, (_, index) => actual(arr(input.actuals, 12)[index])),
    okrs: arr(input.okrs, 12).map(objective),
    comments: Object.fromEntries(
      Object.entries(comments)
        .filter(([key, text]) => /^\d{1,2}:\w{1,30}$/.test(key) && typeof text === "string" && text.trim())
        .slice(0, 300)
        .map(([key, value]) => [key, text(value, 2000)]),
    ),
    setupDone: input.setupDone === true,
  };
}

/** Novo ano a partir do anterior: custos, equipe, metas e premissas; zera o realizado e os lançamentos dos KRs. */
export function copyForNextYear(previous: PlanInputs, previousFinalCash: number | null): PlanInputs {
  const next = sanitizeInputs(previous);
  return {
    ...next,
    investments: [],
    actuals: Array.from({ length: 12 }, emptyActual),
    comments: {},
    collaborators: next.collaborators.map((person) => {
      const planned =
        person.adjustment === "percentual"
          ? (person.currentFixed ?? 0) * (1 + (person.adjustmentPct ?? 0) / 100)
          : person.adjustment === "valor" || person.adjustment === "novo"
            ? person.plannedFixed
            : person.currentFixed;
      return { ...person, currentFixed: planned, adjustment: "mantido", adjustmentPct: null, plannedFixed: null, months: allMonths() };
    }),
    okrs: next.okrs.map((objective) => ({
      ...objective,
      krs: objective.krs.map((kr) => ({ ...kr, manual: Array.from({ length: 12 }, () => null), override: null })),
    })),
    cash: { ...next.cash, initial: previousFinalCash ?? next.cash.initial, termEffect: next.cash.termEffect },
    setupDone: true,
  };
}
