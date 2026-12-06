import Link from "next/link";

export default function NotFound() {
  return (
    <main className="tribute-main">
      <section className="tribute-card">
        <span className="eyebrow">Not found</span>
        <h1>
          We couldn&apos;t find <em>that wedding</em>.
        </h1>
        <p className="tribute-date">The link may be mistyped or the page may have been removed.</p>
        <Link className="tribute-back" href="/">
          ← Create your own tribute
        </Link>
      </section>
    </main>
  );
}
