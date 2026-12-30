import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { PostgresPatientRepository } from "../../backend/dist/repository.js";

// This process only uses a disposable in-memory database and a per-run key.
process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.REQUIRE_FIELD_ENCRYPTION = "true";

test("patient updates and access policies on the migrated schema", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  // Emulate the platform auth objects that exist before the first app migration.
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE TABLE auth."user"(id text PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.uid', true) $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
  `);
  const files = (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort();
  assert(files.includes("20261229100000_emergency_phone_ciphertext.sql"));
  for (const file of files) {
    await db.exec(await readFile("migrations/" + file, "utf8"));
  }
  await db.exec(`
    INSERT INTO auth."user" VALUES ('patient-a'), ('patient-b'), ('staff');
    INSERT INTO patients(user_id, namma_arogya_id, full_name, contact_number, permanent_address)
      VALUES ('patient-a','NA-7K4M-9P2X-Q','Test A','0000000001','Test address'),
             ('patient-b','NA-7K4M-9P2X-R','Test B','0000000002','Test address');
    INSERT INTO clinics(slug,clinic_code,name)
      VALUES ('alpha','A','Alpha'), ('beta','B','Beta'), ('gamma','C','Gamma');
    INSERT INTO clinic_memberships(clinic_id,user_id,role_code,status)
      SELECT id,'staff','nurse',CASE WHEN slug='beta' THEN 'revoked' ELSE 'active' END
      FROM clinics WHERE slug <> 'gamma';
  `);

  await t.test("add, replace and clear encrypted emergency contact", async () => {
    const repo = new PostgresPatientRepository();
    // Adapt pg.Pool to PGlite without changing production connection handling.
    repo.getPool = async () => ({ connect: async () => ({ query: db.query.bind(db), release() {} }) });
    for (const [name, phone] of [["Test One", "+919900112233"], ["Test Two", "9900112244"], [null, null]]) {
      const profile = await repo.updatePatientProfile({
        userId: "patient-a", email: "test@example.invalid", requestId: "test", clientIp: null,
        emergencyContactName: name, emergencyContactPhone: phone,
      });
      assert.equal(profile.emergency_contact_name, name);
      assert.equal(profile.emergency_contact_phone, phone);
      const { rows } = await db.query("SELECT emergency_contact_phone AS phone FROM patients ORDER BY user_id");
      if (phone) {
        assert(rows[0].phone.length > 20);
        assert(!rows[0].phone.includes(phone));
      } else assert.equal(rows[0].phone, null);
      assert.equal(rows[1].phone, null);
    }
  });

  await t.test("authenticated patients see only themselves, staff see only active clinics", async () => {
    await db.exec("SET ROLE authenticated; SET test.uid = 'patient-a'");
    const patients = () => db.query("SELECT user_id FROM patients");
    const clinics = () => db.query("SELECT slug FROM clinics");
    assert.deepEqual((await patients()).rows, [{ user_id: "patient-a" }]);
    assert.deepEqual((await clinics()).rows, []);
    await db.exec("SET test.uid = 'staff'");
    assert.deepEqual((await patients()).rows, []);
    assert.deepEqual((await clinics()).rows, [{ slug: "alpha" }]);
  });
});
