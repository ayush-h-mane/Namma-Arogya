import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PatientV3Panel } from "../components/v3/PatientV3Panel";

afterEach(() => vi.restoreAllMocks());

it("shows pending notifications as read and rolls back only the failed row", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const items = ["first", "second"].map((id) => ({ id, title: id, is_read: false }));
  const responses = new Map<string, (response: Response) => void>();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/read")) {
      return new Promise<Response>((resolve) => responses.set(path.split("/").at(-2)!, resolve));
    }
    return Response.json({ items: path.endsWith("/notifications") ? items : [] });
  });

  render(<QueryClientProvider client={client}><PatientV3Panel /></QueryClientProvider>);
  expect(screen.getAllByTestId("inline-skeleton").length).toBeGreaterThan(0);
  const buttons = await screen.findAllByRole("button", { name: "Mark Read" });
  buttons.forEach((button) => fireEvent.click(button));
  await waitFor(() => expect(responses.size).toBe(2));
  expect(await screen.findAllByRole("button", { name: "Read" })).toHaveLength(2);

  responses.get("second")!(Response.json({ ...items[1], is_read: true }));
  responses.get("first")!(Response.json({ detail: "Failed" }, { status: 500 }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not mark as read");
  expect(buttons[0]).toBeEnabled();
  expect(buttons[1]).toBeDisabled();
  client.clear();
});
