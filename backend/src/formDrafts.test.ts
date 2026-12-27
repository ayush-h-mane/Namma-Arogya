import { afterEach, expect, it, vi } from "vitest";
import { accessDraft, draftSchema, type DraftInput } from "./formDrafts.js";

afterEach(() => { vi.unstubAllEnvs(); });
const input: DraftInput = {
  portal: "portal", form: "appointment", clinic: "", context: "", action: "read",
};

it("encrypts the contents, binds them to the author and context, and checks revisions", async () => {
  vi.stubEnv("DATA_ENCRYPTION_KEY", "synthetic-test-key-for-drafts-only");
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  const db = { query };
  const { owner } = (await accessDraft("person", input, db)).body;
  const save: DraftInput = { ...input, action: "save", owner, fields: { notes: "sample notes" } };
  expect((await accessDraft("someone-else", save, db)).status).toBe(409);
  expect((await accessDraft("person", { ...save, context: "another" }, db)).status).toBe(409);
  expect(query).toHaveBeenCalledTimes(1);
  query.mockResolvedValueOnce({ rowCount: 1 });
  const result = await accessDraft("person", save, db);
  expect(result.status).toBe(200);
  const ciphertext = query.mock.calls[1]![1][3];
  expect(ciphertext).toMatch(/^enc:v1:/);
  expect(ciphertext).not.toContain("sample notes");
  const row = { revision: result.body.revision, ciphertext };
  query.mockResolvedValueOnce({ rows: [row] });
  expect((await accessDraft("person", input, db)).body.fields).toEqual(save.fields);
  query.mockResolvedValueOnce({ rows: [row] });
  await expect(accessDraft("someone-else", input, db)).rejects.toThrow();
  expect((await accessDraft("person", { ...save, revision: row.revision }, db)).status).toBe(409);
});

it("rejects credentials, consent flags and plaintext fallback", async () => {
  for (const fields of [{ docPassword: "abc" }, { otp: "12345" }, { consent: "yes" }, { finalize: true }]) {
    expect(draftSchema.safeParse({ ...input, action: "save", fields }).success).toBe(false);
  }
  vi.stubEnv("DATA_ENCRYPTION_KEY", "");
  vi.stubEnv("REQUIRE_FIELD_ENCRYPTION", "false");
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  const { owner } = (await accessDraft("person", input, db)).body;
  const response = await accessDraft("person", { ...input, owner, action: "save", fields: { notes: "test" } }, db);
  expect(response.status).toBe(503);
  expect(db.query).toHaveBeenCalledTimes(1);
});
