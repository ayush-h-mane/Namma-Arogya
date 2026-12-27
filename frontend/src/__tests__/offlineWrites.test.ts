import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { createNammaArogyaQueryClient } from "../lib/queryClient";

afterEach(() => {
  clearAuthMemory();
  vi.restoreAllMocks();
});

function write(key: string, value = 1) {
  return apiRequest("/test", {
    method: "POST", headers: { "Idempotency-Key": key }, body: { value },
  });
}

it("rejects offline writes instead of queuing them for reconnect", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const fetch = vi.spyOn(globalThis, "fetch");
  expect(createNammaArogyaQueryClient().getDefaultOptions().mutations?.networkMode).toBe("always");
  await expect(write("one")).rejects.toMatchObject({ code: "OFFLINE" });
  expect(fetch).not.toHaveBeenCalled();
});

it("shares in-flight submissions and reuses the key only for an interrupted identical write", async () => {
  const keys: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    keys.push(new Headers(init?.headers).get("Idempotency-Key")!);
    if (keys.length === 1) throw new TypeError("Disconnected");
    return Response.json({ ok: true });
  });
  const first = write("one");
  expect(write("double-click")).toBe(first);
  await expect(first).rejects.toMatchObject({ code: "WRITE_UNCONFIRMED" });
  await write("changed", 2);
  await write("retry");
  await write("new");
  expect(keys).toEqual(["one", "changed", "one", "new"]);
});

it("does not carry a retry key into another session", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  await expect(write("old")).rejects.toThrow();
  clearAuthMemory();
  await write("new");
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("Idempotency-Key")).toBe("new");
});
