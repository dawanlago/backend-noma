import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

/* O frontend tem uma cópia do motor de cálculo (cálculo ao vivo). As duas precisam ser idênticas. */
const backend = join(__dirname, "calc.ts");
const frontend = join(__dirname, "../../../../frontend-noma/src/lib/planning/calc.ts");

describe("planejamento: cópia do motor no frontend", () => {
  it.skipIf(!existsSync(frontend))("é idêntica à do backend", () => {
    expect(readFileSync(frontend, "utf8")).toBe(readFileSync(backend, "utf8"));
  });
});
