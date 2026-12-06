import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const PHOTO_BUCKET = "wedding-photos";

export type Wedding = {
  id: string;
  slug: string;
  names: string[];
  event_date: string;
  venue: string | null;
  story: string | null;
  song_url: string | null;
  photo_paths: string[] | null;
  created_at: string;
};

export type WeddingEvent = {
  id: string;
  wedding_id: string;
  title: string;
  starts_at: string | null;
  location: string | null;
  description: string | null;
  sort: number;
};

// TODO: configure Supabase credentials — real values go in .env.local (local) and Vercel
// environment variables (production). See .env.example and README.md.
function required(name: string): string {
  const v = process.env[name];
  if (!v || /YOUR-PROJECT-REF|your-anon-key-here/.test(v)) {
    throw new Error(
      `Supabase is not configured: set ${name} (see .env.example). // TODO: configure Supabase credentials`,
    );
  }
  return v;
}

let anon: SupabaseClient | undefined;

/**
 * The ONLY Supabase client in this app: uses the publishable anon key.
 * Everything it can do is bounded by RLS + storage policies in supabase/schema.sql.
 * Created lazily so builds don't need real credentials.
 */
export function getAnonClient(): SupabaseClient {
  if (!anon) {
    anon = createClient(
      required("NEXT_PUBLIC_SUPABASE_URL"),
      required("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
  }
  return anon;
}
