import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { subscribeAuthMemory } from "../lib/authMemory";
import { FormDraft, type DraftStatus } from "../lib/formDraft";

// Explicit bindings only. Never inspect the DOM for passwords, files, OTPs or consent.
type Bindings = Record<string, readonly [unknown, (value: never) => void]>;
type Props = Omit<ComponentProps<"form">, "onSubmit"> & {
  draft: string;
  clinic?: string;
  context?: string;
  fields: Bindings;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<boolean | void>;
};

export function DraftForm(props: Props) {
  return <Editor key={JSON.stringify([props.draft, props.clinic, props.context])} {...props} />;
}

function Editor({ draft, clinic = "", context = "", fields, onSubmit, children, ...props }: Props) {
  const { t } = useTranslation();
  const client = useContext(QueryClientContext);
  const [status, setStatus] = useState<DraftStatus>("idle");
  const writer = useRef<FormDraft | null>(null);
  const editing = useRef(false);
  const values = Object.fromEntries(Object.entries(fields).map(([name, [value]]) => [name, value]));
  const serialized = JSON.stringify(values);
  const previous = useRef(serialized);

  useEffect(() => {
    const portal = window.location.pathname.split("/")[1];
    if (!portal || !client) return;
    const session = new FormDraft({ portal, form: draft, clinic, context }, setStatus);
    writer.current = session;
    const start = draft === "discharge" ? undefined : setTimeout(session.flush, 0);
    const hidden = () => {
      if (document.visibilityState === "hidden" && session.unsaved) void session.flush();
    };
    const leaving = (e: BeforeUnloadEvent) => {
      if (!session.unsaved) return;
      void session.flush();
      e.preventDefault();
      e.returnValue = true;
    };
    const unsubscribe = subscribeAuthMemory(() => session.close());
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pagehide", session.flush);
    window.addEventListener("online", session.flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      clearTimeout(start);
      unsubscribe();
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pagehide", session.flush);
      window.removeEventListener("online", session.flush);
      document.removeEventListener("visibilitychange", hidden);
      if (session.unsaved) void session.flush();
      writer.current = null;
    };
  }, [client, draft, clinic, context]);

  useLayoutEffect(() => {
    if (editing.current && previous.current !== serialized) writer.current?.change(values);
    previous.current = serialized;
    editing.current = false;
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    editing.current = false;
    const session = writer.current;
    if (!session || !client) return onSubmit(event);
    const complete = session.onSubmitted();
    // Observe just the mutation started synchronously by this submit handler.
    // Its success can unmount this form before the next React render.
    const cache = client.getMutationCache();
    const stop = cache.subscribe((entry) => {
      if (entry.type !== "added") return;
      stop();
      const done = cache.subscribe((update) => {
        if (update.mutation !== entry.mutation) return;
        if (update.type === "removed") done();
        if (update.type !== "updated") return;
        if (update.action.type === "success") complete();
        if (update.action.type === "success" || update.action.type === "error") done();
      });
    });
    try {
      const result = onSubmit(event);
      if (result) void result.then((saved) => { if (saved) complete(); });
    } finally {
      stop();
    }
  }

  function restore() {
    const data = writer.current?.recover();
    if (!data) return;
    editing.current = false;
    for (const [name, [current, set]] of Object.entries(fields)) {
      const saved = data[name];
      if (typeof current === typeof saved && Array.isArray(current) === Array.isArray(saved)) {
        set(saved as never);
      }
    }
  }

  return (
    <form {...props} onSubmit={submit}
      onFocusCapture={() => { if (draft === "discharge" && status === "idle") void writer.current?.flush(); }}
      onClickCapture={(event) => {
        if (draft === "bill" && (event.target as Element).closest("button[type=button]")) editing.current = true;
      }}
      onChangeCapture={() => { editing.current = true; }}>
      {status !== "idle" && (
        <div className="cs-draft-feedback" role="status">
          <span>{t("draft." + status)}</span>
          {(status === "recover" || status === "choose") && (
            <button type="button" className="cs-btn cs-btn-secondary" onClick={restore}>{t("draft.restore")}</button>
          )}
          {status === "choose" && (
            <button type="button" className="cs-btn cs-btn-quiet" onClick={() => writer.current?.keepEdits()}>
              {t("draft.keep")}
            </button>
          )}
          {(status === "recover" || status === "saved") && (
            <button type="button" className="cs-btn cs-btn-quiet" onClick={() => writer.current?.discard()}>
              {t("draft.discard")}
            </button>
          )}
          {status === "error" && (
            <button type="button" className="cs-btn cs-btn-quiet" onClick={() => void writer.current?.flush()}>
              {t("draft.retry")}
            </button>
          )}
        </div>
      )}
      {children}
    </form>
  );
}
