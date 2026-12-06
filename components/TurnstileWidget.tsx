"use client";

import { useEffect, useRef } from "react";

/**
 * Cloudflare Turnstile widget (explicit rendering). Adds no styling of its own beyond a bottom margin that
 * matches the form's field spacing; Cloudflare's iframe is the only visible element.
 *
 * - `onToken(token)` fires when a challenge is solved; `onToken(null)` when the token expires or errors.
 * - Bump `resetSignal` after every submit attempt: tokens are single-use, so a new one is needed each time.
 *
 * // TODO: configure Turnstile — NEXT_PUBLIC_TURNSTILE_SITE_KEY (see .env.example)
 */

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
export const turnstileConfigured = !!SITE_KEY && !/^(your-|YOUR-)/.test(SITE_KEY);

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile unavailable")));
    s.onerror = () => {
      scriptPromise = undefined;
      reject(new Error("Could not load Turnstile"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export default function TurnstileWidget({
  onToken,
  resetSignal = 0,
}: {
  onToken: (token: string | null) => void;
  resetSignal?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const cb = useRef(onToken);
  cb.current = onToken;

  useEffect(() => {
    if (!turnstileConfigured) {
      console.error("NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set // TODO: configure Turnstile");
      return;
    }
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !box.current) return;
        widgetId.current = api.render(box.current, {
          sitekey: SITE_KEY,
          size: "flexible",
          callback: (t: string) => cb.current(t),
          "expired-callback": () => cb.current(null),
          "error-callback": () => cb.current(null),
        });
      })
      .catch((e) => console.error(e));
    return () => {
      cancelled = true;
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (resetSignal > 0 && widgetId.current) {
      cb.current(null);
      window.turnstile?.reset(widgetId.current);
    }
  }, [resetSignal]);

  return <div ref={box} style={{ marginBottom: 16 }} />;
}
