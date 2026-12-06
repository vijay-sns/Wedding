import { NextResponse } from "next/server";

export function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

/** Reads a JSON body with a hard size cap (checked on content-length AND on the actual text). */
export async function readJson(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return { ok: false, status: 413, error: "Request is too large." };
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return { ok: false, status: 400, error: "Invalid request." };
  }
  if (raw.length > maxBytes) return { ok: false, status: 413, error: "Request is too large." };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, error: "Invalid request." };
  }
}
