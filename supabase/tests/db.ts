import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PGlite } from "@electric-sql/pglite"

const MIGRATIONS = join(__dirname, "..", "migrations")

// The parts of a Supabase project that the migrations build on: the API roles,
// the auth and storage schemas, pg_cron and the realtime publication. The
// default grants matter most. Supabase gives the API roles full access to every
// new table, so what a user can really do is decided by the migrations.
export const SUPABASE_BASE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as
    $$ select (auth.jwt() ->> 'sub')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;

  create schema storage;
  create table storage.buckets (
    id text primary key, name text not null, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:cardinality(string_to_array(name, '/')) - 1] $$;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects to anon, authenticated, service_role;

  create schema cron;
  create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;

  create publication supabase_realtime;
`

/** A fresh in-memory Postgres with every migration applied, in order. */
export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite()
  await db.exec(SUPABASE_BASE)
  for (const file of readdirSync(MIGRATIONS).sort()) {
    const sql = readFileSync(join(MIGRATIONS, file), "utf8")
    // pg_cron is a server extension; cron.schedule is stubbed above.
    await db.exec(sql.replace(/^create extension if not exists pg_cron;/im, ""))
  }
  return db
}

export type Account = { id: string; email: string }

/** Run one statement the way the API would for a signed-in account. */
export async function as<T = Record<string, unknown>>(
  db: PGlite,
  account: Account,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: account.id, email: account.email, role: "authenticated" }),
    ])
    await tx.exec("set local role authenticated")
    return (await tx.query<T>(sql, params)).rows
  })
}

/** Create an account the way sign-up does: the auth trigger adds the profile when a role was chosen. */
export async function signUp(db: PGlite, role: "client" | "editor" | null, email: string): Promise<Account> {
  const id = crypto.randomUUID()
  await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [
    id,
    email,
    role ? { role } : {},
  ])
  return { id, email }
}

/** Admin rights are only ever given by hand, by the database owner. */
export async function makeAdmin(db: PGlite, account: Account, adminRole = "super_admin") {
  await db.query("update users set role = 'admin', admin_role = $2 where id = $1", [account.id, adminRole])
}
