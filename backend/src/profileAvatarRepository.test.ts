import { expect, it, vi } from "vitest";
import { PostgresProfileAvatarRepository } from "./profileAvatarRepository.js";

const client = vi.hoisted(() => ({
  query: vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [], rowCount: 1 })),
  release: vi.fn(),
}));
vi.mock("./repository.js", () => ({ getSharedPool: async () => ({ connect: async () => client }) }));

const uuid = "d260cd15-4c3f-4a30-a2cf-42b1273b2a41";
it.each([["auth-text-id", null], [uuid, uuid]])("audits avatar changes for %s", async (userId, resourceId) => {
  client.query.mockClear();
  const repo = new PostgresProfileAvatarRepository();
  const params = { userId: userId!, requestId: "test", clientIp: null };
  await repo.upsertAvatar({ ...params, mimeType: "image/png", imageBase64: "YWJj", byteSize: 3, sha256Hex: "a".repeat(64) });
  await repo.getAvatar(params.userId);
  await repo.deleteAvatar(params);
  const calls = client.query.mock.calls;
  const audits = calls.filter(([sql]) => sql.includes("INSERT INTO public.audit_logs"));
  expect(audits).toHaveLength(2);
  for (const [, values] of audits) {
    expect(values?.[0]).toBe(userId);
    expect(values?.[3]).toBe(resourceId);
  }
  expect(calls.filter(([sql]) => sql.includes("set_config"))).toHaveLength(3);
  expect(calls.filter(([sql]) => sql === "COMMIT")).toHaveLength(3);
});
