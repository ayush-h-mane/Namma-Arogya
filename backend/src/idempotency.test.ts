import { expect, it, vi } from "vitest";
import { executeIdempotent, InMemoryIdempotencyStore } from "./idempotency.js";

it("reserves a write before execution and replays the completed result", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const execute = vi.fn(async () => {
    await wait;
    return { statusCode: 201, body: { id: "saved" } };
  });
  const input = {
    store: new InMemoryIdempotencyStore(), actorUserId: "test", idempotencyKey: "same",
    method: "POST", routePath: "/test", body: { value: 1 }, execute,
  };
  const original = executeIdempotent(input);
  await expect(executeIdempotent(input)).rejects.toMatchObject({ code: "WRITE_IN_PROGRESS" });
  await expect(executeIdempotent({ ...input, body: { value: 2 } }))
    .rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
  finish();
  await original;
  await expect(executeIdempotent(input)).resolves.toMatchObject({ replayed: true, body: { id: "saved" } });
  expect(execute).toHaveBeenCalledTimes(1);
});
