const RESERVED = new Set(["api", "w", "_next", "favicon.ico", "robots.txt", "sitemap.xml"]);

export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** e.g. (["Ananya","Rohan"], "lash") -> "lash-ananya-rohan" */
export function buildBaseSlug(names: string[], prefix?: string): string {
  const parts = [prefix ?? "", ...names].map(slugify).filter(Boolean);
  let slug = parts.join("-").slice(0, 80).replace(/-+$/g, "");
  if (!slug) slug = "tribute";
  if (RESERVED.has(slug)) slug = `${slug}-tribute`;
  return slug;
}
