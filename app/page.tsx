import TributeForm from "@/components/TributeForm";

export default function Home() {
  return (
    <main>
      <section className="hero">
        <span className="eyebrow">Memory tributes</span>
        <h1>
          Turn your photos into a <em>lasting tribute</em>.
        </h1>
        <p className="sub">
          Add a few pictures, names and a date, and we&apos;ll craft something beautiful to share.
        </p>
        <div className="polaroids" aria-hidden="true">
          <div className="polaroid p1">
            <div></div>
          </div>
          <div className="polaroid p2">
            <div></div>
          </div>
          <div className="polaroid p3">
            <div></div>
          </div>
        </div>
      </section>

      <TributeForm />
    </main>
  );
}
