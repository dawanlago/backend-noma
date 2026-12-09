import { describe, expect, it } from "vitest";
import { MAX_LEAD_CONTACTS, leadContactIds, leadsWithContact, nextLeadContacts } from "./leadContacts";

const A = "64b000000000000000000001";
const B = "64b000000000000000000002";
const C = "64b000000000000000000003";

describe("contatos da negociação", () => {
  it("não mexe quando o corpo não fala de contatos", () => {
    expect(nextLeadContacts([A], { name: "x" } as never)).toBeNull();
  });

  it("lista enviada substitui a atual, sem repetidos nem ids inválidos", () => {
    expect(nextLeadContacts([A], { contactIds: [B, "nada", B, C, null] })).toEqual([B, C]);
    expect(nextLeadContacts([A, B], { contactIds: [] })).toEqual([]);
  });

  it("contactId sozinho troca só o principal e mantém os outros", () => {
    expect(nextLeadContacts([A, B], { contactId: C })).toEqual([C, B]);
    // Promover alguém que já está na lista não duplica.
    expect(nextLeadContacts([A, B], { contactId: B })).toEqual([B]);
    expect(nextLeadContacts([], { contactId: A })).toEqual([A]);
  });

  it("contactId vazio tira o principal e o próximo assume", () => {
    expect(nextLeadContacts([A, B, C], { contactId: "" })).toEqual([B, C]);
    expect(nextLeadContacts([A], { contactId: null })).toEqual([]);
  });

  it("lista e principal juntos: o principal vai para a frente", () => {
    expect(nextLeadContacts([A], { contactIds: [A, B, C], contactId: C })).toEqual([C, A, B]);
    expect(nextLeadContacts([A], { contactIds: [B], contactId: A })).toEqual([A, B]);
  });

  it("limita o tamanho da lista", () => {
    const many = Array.from({ length: MAX_LEAD_CONTACTS + 5 }, (_, index) => `64b0000000000000000${String(index).padStart(5, "0")}`);
    expect(nextLeadContacts([], { contactIds: many })).toHaveLength(MAX_LEAD_CONTACTS);
  });

  it("negociações antigas só com contactId leem como lista", () => {
    expect(leadContactIds({ contactId: A })).toEqual([A]);
    expect(leadContactIds({ contactId: A, contactIds: [A, B] })).toEqual([A, B]);
    expect(leadContactIds({ contactId: C, contactIds: [A, B] })).toEqual([C, A, B]);
    expect(leadContactIds({})).toEqual([]);
  });

  it("filtro acha o contato como principal ou na lista", () => {
    expect(leadsWithContact(A)).toEqual({ $or: [{ contactId: A }, { contactIds: A }] });
  });
});
