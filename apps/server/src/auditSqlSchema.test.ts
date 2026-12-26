/**
 * Static SQL schema guardrail for immutable forensic tables.
 *
 * Unit tests mock repositories in memory, so SQL column drift against the real PostgreSQL 17
 * schema is invisible to them. This test parses the applied migrations and verifies every
 * `INSERT INTO public.audit_logs` / `public.security_events` statement in server source uses
 * only real columns, a valid request_contour, and a valid outcome literal.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const migrationsDir = path.join(repoRoot, "migrations");
const srcDir = here;

function readMigrations(): string {
  return fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => fs.readFileSync(path.join(migrationsDir, f), "utf8"))
    .join("\n");
}

function tableColumns(sql: string, table: string): Set<string> {
  const re = new RegExp(`create table (?:if not exists )?public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\);`, "i");
  const body = sql.match(re)?.[1];
  if (!body) throw new Error(`Table public.${table} not found in migrations`);
  const cols = new Set<string>();
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    const m = line.match(/^([a-z_][a-z0-9_]*)\s+(uuid|text|varchar|timestamptz|jsonb|smallint|integer|boolean|numeric|date)/i);
    if (m?.[1]) cols.add(m[1].toLowerCase());
  }
  return cols;
}

function checkConstraintValues(sql: string, column: string): Set<string> {
  const re = new RegExp(`${column}[^\\n]*\\n?\\s*check \\(${column} in \\(([\\s\\S]*?)\\)\\)`, "i");
  const list = sql.match(re)?.[1] ?? "";
  return new Set([...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!));
}

interface InsertStmt {
  file: string;
  table: "audit_logs" | "security_events";
  columns: string[];
  valuesText: string;
}

function collectInserts(): InsertStmt[] {
  const out: InsertStmt[] = [];
  for (const name of fs.readdirSync(srcDir)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    const content = fs.readFileSync(path.join(srcDir, name), "utf8");
    const re =
      /insert into public\.(audit_logs|security_events)\s*\(([^)]*)\)\s*values\s*\(([\s\S]*?)\)\s*`/gi;
    for (const m of content.matchAll(re)) {
      out.push({
        file: name,
        table: m[1]!.toLowerCase() as InsertStmt["table"],
        columns: m[2]!.split(",").map((c) => c.trim().toLowerCase()).filter(Boolean),
        valuesText: m[3]!,
      });
    }
  }
  return out;
}

describe("SQL schema guardrail — immutable audit_logs & security_events", () => {
  const sql = readMigrations();
  const auditCols = tableColumns(sql, "audit_logs");
  const securityCols = tableColumns(sql, "security_events");
  const contours = checkConstraintValues(sql, "request_contour");
  const outcomes = checkConstraintValues(sql, "outcome");
  const inserts = collectInserts();

  it("discovers the applied schema and every insert statement", () => {
    expect(auditCols.has("request_contour")).toBe(true);
    expect(auditCols.has("metadata_json")).toBe(true);
    expect(securityCols.has("details_json")).toBe(true);
    expect(contours.has("tenant_staff")).toBe(true);
    expect(outcomes).toEqual(new Set(["success", "denied", "failure"]));
    expect(inserts.filter((i) => i.table === "audit_logs").length).toBeGreaterThanOrEqual(20);
  });

  it("uses only real columns in every audit_logs / security_events insert", () => {
    const violations: string[] = [];
    for (const stmt of inserts) {
      const allowed = stmt.table === "audit_logs" ? auditCols : securityCols;
      for (const col of stmt.columns) {
        if (!allowed.has(col)) violations.push(`${stmt.file}: public.${stmt.table}.${col} does not exist`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("always supplies request_contour and only valid contour/outcome literals for audit_logs", () => {
    const violations: string[] = [];
    for (const stmt of inserts.filter((i) => i.table === "audit_logs")) {
      if (!stmt.columns.includes("request_contour")) {
        violations.push(`${stmt.file}: audit_logs insert missing request_contour`);
      }
      const literals = [...stmt.valuesText.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
      const contourIdx = stmt.columns.indexOf("request_contour");
      const firstValue = stmt.valuesText.split(",")[contourIdx]?.trim() ?? "";
      const contourLiteral = firstValue.match(/^'([a-z_]+)'$/)?.[1];
      if (contourLiteral && !contours.has(contourLiteral)) {
        violations.push(`${stmt.file}: invalid request_contour '${contourLiteral}'`);
      }
      for (const lit of literals) {
        if (["not_found", "error", "ok", "allowed"].includes(lit)) {
          violations.push(`${stmt.file}: invalid outcome-like literal '${lit}'`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("casts reused CASE WHEN $n parameters explicitly to prevent PG17 42P08 errors", () => {
    const violations: string[] = [];
    for (const name of fs.readdirSync(srcDir)) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      const content = fs.readFileSync(path.join(srcDir, name), "utf8");
      const matches = [...content.matchAll(/case\s+when\s+\$(\d+)\s*=\s*'/gi)];
      for (const m of matches) {
        violations.push(`${name}: untyped CASE WHEN $${m[1]} = '...' (cast $${m[1]}::text)`);
      }
    }
    expect(violations).toEqual([]);
  });
});
