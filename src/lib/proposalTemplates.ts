/*
 * Propostas: resumo leve para a listagem em grade (sem as imagens) e limpeza dos dados ao guardar como modelo.
 */

/** Campos da proposta que a listagem lê: nada de fotos nem portfólio. */
export const PROPOSAL_LIST_FIELDS = [
  "ownerId",
  "tool",
  "title",
  "isTemplate",
  "createdAt",
  "updatedAt",
  "data.identity",
  "data.client",
  "data.company.name",
  "data.investment.mode",
  "data.investment.single.name",
  "data.investment.single.value",
  "data.investment.single.billing",
  "data.investment.packages.name",
  "data.investment.packages.value",
].join(" ");

const obj = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const text = (value: unknown, max = 160) => (typeof value === "string" ? value.trim().slice(0, max) : "");
/** "R$ 0,00" e vazio contam como sem valor. */
const priced = (value: unknown) => (/[1-9]/.test(text(value)) ? text(value, 40) : "");

export function proposalPreview(raw: unknown) {
  const data = obj(raw);
  const identity = obj(data.identity);
  const client = obj(data.client);
  const investment = obj(data.investment);
  const single = obj(investment.single);
  const packages = Array.isArray(investment.packages) ? investment.packages.map(obj) : [];
  const isPackages = investment.mode === "packages";
  const color = text(identity.color, 9);
  return {
    template: text(identity.template, 20) || "dark",
    color: /^#[0-9a-f]{3,8}$/i.test(color) ? color : "#F43700",
    client: text(client.company) || text(client.name),
    contact: text(client.company) ? text(client.name) : "",
    heading: text(client.title) || "Proposta Comercial",
    company: text(obj(data.company).name),
    date: text(client.date, 10),
    value: isPackages ? priced(packages.find((item) => priced(item.value))?.value) : priced(single.value),
    billing: isPackages ? "" : text(single.billing, 30),
    packages: isPackages ? packages.length : 0,
    service: isPackages ? "" : text(single.name),
  };
}

/** Modelo não leva cliente, data nem a negociação: só o conteúdo, os valores e o visual. */
export function cleanTemplateData(raw: unknown): Record<string, unknown> {
  const data = obj(raw);
  return { ...data, client: { ...obj(data.client), name: "", company: "", date: "" }, leadId: "" };
}
