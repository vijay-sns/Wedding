/* Quick unit tests for validators, IP handling, memory limiter and tickets.  Run: npm run test:lib */
import assert from "node:assert/strict";
import {
  buildPhotoPath, isIsoDate, isValidPhotoPath, isValidSlug, validatePublishBody, validateRsvpBody,
  wallClockToTimestamptz, PHOTO_PATH_RE,
} from "../lib/validate";
import { getClientIp, hashIp, normaliseIp } from "../lib/client-ip";
import { createMemoryStore } from "../lib/rate-limit";
import { signTicket, verifyTicket } from "../lib/ticket";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("  ok –", name); };

const goodPublish = () => ({
  names: ["Ananya", " Rohan ", ""], date: "2027-02-14", venue: "Taj", story: "Hi\nthere",
  song: "https://youtu.be/x", events: [{ title: "Ceremony", when: "2027-02-14T10:30", location: "Hall" }],
  photos: [{ name: "IMG 1.JPG", type: "image/jpeg", size: 1000 }],
});
const rejectsPublish = (patch: Record<string, unknown>) =>
  assert.equal(validatePublishBody({ ...goodPublish(), ...patch }).ok, false, JSON.stringify(patch).slice(0, 80));

console.log("validators");
t("slug", () => {
  for (const s of ["a", "lash-ananya-rohan", "a1-b2"]) assert.ok(isValidSlug(s), s);
  for (const s of ["", "-a", "a-", "a--b", "A", "a_b", "a/b", "a".repeat(91), "../x", 5]) assert.ok(!isValidSlug(s), String(s));
  assert.ok(isValidSlug("a".repeat(90)));
});
t("photo path", () => {
  assert.ok(isValidPhotoPath("lash-a-r/0-IMG_1.jpg"));
  for (const p of ["a/b.jpg", "A/0-x.jpg", "a/0-", "a/0-x/y", "a/0-" + "x".repeat(81), "a/../0-x", "../a/0-x.jpg", "a/-1-x.jpg", "a/0-x y.jpg"]) assert.ok(!isValidPhotoPath(p), p);
  assert.ok(PHOTO_PATH_RE.test(buildPhotoPath("a-b", 3, "My Photo (1).JPG")));
  assert.ok(PHOTO_PATH_RE.test(buildPhotoPath("a-b", 0, "日本語.png")));
  assert.ok(PHOTO_PATH_RE.test(buildPhotoPath("a-b", 0, "../../etc/passwd")));
});
t("dates + event times", () => {
  assert.ok(isIsoDate("2027-02-14")); assert.ok(!isIsoDate("2027-02-30")); assert.ok(!isIsoDate("27-02-14")); assert.ok(!isIsoDate("2027-13-01"));
  assert.equal(wallClockToTimestamptz("2027-02-14T10:30"), "2027-02-14T10:30:00+00:00");
  assert.equal(wallClockToTimestamptz("2027-02-14T10:30:15Z"), "2027-02-14T10:30:15+00:00");
  assert.equal(wallClockToTimestamptz("2027-02-14T10:30:00+05:30"), "2027-02-14T10:30:00+05:30");
  for (const v of ["2027-02-14", "2027-02-14T25:00", "2027-02-30T10:00", "2027-02-14T10:60", "nope", "2027-02-14T10:30+99:00"]) assert.equal(wallClockToTimestamptz(v), null, v);
});
t("publish: happy path + normalisation", () => {
  const r = validatePublishBody(goodPublish());
  assert.ok(r.ok); if (!r.ok) return;
  assert.deepEqual(r.value.names, ["Ananya", "Rohan"]);
  assert.equal(r.value.events[0].starts_at, "2027-02-14T10:30:00+00:00");
  assert.equal(r.value.song_url, "https://youtu.be/x");
  const min = validatePublishBody({ names: ["A"], date: "2027-02-14", photos: [{ name: "a.png", type: "image/png", size: 1 }] });
  assert.ok(min.ok);
});
t("publish: names", () => {
  rejectsPublish({ names: [] }); rejectsPublish({ names: ["", "  "] }); rejectsPublish({ names: "Ann" });
  rejectsPublish({ names: [5] }); rejectsPublish({ names: ["x".repeat(81)] }); rejectsPublish({ names: ["a\u0000b"] });
  rejectsPublish({ names: Array(11).fill("A") });
  assert.ok(validatePublishBody({ ...goodPublish(), names: ["x".repeat(80)] }).ok);
  assert.ok(validatePublishBody({ ...goodPublish(), names: Array(10).fill("A") }).ok);
});
t("publish: date/venue/story/song", () => {
  rejectsPublish({ date: "" }); rejectsPublish({ date: "2027-02-30" }); rejectsPublish({ date: 20270214 });
  rejectsPublish({ venue: "x".repeat(201) }); rejectsPublish({ story: "x".repeat(5001) }); rejectsPublish({ story: "a\u0000" });
  rejectsPublish({ song: "javascript:alert(1)" }); rejectsPublish({ song: "ftp://x.com" }); rejectsPublish({ song: "not a url" });
  rejectsPublish({ song: "https://a.com/" + "x".repeat(2000) });
  assert.ok(validatePublishBody({ ...goodPublish(), venue: "x".repeat(200), story: "x".repeat(5000) }).ok);
});
t("publish: events", () => {
  const ev = { title: "A", when: "2027-02-14T10:30" };
  rejectsPublish({ events: "x" }); rejectsPublish({ events: [null] }); rejectsPublish({ events: [{ ...ev, title: "" }] });
  rejectsPublish({ events: [{ ...ev, title: "x".repeat(151) }] }); rejectsPublish({ events: [{ ...ev, when: "bad" }] });
  rejectsPublish({ events: [{ title: "A" }] }); rejectsPublish({ events: [{ ...ev, location: "x".repeat(201) }] });
  rejectsPublish({ events: [{ ...ev, description: "x".repeat(1001) }] }); rejectsPublish({ events: Array(31).fill(ev) });
  assert.ok(validatePublishBody({ ...goodPublish(), events: Array(30).fill(ev) }).ok);
  assert.ok(validatePublishBody({ ...goodPublish(), events: [{ title: "A", starts_at: "2027-02-14T10:30:00Z" }] }).ok);
});
t("publish: photos", () => {
  const p = { name: "a.jpg", type: "image/jpeg", size: 10 };
  rejectsPublish({ photos: [] }); rejectsPublish({ photos: undefined }); rejectsPublish({ photos: Array(21).fill(p) });
  rejectsPublish({ photos: [{ ...p, type: "text/html" }] }); rejectsPublish({ photos: [{ ...p, type: "image/svg+xml" }] });
  rejectsPublish({ photos: [{ ...p, size: 10 * 1024 * 1024 + 1 }] }); rejectsPublish({ photos: [{ ...p, size: 0 }] });
  rejectsPublish({ photos: [{ ...p, size: "10" }] }); rejectsPublish({ photos: [{ ...p, size: 1.5 }] });
  assert.ok(validatePublishBody({ ...goodPublish(), photos: Array(20).fill({ ...p, size: 10 * 1024 * 1024 }) }).ok);
});
t("publish: non-objects", () => { for (const x of [null, [], "x", 5, undefined]) assert.equal(validatePublishBody(x).ok, false); });

const goodRsvp = () => ({ guest_name: " Ann ", email: "a@b.co", attending: true, guest_count: 2, message: "Yay" });
const rejectsRsvp = (patch: Record<string, unknown>) => assert.equal(validateRsvpBody({ ...goodRsvp(), ...patch }).ok, false, JSON.stringify(patch));
t("rsvp", () => {
  const r = validateRsvpBody(goodRsvp()); assert.ok(r.ok && r.value.guest_name === "Ann" && r.value.guest_count === 2);
  const no = validateRsvpBody({ ...goodRsvp(), attending: false }); assert.ok(no.ok && no.value.guest_count === 0);
  const opt = validateRsvpBody({ guest_name: "A", attending: true }); assert.ok(opt.ok && opt.value.guest_count === 1 && opt.value.email === null && opt.value.message === null);
  rejectsRsvp({ guest_name: "" }); rejectsRsvp({ guest_name: "  " }); rejectsRsvp({ guest_name: "x".repeat(201) }); rejectsRsvp({ guest_name: 4 });
  rejectsRsvp({ email: "nope" }); rejectsRsvp({ email: "a@b" }); rejectsRsvp({ email: "a b@c.de" }); rejectsRsvp({ email: "a@" + "b".repeat(250) + ".com" });
  rejectsRsvp({ attending: "yes" }); rejectsRsvp({ attending: undefined });
  rejectsRsvp({ guest_count: -1 }); rejectsRsvp({ guest_count: 21 }); rejectsRsvp({ guest_count: 1.5 }); rejectsRsvp({ guest_count: "2" }); rejectsRsvp({ guest_count: NaN });
  rejectsRsvp({ message: "x".repeat(2001) }); rejectsRsvp({ message: "a\u0000b" });
  assert.ok(validateRsvpBody({ ...goodRsvp(), guest_count: 0 }).ok); assert.ok(validateRsvpBody({ ...goodRsvp(), guest_count: 20 }).ok);
  assert.ok(validateRsvpBody({ ...goodRsvp(), message: "x".repeat(2000), guest_name: "x".repeat(200) }).ok);
});

console.log("client ip / hashing");
t("headers", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(getClientIp(h({ "x-real-ip": "1.2.3.4" })), "1.2.3.4");
  assert.equal(getClientIp(h({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
  assert.equal(getClientIp(h({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2" })), "1.1.1.1");
  assert.equal(getClientIp(h({ "x-forwarded-for": "garbage" })), "unknown");
  assert.equal(getClientIp(h({})), "unknown");
  assert.equal(getClientIp(h({ "x-real-ip": "::ffff:9.9.9.9" })), "9.9.9.9");
});
t("ipv6 /64 + hashing", () => {
  assert.equal(normaliseIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), normaliseIp("2001:db8:1:2::1"));
  assert.notEqual(normaliseIp("2001:db8:1:2::1"), normaliseIp("2001:db8:1:3::1"));
  assert.equal(normaliseIp("2001:db8::1"), "2001:0db8:0000:0000::/64");
  const a = hashIp("1.2.3.4", "k1"), b = hashIp("1.2.3.4", "k2");
  assert.match(a, /^[0-9a-f]{64}$/); assert.notEqual(a, b); assert.ok(!a.includes("1.2.3.4"));
  assert.equal(a, hashIp("1.2.3.4", "k1"));
});

console.log("memory limiter (local-dev fallback)");
t("3/hour publish, per-scope isolation, window reset", () => {
  let now = 1_000_000; const s = createMemoryStore(() => now);
  const o = { scope: "publish", limit: 3, windowSeconds: 3600 };
  assert.deepEqual([1, 2, 3, 4, 5].map(() => s.check("ip1", o)), [true, true, true, false, false]);
  assert.equal(s.check("ip2", o), true);                              // other IP unaffected
  assert.equal(s.check("ip1", { ...o, scope: "rsvp:x", limit: 5 }), true); // other scope unaffected
  now += 3599_000; assert.equal(s.check("ip1", o), false);            // still inside window
  now += 2_000;    assert.equal(s.check("ip1", o), true);             // window expired -> reset
});
t("5/hour rsvp per slug", () => {
  const s = createMemoryStore(() => 0);
  const o = (slug: string) => ({ scope: `rsvp:${slug}`, limit: 5, windowSeconds: 3600 });
  assert.deepEqual(Array.from({ length: 7 }, () => s.check("ip", o("a"))), [true, true, true, true, true, false, false]);
  assert.equal(s.check("ip", o("b")), true);
});

console.log("tickets");
t("sign / verify / tamper / expiry", () => {
  const payload = { slug: "a-b", paths: ["a-b/0-x.jpg"], data: { names: ["A"], date: "2027-02-14", venue: null, story: null, song_url: null, events: [] }, exp: 2000 };
  const tok = signTicket(payload, "secret");
  const ok = verifyTicket(tok, "secret", 1000); assert.ok(ok.ok && ok.payload.slug === "a-b");
  assert.ok(!verifyTicket(tok, "other", 1000).ok);                    // wrong key
  assert.ok(!verifyTicket(tok, "secret", 2001).ok);                   // expired
  const [body, sig] = tok.split(".");
  const evil = Buffer.from(JSON.stringify({ ...payload, slug: "evil" })).toString("base64url");
  assert.ok(!verifyTicket(`${evil}.${sig}`, "secret", 1000).ok);      // tampered payload
  assert.ok(!verifyTicket(`${body}.${sig}x`, "secret", 1000).ok);
  for (const x of [undefined, null, 5, "", "a", "a.b.c", "."]) assert.ok(!verifyTicket(x, "secret", 1000).ok);
});

console.log(`\n${n} test groups passed`);
