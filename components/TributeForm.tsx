"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, FormEvent, KeyboardEvent } from "react";
import { useRouter } from "next/navigation";

type NameRow = { id: number; value: string };
type EventRow = { id: number; title: string; when: string; location: string };
type Invalid = {
  photos?: boolean;
  names?: boolean;
  date?: boolean;
  song?: boolean;
  venue?: boolean;
  story?: boolean;
  events?: boolean;
};

const SUCCESS_MESSAGE = "Looking lovely. Your tribute is being prepared.";

export default function TributeForm() {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const focusId = useRef<number | null>(null);
  const nameInputs = useRef<Map<number, HTMLInputElement>>(new Map());

  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [names, setNames] = useState<NameRow[]>([{ id: 0, value: "" }]);
  const [date, setDate] = useState("");
  const [song, setSong] = useState("");
  const [venue, setVenue] = useState("");
  const [story, setStory] = useState("");
  const [events, setEvents] = useState<EventRow[]>([]);
  const [invalid, setInvalid] = useState<Invalid>({});
  const [status, setStatus] = useState<{ kind: "none" | "ok" | "error"; message: string }>({
    kind: "none",
    message: "",
  });
  const [submitting, setSubmitting] = useState(false);

  const previewUrls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previewUrls.forEach((u) => URL.revokeObjectURL(u)), [previewUrls]);

  // Focus a freshly-added name input (mirrors the prototype's behaviour)
  useEffect(() => {
    if (focusId.current !== null) {
      nameInputs.current.get(focusId.current)?.focus();
      focusId.current = null;
    }
  }, [names]);

  function clear(key: keyof Invalid) {
    setInvalid((cur) => (cur[key] ? { ...cur, [key]: false } : cur));
  }

  function addFiles(list: FileList | File[]) {
    const images = Array.from(list).filter((f) => f.type.startsWith("image/"));
    setFiles((cur) => cur.concat(images));
    if (images.length || files.length) clear("photos");
  }

  function onDzKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.current?.click();
    }
  }

  function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files) addFiles(e.target.files);
    e.target.value = ""; // allow re-selecting the same file
  }

  function onDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDrag(true);
  }
  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDrag(false);
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDrag(false);
    addFiles(e.dataTransfer.files);
  }

  function addName() {
    const id = nextId.current++;
    focusId.current = id;
    setNames((cur) => [...cur, { id, value: "" }]);
  }

  function addEvent() {
    const id = nextId.current++;
    setEvents((cur) => [...cur, { id, title: "", when: "", location: "" }]);
  }

  function setEventValue(id: number, patch: Partial<EventRow>) {
    setEvents((cur) => cur.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    clear("events");
  }

  function setNameValue(id: number, value: string) {
    setNames((cur) => cur.map((n) => (n.id === id ? { ...n, value } : n)));
    clear("names");
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;

    const next: Invalid = {};
    if (!files.length) next.photos = true;
    const cleanNames = names.map((n) => n.value.trim()).filter(Boolean);
    if (!cleanNames.length) next.names = true;
    if (!date) next.date = true;
    const songValue = song.trim();
    if (songValue) {
      try {
        const u = new URL(songValue);
        if (!/^https?:$/.test(u.protocol)) throw 0;
      } catch {
        next.song = true;
      }
    }
    if (venue.length > 200) next.venue = true;
    if (story.length > 5000) next.story = true;
    // Event rows left completely empty are ignored; filled rows need a title and a date/time.
    const cleanEvents = events
      .map((x) => ({ title: x.title.trim(), when: x.when, location: x.location.trim() }))
      .filter((x) => x.title || x.when || x.location);
    if (cleanEvents.some((x) => !x.title || !x.when)) next.events = true;
    setInvalid(next);
    const ok = Object.keys(next).length === 0;

    if (!ok) {
      setStatus({ kind: "none", message: "" });
      // Scroll to the first invalid field after React has rendered the invalid state
      requestAnimationFrame(() =>
        document.querySelector(".field.invalid")?.scrollIntoView({ behavior: "smooth", block: "center" }),
      );
      return;
    }

    setSubmitting(true);
    setStatus({ kind: "ok", message: SUCCESS_MESSAGE });
    try {
      const body = new FormData();
      cleanNames.forEach((n) => body.append("names", n));
      body.append("date", date);
      if (songValue) body.append("song", songValue);
      if (venue.trim()) body.append("venue", venue.trim());
      if (story.trim()) body.append("story", story.trim());
      body.append("events", JSON.stringify(cleanEvents));
      files.forEach((f) => body.append("photos", f, f.name));

      const res = await fetch("/api/weddings", { method: "POST", body });
      let data: { slug?: string; error?: string } = {};
      try {
        data = await res.json();
      } catch {
        /* non-JSON response (e.g. platform body-size limit) */
      }
      if (!res.ok || !data.slug) {
        throw new Error(
          data.error ||
            (res.status === 413
              ? "Your photos are too large to upload at once. Try fewer or smaller photos."
              : "Something went wrong. Please try again."),
        );
      }
      router.push(`/w/${data.slug}`);
      // keep the loading state while navigating
    } catch (err) {
      setStatus({
        kind: "error",
        message: err instanceof Error ? err.message : "Something went wrong. Please try again.",
      });
      setSubmitting(false);
    }
  }

  const cls = (base: string, key: keyof Invalid) => (invalid[key] ? `${base} invalid` : base);

  return (
    <form id="tributeForm" noValidate onSubmit={onSubmit}>
      <h2>Create your tribute</h2>
      <p className="hint">
        Fields marked <span style={{ color: "var(--accent)" }}>*</span> are required.
      </p>

      <div className={cls("field", "photos")} id="f-photos">
        <label>
          Photos <span className="req">*</span>
        </label>
        <div
          className={drag ? "dropzone drag" : "dropzone"}
          id="dropzone"
          tabIndex={0}
          onClick={() => fileInput.current?.click()}
          onKeyDown={onDzKey}
          onDragEnter={onDragOver}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <input
            type="file"
            id="photos"
            accept="image/*"
            multiple
            ref={fileInput}
            onChange={onFileChange}
            onClick={(e) => e.stopPropagation()}
          />
          <strong>Click to upload</strong> or drag photos here
          <small>JPG, PNG or HEIC · one or more images</small>
        </div>
        <div className="previews" id="previews">
          {files.map((f, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={`${f.name}-${i}`} src={previewUrls[i]} alt={f.name} />
          ))}
        </div>
        <p className="error">Please add at least one photo.</p>
      </div>

      <div className={cls("field", "names")} id="f-names">
        <label>
          Names <span className="req">*</span>
        </label>
        <div className="names" id="names">
          {names.map((n, idx) =>
            idx === 0 ? (
              <div className="name-row" key={n.id}>
                <input
                  type="text"
                  placeholder="e.g. Margaret Ellis"
                  aria-label="Name"
                  value={n.value}
                  ref={(el) => {
                    if (el) nameInputs.current.set(n.id, el);
                    else nameInputs.current.delete(n.id);
                  }}
                  onChange={(e) => setNameValue(n.id, e.target.value)}
                />
              </div>
            ) : (
              <div className="name-row" key={n.id}>
                <input
                  type="text"
                  placeholder="Another name"
                  aria-label="Name"
                  value={n.value}
                  ref={(el) => {
                    if (el) nameInputs.current.set(n.id, el);
                    else nameInputs.current.delete(n.id);
                  }}
                  onChange={(e) => setNameValue(n.id, e.target.value)}
                />
                <button
                  type="button"
                  aria-label="Remove name"
                  onClick={() => setNames((cur) => cur.filter((x) => x.id !== n.id))}
                >
                  &times;
                </button>
              </div>
            ),
          )}
        </div>
        <button type="button" className="add-name" id="addName" onClick={addName}>
          + Add another name
        </button>
        <p className="error">Please enter at least one name.</p>
      </div>

      <div className={cls("field", "date")} id="f-date">
        <label htmlFor="date">
          Date <span className="req">*</span>
        </label>
        <input
          type="date"
          id="date"
          value={date}
          onChange={(e) => {
            setDate(e.target.value);
            clear("date");
          }}
        />
        <p className="error">Please choose a date.</p>
      </div>

      <div className={cls("field", "song")} id="f-song">
        <label htmlFor="song">
          Song link <span className="opt">(optional)</span>
        </label>
        <input
          type="url"
          id="song"
          placeholder="https://open.spotify.com/track/…"
          value={song}
          onChange={(e) => {
            setSong(e.target.value);
            clear("song");
          }}
        />
        <p className="error">That doesn&apos;t look like a valid link.</p>
      </div>

      <div className={cls("field", "venue")} id="f-venue">
        <label htmlFor="venue">
          Venue <span className="opt">(optional)</span>
        </label>
        <input
          type="text"
          id="venue"
          placeholder="e.g. The Orchard House, Udaipur"
          value={venue}
          onChange={(e) => {
            setVenue(e.target.value);
            clear("venue");
          }}
        />
        <p className="error">Venue must be 200 characters or fewer.</p>
      </div>

      <div className={cls("field", "story")} id="f-story">
        <label htmlFor="story">
          Your story <span className="opt">(optional)</span>
        </label>
        <textarea
          id="story"
          placeholder="How you met, what the day means to you…"
          value={story}
          onChange={(e) => {
            setStory(e.target.value);
            clear("story");
          }}
        />
        <p className="error">Your story must be 5,000 characters or fewer.</p>
      </div>

      <div className={cls("field", "events")} id="f-events">
        <label>
          Events <span className="opt">(optional)</span>
        </label>
        <div className="names" id="events">
          {events.map((ev) => (
            <div className="name-row event-row" key={ev.id}>
              <input
                type="text"
                className="ev-title"
                placeholder="Event, e.g. Ceremony"
                aria-label="Event title"
                value={ev.title}
                onChange={(e) => setEventValue(ev.id, { title: e.target.value })}
              />
              <input
                type="datetime-local"
                aria-label="Event date and time"
                value={ev.when}
                onChange={(e) => setEventValue(ev.id, { when: e.target.value })}
              />
              <input
                type="text"
                placeholder="Location"
                aria-label="Event location"
                value={ev.location}
                onChange={(e) => setEventValue(ev.id, { location: e.target.value })}
              />
              <button
                type="button"
                aria-label="Remove event"
                onClick={() => setEvents((cur) => cur.filter((x) => x.id !== ev.id))}
              >
                &times;
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="add-name" id="addEvent" onClick={addEvent}>
          + Add an event
        </button>
        <p className="error">Each event needs a title and a date and time.</p>
      </div>

      <button type="submit" className="generate" disabled={submitting} aria-busy={submitting}>
        Generate my wedding site
      </button>
      <div
        className={status.kind === "error" ? "success failed" : "success"}
        id="success"
        role={status.kind === "error" ? "alert" : "status"}
        style={{ display: status.kind === "none" ? "none" : "block" }}
      >
        {status.message}
      </div>
    </form>
  );
}
