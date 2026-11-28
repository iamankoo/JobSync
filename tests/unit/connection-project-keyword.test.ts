/**
 * The optional "Project Keywords" field on a Connection (Connections column Q, header ProjectKeyword): schemas, row parsing and
 * serialisation, header rules and the Outreach Database import mapping. Pure: no sheet, no Gmail.
 */
import { describe, expect, it } from "vitest";
import { columnLetter, optionalHeaders, TABS, tableWidth } from "@/lib/google-sheets/schema";
import { parseConnectionRow, serializeConnection } from "@/lib/google-sheets/rows";
import { headerProblems, optionalColumnsPresent } from "@/lib/google-sheets/table";
import { parseMasterRows } from "@/lib/outreach/contacts";
import { connectionInputFor } from "@/lib/outreach/importer";
import { createConnectionSchema, createManualConnectionSchema, PROJECT_KEYWORD_MAX, updateConnectionSchema } from "@/lib/validation/connections";
import type { Connection } from "@/types/domain";
import { masterGrid, masterRow } from "../helpers/outreach";

const VALID = { name: "Priya Sharma", email: "priya@acme.example", company: "Acme Corp", roleCategory: "AI/ML", applyRole: "Machine Learning Engineer" };
const T = "2026-11-01T10:00:00.000Z";
const BASE12 = ["conn_1", "anni", "Priya Sharma", "Acme", "Manager", "", "", "", "", "Not Connected", T, T];

describe("Project Keywords: validation", () => {
  it("is optional: a form without it, with null, empty or blank is valid and saves no keyword", () => {
    for (const v of [undefined, null, "", "   "]) {
      const r = createManualConnectionSchema.safeParse({ ...VALID, projectKeyword: v });
      expect(r.success).toBe(true);
      expect((r.data as { projectKeyword?: string }).projectKeyword).toBeUndefined();
    }
    expect(createManualConnectionSchema.safeParse(VALID).success).toBe(true);
  });
  it("is free text: no predefined list is required", () => {
    for (const k of ["Voice AI", "RAG", "Agentic AI", "Backend Engineering", "Python", "Full-stack", "Voice AI, RAG, Agentic AI, Backend Engineering, Python, Full-stack", "something nobody listed: C++/Rust & friends"]) {
      expect(createManualConnectionSchema.parse({ ...VALID, projectKeyword: k }).projectKeyword).toBe(k);
    }
  });
  it("is trimmed, limited to 200 characters and rejects control characters", () => {
    expect(createManualConnectionSchema.parse({ ...VALID, projectKeyword: "  Voice AI  " }).projectKeyword).toBe("Voice AI");
    expect(createManualConnectionSchema.safeParse({ ...VALID, projectKeyword: "x".repeat(PROJECT_KEYWORD_MAX) }).success).toBe(true);
    const long = createManualConnectionSchema.safeParse({ ...VALID, projectKeyword: "x".repeat(PROJECT_KEYWORD_MAX + 1) });
    expect(long.success).toBe(false);
    expect(createManualConnectionSchema.safeParse({ ...VALID, projectKeyword: "bad\u0007" }).success).toBe(false);
  });
  it("the permissive server-side create accepts it too (imports, Network Finder)", () => {
    expect(createConnectionSchema.parse({ name: "A", projectKeyword: "RAG" }).projectKeyword).toBe("RAG");
  });
  it("update: any subset; the key is only present when the request names it, so other edits cannot erase it", () => {
    expect("projectKeyword" in updateConnectionSchema.parse({ company: "Acme" })).toBe(false);
    expect("projectKeyword" in updateConnectionSchema.parse({ status: "Messaged" })).toBe(false);
    expect(updateConnectionSchema.parse({ projectKeyword: "RAG" })).toEqual({ projectKeyword: "RAG" });
    // Only the member emptying the box clears it: the key is present with no value.
    const cleared = updateConnectionSchema.parse({ projectKeyword: "" });
    expect("projectKeyword" in cleared).toBe(true);
    expect(cleared.projectKeyword).toBeUndefined();
    expect(updateConnectionSchema.safeParse({ projectKeyword: "x".repeat(201) }).success).toBe(false);
  });
});

describe("Connections column Q", () => {
  it("is the fifth optional column, after Email, CompanyUrl, RoleCategory and ApplyRole", () => {
    expect(optionalHeaders("connections")).toEqual(["Email", "CompanyUrl", "RoleCategory", "ApplyRole", "ProjectKeyword"]);
    expect(TABS.connections.headers).toHaveLength(12); // A..L unchanged
    expect(columnLetter(tableWidth("connections"))).toBe("Q");
    expect(columnLetter(TABS.connections.headers.length + 5)).toBe("Q");
  });
  it("a sheet that does not have the header yet keeps working (16 columns, or Q empty); a wrong name is a problem", () => {
    const h12 = [...TABS.connections.headers];
    const h16 = [...h12, "Email", "CompanyUrl", "RoleCategory", "ApplyRole"];
    const h17 = [...h16, "ProjectKeyword"];
    expect(headerProblems("connections", h12)).toEqual([]);
    expect(headerProblems("connections", h16)).toEqual([]);
    expect(headerProblems("connections", [...h16, ""])).toEqual([]);
    expect(headerProblems("connections", h17)).toEqual([]);
    expect(headerProblems("connections", [...h16, "Keywords"])).toHaveLength(1);
    expect(optionalColumnsPresent("connections", h16)).toBe(false);
    expect(optionalColumnsPresent("connections", h17)).toBe(true);
  });
  it("parses the value from the 17th cell, trimmed", () => {
    const r = parseConnectionRow([...BASE12, "p@acme.example", "https://acme.com/", "AI/ML", "AI Engineer", "  Voice AI, RAG  "]);
    expect(r.ok && r.value.projectKeyword).toBe("Voice AI, RAG");
  });
  it("older rows parse exactly as before: 12 cells, 16 cells, or an empty Q give no keyword key", () => {
    for (const cells of [BASE12, [...BASE12, "p@acme.example", "https://acme.com/", "AI/ML", "AI Engineer"], [...BASE12, "p@acme.example", "https://acme.com/", "AI/ML", "AI Engineer", ""], [...BASE12, "", "", "", "", "   "]]) {
      const r = parseConnectionRow(cells);
      expect(r.ok).toBe(true);
      expect(r.ok && "projectKeyword" in r.value).toBe(false);
      expect(r.ok && r.value).toMatchObject({ connectionId: "conn_1", name: "Priya Sharma", company: "Acme", role: "Manager", status: "Not Connected" });
    }
  });
  it("serialises 17 cells with the keyword last, and every earlier position unchanged", () => {
    const c: Connection = { connectionId: "conn_1", memberId: "anni", name: "Priya Sharma", company: "Acme", role: "Manager", email: "p@acme.example", companyUrl: "https://acme.com/", roleCategory: "AI/ML", applyRole: "AI Engineer", status: "Not Connected", createdAt: T, updatedAt: T };
    const without = serializeConnection(c);
    const withKw = serializeConnection({ ...c, projectKeyword: "Voice AI, RAG" });
    expect(without).toHaveLength(17);
    expect(without[16]).toBe("");
    expect(withKw).toHaveLength(17);
    expect(withKw[16]).toBe("Voice AI, RAG");
    expect(withKw.slice(0, 16)).toEqual(without.slice(0, 16));
    expect(without.slice(0, 16)).toEqual(["conn_1", "anni", "Priya Sharma", "Acme", "Manager", "", "", "", "", "Not Connected", T, T, "p@acme.example", "https://acme.com/", "AI/ML", "AI Engineer"]);
  });
  it("round-trips", () => {
    const cells = serializeConnection({ connectionId: "conn_1", memberId: "lukky", name: "N", status: "Reply", createdAt: T, updatedAt: T, projectKeyword: "Python, Full-stack" });
    const r = parseConnectionRow(cells);
    expect(r.ok && r.value.projectKeyword).toBe("Python, Full-stack");
  });
});

describe("Outreach Database import", () => {
  const withKeyword = (rows: string[][], values: string[]) => {
    const grid = masterGrid(rows);
    return grid.map((r, i) => (i === 0 ? [...r, "ProjectKeyword"] : [...r, values[i - 1] ?? ""]));
  };
  const row = masterRow({ PersonEmail: "dev@zeta.example", PersonName: "Dev Patel", CompanyName: "Zeta" });

  it("a master without the optional column imports exactly as before (no keyword)", () => {
    const [c] = parseMasterRows(masterGrid([row])).contacts;
    expect("projectKeyword" in c).toBe(false);
    expect("projectKeyword" in connectionInputFor(c)).toBe(false);
  });
  it("a master with the optional column carries the keyword to the Connection; an empty cell does not", () => {
    const parsed = parseMasterRows(withKeyword([row, masterRow({ PersonEmail: "x@other.example", PersonName: "X Y", CompanyName: "Other" })], ["Voice AI, RAG", ""]));
    expect(parsed.rejected).toEqual([]);
    const [a, b] = parsed.contacts;
    expect(a.projectKeyword).toBe("Voice AI, RAG");
    expect("projectKeyword" in b).toBe(false);
    const input = connectionInputFor(a);
    expect(input.projectKeyword).toBe("Voice AI, RAG");
    expect(createConnectionSchema.safeParse(input).success).toBe(true);
    expect("projectKeyword" in connectionInputFor(b)).toBe(false);
  });
  it("an over-long keyword is cut to the limit so the import never fails on it", () => {
    const [c] = parseMasterRows(withKeyword([row], ["k".repeat(300)])).contacts;
    const input = connectionInputFor(c);
    expect(input.projectKeyword).toHaveLength(PROJECT_KEYWORD_MAX);
    expect(createConnectionSchema.safeParse(input).success).toBe(true);
  });
});
