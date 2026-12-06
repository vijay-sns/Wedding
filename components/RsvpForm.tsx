"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import TurnstileWidget, { turnstileConfigured } from "./TurnstileWidget";

export default function RsvpForm({ slug }: { slug: string }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [attending, setAttending] = useState("yes");
  const [count, setCount] = useState("1");
  const [message, setMessage] = useState("");
  const [nameInvalid, setNameInvalid] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [status, setStatus] = useState<{ kind: "none" | "ok" | "error"; message: string }>({
    kind: "none",
    message: "",
  });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    const badName = !name.trim();
    const badEmail = !!email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    setNameInvalid(badName);
    setEmailInvalid(badEmail);
    if (badName || badEmail) {
      setStatus({ kind: "none", message: "" });
      return;
    }
    if (!turnstileConfigured) {
      setStatus({ kind: "error", message: "Verification is not configured. // TODO: configure Turnstile keys" });
      return;
    }
    if (!captcha) {
      setStatus({ kind: "error", message: "Please complete the verification above and try again." });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/weddings/${encodeURIComponent(slug)}/rsvp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          guest_name: name.trim(),
          email: email.trim(),
          attending: attending === "yes",
          guest_count: Number(count) || 0,
          message: message.trim(),
          turnstileToken: captcha,
        }),
      });
      const data: { error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
      setDone(true);
      setStatus({ kind: "ok", message: "Thank you! Your RSVP has been sent." });
    } catch (err) {
      setStatus({
        kind: "error",
        message: err instanceof Error ? err.message : "Something went wrong. Please try again.",
      });
    } finally {
      setSubmitting(false);
      // Turnstile tokens are single-use: get a fresh one for the next attempt.
      setCaptcha(null);
      setCaptchaReset((n) => n + 1);
    }
  }

  return (
    <form className="rsvp-form" id="rsvpForm" noValidate onSubmit={onSubmit}>
      <h2>RSVP</h2>
      <p className="hint">Let us know if you can make it.</p>

      <div className={nameInvalid ? "field invalid" : "field"}>
        <label htmlFor="rsvp-name">
          Your name <span className="req">*</span>
        </label>
        <input
          type="text"
          id="rsvp-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameInvalid(false);
          }}
        />
        <p className="error">Please enter your name.</p>
      </div>

      <div className={emailInvalid ? "field invalid" : "field"}>
        <label htmlFor="rsvp-email">
          Email <span className="opt">(optional)</span>
        </label>
        <input
          type="email"
          id="rsvp-email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setEmailInvalid(false);
          }}
        />
        <p className="error">That doesn&apos;t look like a valid email.</p>
      </div>

      <div className="field">
        <label htmlFor="rsvp-attending">Will you attend?</label>
        <select id="rsvp-attending" value={attending} onChange={(e) => setAttending(e.target.value)}>
          <option value="yes">Joyfully accepts</option>
          <option value="no">Regretfully declines</option>
        </select>
      </div>

      {attending === "yes" && (
        <div className="field">
          <label htmlFor="rsvp-count">Number of guests</label>
          <input
            type="number"
            id="rsvp-count"
            min={1}
            max={20}
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </div>
      )}

      <div className="field">
        <label htmlFor="rsvp-message">
          Message <span className="opt">(optional)</span>
        </label>
        <textarea id="rsvp-message" value={message} onChange={(e) => setMessage(e.target.value)} />
      </div>

      <TurnstileWidget onToken={setCaptcha} resetSignal={captchaReset} />

      <button type="submit" className="generate" disabled={submitting || done}>
        Send RSVP
      </button>
      <div
        className={status.kind === "error" ? "success failed" : "success"}
        role={status.kind === "error" ? "alert" : "status"}
        style={{ display: status.kind === "none" ? "none" : "block" }}
      >
        {status.message}
      </div>
    </form>
  );
}
