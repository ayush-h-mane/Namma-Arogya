import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DraftForm } from "../components/DraftForm";
import { FormDraft } from "../lib/formDraft";
import { initI18n } from "../lib/i18n";

const scope = { portal: "portal", form: "test", context: "", clinic: "" };
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

it("does not overwrite another tab's version or clear new edits after a late success", async () => {
  const status = vi.fn();
  const writer = new FormDraft(scope, status);
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ owner: "one", revision: "r1", fields: { text: "old" } }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }));
  await writer.flush();
  writer.change({ text: "new" });
  expect(status).toHaveBeenLastCalledWith("choose");
  expect(fetch).toHaveBeenCalledTimes(1);
  writer.recover();
  const complete = writer.onSubmitted();
  writer.change({ text: "later" });
  complete();
  await writer.flush();
  expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toMatchObject({
    revision: "r1", action: "save", fields: { text: "later" },
  });
  expect(status).toHaveBeenLastCalledWith("conflict");
  await writer.flush();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps edits after a network failure and retries only the draft", async () => {
  const status = vi.fn();
  const writer = new FormDraft(scope, status);
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ owner: "one", revision: null }))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({ owner: "one", revision: "saved" }));
  await writer.flush();
  writer.change({ text: "unsaved" });
  await writer.flush();
  expect(writer.unsaved).toBe(true);
  await writer.flush();
  expect(fetch.mock.calls[2]![1]?.body).toBe(fetch.mock.calls[1]![1]?.body);
  expect(status).toHaveBeenLastCalledWith("saved");
  expect(writer.unsaved).toBe(false);
});

it("prevents a late save from recreating a discarded draft", async () => {
  let finish!: (response: Response) => void;
  const saved = new Promise<Response>((resolve) => { finish = resolve; });
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ owner: "one", revision: null }))
    .mockReturnValueOnce(saved)
    .mockResolvedValueOnce(Response.json({ owner: "one", revision: null }));
  const writer = new FormDraft(scope, vi.fn());
  await writer.flush();
  writer.change({ text: "sample" });
  const saving = writer.flush();
  writer.discard();
  finish(Response.json({ owner: "one", revision: "r1" }));
  await saving;
  expect(JSON.parse(String(fetch.mock.calls[2]![1]?.body))).toMatchObject({ action: "discard", revision: "r1" });
});

it("offers recovery without submitting, excludes unbound secrets and removes the draft on success", async () => {
  initI18n();
  window.history.replaceState({}, "", "/portal");
  const requests: Array<{ action: string; fields?: unknown }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    return Response.json({ owner: "one", revision: "r1", fields: body.action === "read" ? { text: "previous" } : undefined });
  });
  const send = vi.fn(async () => true);
  function Form() {
    const [text, setText] = useState("");
    const mutation = useMutation({ mutationFn: send });
    return (
      <DraftForm draft="test" fields={{ text: [text, setText] }}
        onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} />
        <input type="password" defaultValue="excluded" />
        <button type="submit">Submit</button>
      </DraftForm>
    );
  }
  render(<QueryClientProvider client={new QueryClient()}><Form /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Restore draft"));
  expect(screen.getByRole("textbox")).toHaveValue("previous");
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "changed" } });
  window.dispatchEvent(new Event("pagehide"));
  await waitFor(() => expect(requests[1]?.fields).toEqual({ text: "changed" }));
  fireEvent.click(screen.getByText("Submit"));
  await waitFor(() => expect(requests[2]?.action).toBe("discard"));
  expect(send).toHaveBeenCalledTimes(1);
});
