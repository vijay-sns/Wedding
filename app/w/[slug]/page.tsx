import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import RsvpForm from "@/components/RsvpForm";
import { getAnonClient, PHOTO_BUCKET, type Wedding, type WeddingEvent } from "@/lib/supabase";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

async function getWedding(slug: string): Promise<Wedding | null> {
  const { data, error } = await getAnonClient()
    .from("weddings")
    .select("id, slug, names, event_date, venue, story, song_url, photo_paths, created_at")
    .eq("slug", slug)
    .maybeSingle();
  if (error) {
    console.error("Fetch wedding failed:", error);
    return null;
  }
  return data as Wedding | null;
}

async function getEvents(weddingId: string): Promise<WeddingEvent[]> {
  const { data, error } = await getAnonClient()
    .from("wedding_events")
    .select("id, wedding_id, title, starts_at, location, description, sort")
    .eq("wedding_id", weddingId)
    .order("sort", { ascending: true });
  if (error) {
    console.error("Fetch events failed:", error);
    return [];
  }
  return (data ?? []) as WeddingEvent[];
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

// Dates/times are wall-clock values (no timezone conversion), so format in UTC.
function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}
function formatWhen(ts: string): string {
  return new Date(ts).toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC",
  });
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const w = await getWedding(slug);
  return { title: w ? `${joinNames(w.names)} · Keepsake` : "Keepsake" };
}

export default async function WeddingPage({ params }: Props) {
  const { slug } = await params;
  const wedding = await getWedding(slug);
  if (!wedding) notFound();

  const events = await getEvents(wedding.id);
  const storage = getAnonClient().storage.from(PHOTO_BUCKET);
  const photos = (wedding.photo_paths ?? []).map((p) => ({
    path: p,
    url: storage.getPublicUrl(p).data.publicUrl,
  }));
  const title = joinNames(wedding.names);

  return (
    <main className="tribute-main">
      <section className="tribute-card">
        <span className="eyebrow">Wedding</span>
        <h1>
          <em>{title}</em>
        </h1>
        <p className="tribute-date">{formatDate(wedding.event_date)}</p>
        {wedding.venue && <p className="tribute-venue">{wedding.venue}</p>}

        {wedding.story && <p className="tribute-story">{wedding.story}</p>}

        {photos.length > 0 && (
          <div className="tribute-photos">
            {photos.map((p, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={p.path} src={p.url} alt={`${title} photo ${i + 1}`} loading="lazy" />
            ))}
          </div>
        )}

        {events.length > 0 && (
          <>
            <h2 className="tribute-h2">Schedule</h2>
            <ol className="timeline">
              {events.map((ev) => (
                <li key={ev.id}>
                  {ev.starts_at && <div className="when">{formatWhen(ev.starts_at)}</div>}
                  <div className="what">{ev.title}</div>
                  {ev.location && <div className="where">{ev.location}</div>}
                  {ev.description && <div className="desc">{ev.description}</div>}
                </li>
              ))}
            </ol>
          </>
        )}

        {wedding.song_url && (
          <p className="tribute-song">
            Our song:{" "}
            <a href={wedding.song_url} target="_blank" rel="noopener noreferrer">
              {wedding.song_url}
            </a>
          </p>
        )}

        <RsvpForm slug={wedding.slug} />

        <Link className="tribute-back" href="/">
          ← Create your own tribute
        </Link>
      </section>
    </main>
  );
}
