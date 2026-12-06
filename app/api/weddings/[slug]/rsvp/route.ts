import { NextResponse } from "next/server";
import { getAnonClient } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request.");
  }

  const guestName = typeof body.guest_name === "string" ? body.guest_name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const attending = body.attending;
  const guestCount = Number(body.guest_count ?? 1);

  if (!guestName || guestName.length > 200) return fail("Please enter your name.");
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return fail("That doesn't look like a valid email.");
  }
  if (typeof attending !== "boolean") return fail("Please tell us if you can make it.");
  if (!Number.isInteger(guestCount) || guestCount < 0 || guestCount > 20) {
    return fail("Guest count must be between 0 and 20.");
  }
  if (message.length > 2000) return fail("Your message is too long.");

  let supabase;
  try {
    supabase = getAnonClient();
  } catch (e) {
    console.error(e);
    // TODO: configure Supabase credentials (.env.local / Vercel env vars) — see .env.example
    return fail("Supabase is not configured. Add your project URL and anon key to .env.local.", 500);
  }

  const { data: wedding, error: findError } = await supabase
    .from("weddings")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();
  if (findError) {
    console.error("RSVP wedding lookup failed:", findError);
    return fail("Could not send your RSVP. Please try again.", 500);
  }
  if (!wedding) return fail("Wedding not found.", 404);

  const { error } = await supabase.from("rsvps").insert({
    wedding_id: wedding.id,
    guest_name: guestName,
    email: email || null,
    attending,
    guest_count: attending ? guestCount : 0,
    message: message || null,
  });
  if (error) {
    console.error("RSVP insert failed:", error);
    return fail("Could not send your RSVP. Please try again.", 500);
  }
  return NextResponse.json({ ok: true });
}
