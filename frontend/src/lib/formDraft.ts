import { getApiBaseUrl } from "./apiClient";

export type DraftFields = Record<string, unknown>;
export type DraftStatus = "idle" | "pending" | "saved" | "recover" | "choose" | "error" | "conflict";
interface Snapshot {
  owner: string;
  revision: string | null;
  fields?: DraftFields;
}

export interface DraftScope {
  portal: string;
  form: string;
  clinic: string;
  context: string;
}

/** One writer per mounted editor. Serialize saves so a late response cannot
 * overwrite newer typing or resurrect a successfully submitted draft. */
export class FormDraft {
  private remote?: Snapshot;
  private pending?: DraftFields | null;
  private busy = false;
  private conflict = false;
  private timer?: ReturnType<typeof setTimeout>;
  private offer = false;
  private closed = false;
  private editNumber = 0;

  constructor(private scope: DraftScope, private notify: (state: DraftStatus) => void) {}

  private async request(action: "read" | "save" | "discard", fields?: DraftFields) {
    const response = await fetch(getApiBaseUrl() + "/api/v1/profile/drafts", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      keepalive: action !== "read",
      headers: { "Content-Type": "application/json", "X-Draft-Request": "1" },
      body: JSON.stringify({
        ...this.scope, action, fields,
        owner: this.remote?.owner, revision: this.remote?.revision,
      }),
    });
    if (response.status === 409) this.conflict = true;
    if (!response.ok) throw new Error("Draft unavailable");
    const snapshot = await response.json() as Snapshot;
    if (!snapshot.owner) throw new Error("Draft identity missing");
    return snapshot;
  }

  change(fields: DraftFields) {
    if (this.closed) return;
    this.editNumber++;
    this.pending = fields;
    if (this.conflict) return;
    if (this.offer) {
      this.notify("choose");
      return;
    }
    this.notify("pending");
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 800);
  }

  recover() {
    if (!this.offer) return;
    this.offer = false;
    this.pending = undefined;
    this.notify("saved");
    return this.remote?.fields;
  }

  keepEdits = () => {
    this.offer = false;
    this.notify("pending");
    void this.flush();
  };

  onSubmitted() {
    const submitted = this.editNumber;
    return () => {
      // A slow response must never delete edits made after submission.
      if (!this.closed && submitted === this.editNumber && !this.conflict) this.discard();
    };
  }

  discard = () => {
    this.offer = false;
    this.pending = null;
    void this.flush();
  };

  get unsaved() {
    return this.pending !== undefined || (this.busy && !!this.remote);
  }

  flush = async () => {
    if (this.closed || this.busy || this.conflict || this.offer) return;
    clearTimeout(this.timer);
    this.busy = true;
    try {
      if (!this.remote) {
        this.remote = await this.request("read");
        if (this.remote.fields && this.pending !== null) {
          this.offer = true;
          this.notify(this.pending ? "choose" : "recover");
          return;
        }
        if (this.pending === undefined) this.notify("idle");
      }
      while (!this.closed && this.pending !== undefined) {
        const fields = this.pending;
        if (fields || this.remote.revision) {
          this.remote = fields ? await this.request("save", fields) : await this.request("discard");
        }
        if (this.pending === fields) {
          this.pending = undefined;
          this.notify(fields ? "saved" : "idle");
        }
      }
    } catch {
      this.notify(this.conflict ? "conflict" : "error");
    } finally {
      this.busy = false;
    }
  };

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.pending = undefined;
    this.remote = undefined;
  }
}
