import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { decryptSensitiveField, encryptSensitiveField, isEncryptedField } from "./fieldCrypto.js";
import { getSharedPool } from "./repository.js";

const scalar = z.union([z.string().max(16000), z.number().finite()]);
const fields = z.record(
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/).refine(
    (key) => !/password|secret|token|otp|consent|signature|pinCode|cvv|cardNumber/i.test(key),
  ),
  z.union([scalar, z.array(z.object({
    description: z.string().max(2000),
    category: z.string().max(100),
    quantity: z.number().finite(),
    unitPriceRupees: z.string().max(100),
    gstRateBps: z.number().finite(),
  }).strict()).max(100)]),
);

export const draftSchema = z.object({
  portal: z.enum(["portal", "c", "owner", "nurse", "manager", "reception", "lab", "pharmacy", "insurance", "platform"]),
  form: z.string().regex(/^[A-Za-z0-9-]{1,80}$/),
  clinic: z.string().max(150),
  context: z.string().max(500),
  action: z.enum(["read", "save", "discard"]),
  owner: z.string().length(64).optional(),
  revision: z.string().uuid().nullable().optional(),
  fields: fields.optional(),
}).strict();

export type DraftInput = z.infer<typeof draftSchema>;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function hasDraftGrant(actor: string, clinicId: string, context: string) {
  // Row-specific doctor forms encode [patientId, recordId].
  let patient: unknown = context;
  if (context.startsWith("[")) {
    try {
      patient = JSON.parse(context)[0];
    } catch {
      return false;
    }
  }
  if (typeof patient !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(patient)) return false;
  const pool = await getSharedPool();
  const result = await pool.query(
    `SELECT 1 FROM public.patient_access_grants g JOIN public.patients p ON p.id=g.patient_id
     WHERE g.patient_id=$1 AND g.clinic_id=$2 AND g.doctor_user_id=$3
       AND g.revoked_at IS NULL AND g.expires_at>now() AND p.status='active' LIMIT 1`,
    [patient, clinicId, actor],
  );
  return result.rows.length > 0;
}

export async function accessDraft(
  actor: string, input: DraftInput, pool: Pick<Pool, "query"> | undefined = undefined,
) {
  const scope = hash(JSON.stringify([input.portal, input.clinic, input.form, input.context]));
  const purpose = "private-form-v1:" + hash(JSON.stringify([actor, scope]));
  const owner = hash(purpose);
  const conflict = { status: 409, body: { code: "DRAFT_CONFLICT" } };
  if (input.action !== "read" && owner !== input.owner) return conflict;
  const db = pool ?? await getSharedPool();
  if (input.action === "read") {
    const { rows } = await db.query<{ revision: string; ciphertext: string }>(
      `SELECT revision, ciphertext FROM public.private_form_drafts
       WHERE actor_id=$1 AND scope_hash=$2 AND expires_at>now()`, [actor, scope],
    );
    const row = rows[0];
    if (!row) return { status: 200, body: { owner, revision: null } };
    if (!isEncryptedField(row.ciphertext)) throw new Error("Invalid draft envelope");
    const data = fields.parse(JSON.parse(decryptSensitiveField(row.ciphertext, purpose)!));
    return { status: 200, body: { owner, revision: row.revision, fields: data } };
  }
  if (input.action === "discard") {
    const result = await db.query(
      "DELETE FROM public.private_form_drafts WHERE actor_id=$1 AND scope_hash=$2 AND revision=$3",
      [actor, scope, input.revision],
    );
    return result.rowCount ? { status: 200, body: { owner, revision: null } } : conflict;
  }
  if (!input.fields || Buffer.byteLength(JSON.stringify(input.fields)) > 48000) {
    return { status: 413, body: { code: "DRAFT_SIZE" } };
  }
  const ciphertext = encryptSensitiveField(JSON.stringify(input.fields), purpose);
  if (!ciphertext || !isEncryptedField(ciphertext)) {
    return { status: 503, body: { code: "DRAFT_ENCRYPTION_UNAVAILABLE" } };
  }
  // Compare-and-swap protects simultaneous tabs and late writes after discard.
  const revision = randomUUID();
  const params = [actor, scope, revision, ciphertext];
  const result = input.revision
    ? await db.query(
        `UPDATE public.private_form_drafts SET revision=$3, ciphertext=$4, expires_at=now()+interval '24 hours'
         WHERE actor_id=$1 AND scope_hash=$2 AND revision=$5 AND expires_at>now()`,
        [...params, input.revision],
      )
    : await db.query(
        `INSERT INTO public.private_form_drafts AS d (actor_id, scope_hash, revision, ciphertext)
         VALUES ($1,$2,$3,$4) ON CONFLICT (actor_id,scope_hash) DO UPDATE SET
         ciphertext=excluded.ciphertext, revision=excluded.revision, expires_at=excluded.expires_at
         WHERE d.expires_at<=now()`, params,
      );
  if (!result.rowCount) return conflict;
  await db.query("DELETE FROM public.private_form_drafts WHERE expires_at<=now()");
  return { status: 200, body: { owner, revision } };
}
