import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import { assertEquals, assertRejects } from "jsr:@std/assert@1";

Deno.test("OTP 密文存储的账号隔离、原子修订号及重复迁移", async () => {
  const db = await PGlite.create();
  const alice = "00000000-0000-0000-0000-000000000001";
  const bob = "00000000-0000-0000-0000-000000000002";
  const payload = { version: 1, kdf: "PBKDF2-SHA256", iterations: 600000, salt: "A".repeat(24), iv: "B".repeat(16), ciphertext: "C".repeat(64) };
  const save = (owner: string, revision: number, value = payload) => db.query<{ revision: string; payload: unknown }>(
    "select * from public.save_otp_vault($1::uuid,$2::bigint,$3::jsonb)", [owner, revision, JSON.stringify(value)]
  );
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      grant usage on schema auth to authenticated, anon;
      insert into auth.users values ('${alice}'),('${bob}');
    `);
    const sql = await Deno.readTextFile(new URL("../../migrations/20261122_otp_vaults.sql", import.meta.url));
    await db.exec(sql);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${alice}',false)`);
    assertEquals((await save(alice, 0)).rows.length, 1);
    assertEquals((await save(alice, 0)).rows.length, 0);
    assertEquals((await save(alice, 7)).rows.length, 0);
    const second = await save(alice, 1);
    assertEquals(Number(second.rows[0].revision), 2);
    assertEquals(second.rows[0].payload, payload);
    await assertRejects(() => save(bob, 0), Error, "owner mismatch");
    await assertRejects(() => save(alice, -1), Error, "Invalid OTP vault revision");
    await assertRejects(() => save(alice, 2, { ...payload, iterations: 1 }), Error, "Invalid encrypted OTP vault");
    await assertRejects(() => db.query("select * from public.save_otp_vault($1,2,$2)", [alice, JSON.stringify({ ...payload, secret: "plaintext must not be accepted" })]), Error, "Invalid encrypted OTP vault");
    await assertRejects(() => db.exec("update public.otp_vaults set revision=99"), Error, "permission denied");
    await assertRejects(() => db.exec("delete from public.otp_vaults"), Error, "permission denied");
    await db.exec(`select set_config('request.jwt.claim.sub','${bob}',false)`);
    assertEquals((await db.query("select * from public.otp_vaults")).rows.length, 0);
    await assertRejects(() => save(alice, 2), Error, "owner mismatch");
    assertEquals((await save(bob, 0)).rows.length, 1);
    assertEquals((await db.query("select * from public.otp_vaults")).rows.length, 1);
    await db.exec("reset role");
    await db.exec(sql);
    assertEquals((await db.query("select count(*)::int as count from public.otp_vaults")).rows, [{ count: 2 }]);
    await db.exec("set role anon");
    await assertRejects(() => db.exec("select * from public.otp_vaults"), Error, "permission denied");
    await assertRejects(() => save(alice, 0), Error, "permission denied");
  } finally { await db.close(); }
});

Deno.test("密码和 TOTP 的可选备注校验、旧格式兼容、权限与重复迁移", async () => {
  const db = await PGlite.create();
  const alice = "00000000-0000-0000-0000-000000000001";
  const bob = "00000000-0000-0000-0000-000000000002";
  let revision = 0;
  const save = (value: unknown, owner = alice, expected = revision) => db.query<{ revision: string; payload: unknown }>(
    "select * from public.save_otp_vault($1::uuid,$2::bigint,$3::jsonb)", [owner, expected, JSON.stringify(value)]
  );
  const accept = async (value: unknown) => {
    const result = await save(value);
    assertEquals(result.rows.length, 1);
    assertEquals(Number(result.rows[0].revision), ++revision);
    assertEquals(result.rows[0].payload, value);
  };
  const document = (item: unknown) => ({ version: 2, items: [item] });
  const fields = { id: "key", updatedAt: "2026-12-09T04:00:00.000Z", issuer: "Example", account: "user" };
  const secret = { ...fields, kind: "secret", secret: "  Password!123  " };
  const totp = { ...fields, kind: "totp", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1", digits: 6, period: 30 };
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      grant usage on schema auth to authenticated, anon;
      insert into auth.users values ('${alice}'),('${bob}');
    `);
    const migrations = await Promise.all([
      "20261122_otp_vaults.sql", "20261127_otp_saved_secrets.sql", "20261209_otp_entry_notes.sql"
    ].map(name => Deno.readTextFile(new URL(`../../migrations/${name}`, import.meta.url))));
    for (const sql of migrations) await db.exec(sql);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${alice}',false)`);
    for (const item of [secret, totp]) {
      for (const note of [undefined, "登录用途", "备".repeat(80)]) {
        await accept(document(note === undefined ? item : { ...item, note }));
      }
      for (const note of ["", "   ", "备".repeat(81), null, 42, true, [], {}]) {
        await assertRejects(() => save(document({ ...item, note })), Error, "Invalid saved key");
      }
    }
    await accept({ version: 2, items: [{ ...secret, note: "登录用途" }, { ...totp, id: "otp", note: "二步验证" }] });
    const tombstone = { id: "key", updatedAt: fields.updatedAt, deleted: true };
    for (const note of ["备注", "", null]) {
      await assertRejects(() => save(document({ ...tombstone, note })), Error, "Invalid OTP vault deletion");
    }
    await accept(document(tombstone));
    await assertRejects(() => save(document({ ...secret, extra: "unknown" })), Error, "Invalid saved key");
    await accept({ version: 1, kdf: "PBKDF2-SHA256", iterations: 600000, salt: "A".repeat(24), iv: "B".repeat(16), ciphertext: "C".repeat(64) });
    const finalPayload = document({ ...totp, note: "保留备注" });
    await accept(finalPayload);
    assertEquals((await save(finalPayload, alice, 0)).rows.length, 0);
    assertEquals((await save(finalPayload, alice, revision - 1)).rows.length, 0);
    await assertRejects(() => save(finalPayload, bob), Error, "owner mismatch");
    await assertRejects(() => save(finalPayload, alice, -1), Error, "Invalid OTP vault revision");
    await assertRejects(() => db.exec("insert into public.otp_vaults (user_id,payload) values (auth.uid(),'{}')"), Error, "permission denied");
    await assertRejects(() => db.exec("update public.otp_vaults set revision=99"), Error, "permission denied");
    await assertRejects(() => db.exec("delete from public.otp_vaults"), Error, "permission denied");
    await db.exec(`select set_config('request.jwt.claim.sub','${bob}',false)`);
    assertEquals((await db.query("select * from public.otp_vaults")).rows.length, 0);
    await assertRejects(() => save(finalPayload), Error, "owner mismatch");
    await db.exec("reset role");
    for (const sql of migrations) await db.exec(sql);
    const repeated = await db.query<{ payload: unknown; revision: string }>("select payload, revision from public.otp_vaults");
    assertEquals(repeated.rows.length, 1);
    assertEquals(repeated.rows[0].payload, finalPayload);
    assertEquals(Number(repeated.rows[0].revision), revision);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${alice}',false)`);
    await accept(document({ ...secret, note: "重复迁移后" }));
    await db.exec("set role anon");
    await assertRejects(() => db.exec("select * from public.otp_vaults"), Error, "permission denied");
    await assertRejects(() => save(finalPayload), Error, "permission denied");
  } finally { await db.close(); }
});
