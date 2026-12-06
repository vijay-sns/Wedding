import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * SERVER-ONLY Supabase client using the service-role key (bypasses RLS).
 *
 *  - `import "server-only"` makes the build fail if this file is ever imported from a Client Component.
 *  - The key comes from SUPABASE_SERVICE_ROLE_KEY — never prefix it with NEXT_PUBLIC_, never commit it.
 *    (Supabase's newer "secret" API key, sb_secret_…, works here too.)
 *  - Only the API routes (app/api/**) and lib/rate-limit.ts use it. The public page keeps using the
 *    read-only anon client from lib/supabase.ts.
 */

const PLACEHOLDER = /YOUR-PROJECT-REF|your-service-role-key-here|your-anon-key-here/;

export class AdminNotConfiguredError extends Error {
  constructor(name: string) {
    super(
      `Supabase is not configured: set ${name} (see .env.example). // TODO: configure Supabase credentials`,
    );
    this.name = "AdminNotConfiguredError";
  }
}

function required(name: string): string {
  const v = process.env[name];
  if (!v || PLACEHOLDER.test(v)) throw new AdminNotConfiguredError(name);
  return v;
}

/** True when both the URL and the service-role key look like real values (does not validate them). */
export function isAdminConfigured(): boolean {
  try {
    required("NEXT_PUBLIC_SUPABASE_URL");
    required("SUPABASE_SERVICE_ROLE_KEY");
    return true;
  } catch {
    return false;
  }
}

/** The raw service-role key, for deriving HMAC subkeys (ticket signing, IP hashing). Never send it anywhere. */
export function getServiceRoleKey(): string {
  return required("SUPABASE_SERVICE_ROLE_KEY");
}

let admin: SupabaseClient | undefined;

/** Lazily created so `next build` works with placeholder env. Throws AdminNotConfiguredError if unset. */
export function getAdminClient(): SupabaseClient {
  if (!admin) {
    admin = createClient(required("NEXT_PUBLIC_SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return admin;
}
