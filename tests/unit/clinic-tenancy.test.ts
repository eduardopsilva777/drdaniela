import { describe, expect, it } from "vitest";

import { clinicSchemaName, clinicTargetFromHost, isValidClinicSlug, quoteSchema, withSchema } from "@/server/tenancy/clinics";

describe("endereço da clínica", () => {
  it("aceita letras minúsculas, números e hífen; recusa reservados e formatos estranhos", () => {
    expect(isValidClinicSlug("bellavita")).toBe(true);
    expect(isValidClinicSlug("bella-vita")).toBe(true);
    expect(isValidClinicSlug("clinica2")).toBe(true);
    for (const slug of ["", "a", "-bella", "bella-", "bella--vita", "Bella", "bella_vita", "bella.vita", "www", "api", "admin", "a".repeat(41)]) {
      expect(isValidClinicSlug(slug), slug).toBe(false);
    }
  });

  it("gera o schema da clínica e só aceita nomes seguros no SQL", () => {
    expect(clinicSchemaName("bella-vita")).toBe("clinic_bella_vita");
    expect(() => clinicSchemaName("www")).toThrow();
    expect(quoteSchema("clinic_bella_vita")).toBe('"clinic_bella_vita"');
    expect(quoteSchema("public")).toBe('"public"');
    expect(() => quoteSchema('clinic_x"; DROP SCHEMA public; --')).toThrow();
    expect(() => quoteSchema("pg_catalog")).toThrow();
  });

  it("troca o schema da URL de conexão sem perder o resto", () => {
    const url = withSchema("postgresql://crm:senha@localhost:5432/crm_dev?schema=public&sslmode=disable", "clinic_demo");
    expect(new URL(url).searchParams.get("schema")).toBe("clinic_demo");
    expect(new URL(url).searchParams.get("sslmode")).toBe("disable");
    expect(() => withSchema("postgresql://localhost/db", "outro")).toThrow();
  });
});

describe("clínica pelo endereço acessado", () => {
  const base = "clinni.com.br";

  it("reconhece a clínica no subdomínio, com ou sem porta e em maiúsculas", () => {
    expect(clinicTargetFromHost("bellavita.clinni.com.br", base)).toEqual({ kind: "clinic", slug: "bellavita" });
    expect(clinicTargetFromHost("Bella-Vita.Clinni.com.br:443", base)).toEqual({ kind: "clinic", slug: "bella-vita" });
    expect(clinicTargetFromHost("demo.localhost:3000", "localhost")).toEqual({ kind: "clinic", slug: "demo" });
  });

  it("domínio principal e www não são clínica", () => {
    expect(clinicTargetFromHost("clinni.com.br", base)).toEqual({ kind: "root" });
    expect(clinicTargetFromHost("www.clinni.com.br", base)).toEqual({ kind: "root" });
    expect(clinicTargetFromHost("localhost:3000", "localhost")).toEqual({ kind: "root" });
  });

  it("recusa outros domínios, subdomínios em dois níveis, reservados e vazios", () => {
    for (const host of [
      null,
      "",
      "evil.com",
      "clinni.com.br.evil.com",
      "bellavita.clinni.com.br.evil.com",
      "fakeclinni.com.br",
      "a.b.clinni.com.br",
      "api.clinni.com.br",
      "bella_vita.clinni.com.br",
    ]) {
      expect(clinicTargetFromHost(host, base), String(host)).toEqual({ kind: "unknown" });
    }
  });
});
