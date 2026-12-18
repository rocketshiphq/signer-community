import type { EnvSource } from "./utils/env.ts";

// Reading the site that may frame an embedded signing page. Kept apart
// from embedding.ts, which talks to the database, because proxy.ts needs
// it on every request to /embed/sign.

/**
 * Plain-http origins, for a test page on this machine. Never on Vercel,
 * whatever the variable says.
 */
export function httpEmbedOriginsAllowed(env: EnvSource = process.env) {
  return env.EMBED_ALLOW_HTTP_ORIGINS === "1" && !env.VERCEL;
}

/**
 * An exact origin, such as https://app.example.com, or null. Paths,
 * queries, wildcards and user names are refused, so what is allowed is
 * exactly one site.
 */
export function parseEmbedOrigin(
  value: unknown,
  env: EnvSource = process.env,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim().replace(/\/$/, "");

  if (trimmed.length === 0 || trimmed.length > 255 || trimmed.includes("*")) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const allowedProtocol =
    url.protocol === "https:" ||
    (url.protocol === "http:" && httpEmbedOriginsAllowed(env));

  if (!allowedProtocol || url.username || url.password) {
    return null;
  }

  // Nothing but the origin itself.
  return url.origin.toLowerCase() === trimmed.toLowerCase() ? url.origin : null;
}

/**
 * The Content-Security-Policy frame-ancestors sources for a path. An
 * embedded signing page checks the origin named by its link. A configured
 * staff portal can frame sender pages. Other pages cannot be framed.
 */
export function frameAncestorsFor(
  pathname: string,
  searchParams: URLSearchParams,
  env: EnvSource = process.env,
): string {
  if (pathname.startsWith("/embed/sign/")) {
    return parseEmbedOrigin(searchParams.get("origin"), env) ?? "'none'";
  }

  if (
    pathname === "/" ||
    pathname === "/login" ||
    /^\/(dashboard|envelopes|templates|settings)(\/|$)/.test(pathname)
  ) {
    const origin = parseEmbedOrigin(env.SIGNER_STAFF_FRAME_ORIGIN, env);
    if (origin) {
      const url = new URL(origin);
      if (
        url.protocol === "https:" ||
        url.hostname === "localhost" ||
        url.hostname === "127.0.0.1"
      ) {
        return origin;
      }
    }
  }

  return "'none'";
}
