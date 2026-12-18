import { BackofficeAccount, hashPassword } from "../models/Backoffice";
import { BACKOFFICE_PEOPLE } from "./backoffice";

/** Primeiro acesso do Dawan: vale por 72 h a partir da criação e só serve para criar a senha definitiva. */
const TEMP_PASSWORD = "123456";
const TEMP_HOURS = 72;
const WITH_TEMP_PASSWORD = ["dawanlago1@gmail.com"];

/**
 * Cria os acessos do backoffice que faltarem (nunca mexe nos que já existem).
 * A Lai entra com a senha que já usa no sistema; o Dawan, com a temporária.
 */
export async function seedBackofficeAccounts() {
  for (const person of BACKOFFICE_PEOPLE) {
    if (await BackofficeAccount.exists({ email: person.email })) continue;
    const temporary = WITH_TEMP_PASSWORD.includes(person.email);
    await BackofficeAccount.updateOne(
      { email: person.email },
      {
        $setOnInsert: {
          name: person.name,
          ...(temporary
            ? { password: await hashPassword(TEMP_PASSWORD), mustChangePassword: true, tempPasswordExpiresAt: new Date(Date.now() + TEMP_HOURS * 3_600_000) }
            : {}),
        },
      },
      { upsert: true },
    ).catch((error) => {
      // Outro servidor subindo junto já criou.
      if ((error as { code?: number }).code !== 11000) throw error;
    });
  }
}
