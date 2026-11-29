import * as BunnySDK from "npm:@bunny.net/edgescript-sdk@0.12.1";
import process from "node:process";

/**
 * Proxy in front of the last.fm API, deployed as a Bunny standalone edge script on api.lastfmstats.com.
 * It keeps the API key server side (the LASTFM_KEY secret on the script) and only forwards the calls
 * the apps actually make. Requests keep the shape of the last.fm API: GET /2.0/?method=...&user=...
 */

const UPSTREAM = "https://ws.audioscrobbler.com/2.0/";

const ALLOWED_ORIGINS = new Set([
  "https://lastfmstats.com",
  "https://www.lastfmstats.com",
  "https://spotifystats.app",
  "https://www.spotifystats.app",
  "http://localhost:4200",
  "http://localhost:4201",
]);

/** Allowed methods (lowercase) with the parameters that are forwarded for each of them. */
const METHODS: Record<string, string[]> = {
  "user.getrecenttracks": ["user", "from", "to", "limit", "page"],
  "user.getinfo": ["user"],
  "artist.getinfo": ["artist", "autocorrect"],
};

/**
 * How long Bunny's CDN may cache a successful response, per method (lowercase), in seconds. Recent tracks
 * are left out on purpose: every load sends its own `to` timestamp, so those URLs never repeat.
 */
const CACHE_SECONDS: Record<string, number> = {
  "artist.getinfo": 7 * 24 * 60 * 60,
  "user.getinfo": 10 * 60,
};

const MAX_PAGE_SIZE = 1000;

/**
 * A response with a maxAge is cached by the CDN and shared between all origins, because the cache key does
 * not include the Origin header. It therefore allows any origin instead of echoing the requesting one, which
 * would break CORS for the other apps. Cache hits never reach this script, so they skip the origin check
 * anyway; that's acceptable for public last.fm data that doesn't spend any of the API key's quota.
 */
function respond(status: number, body: BodyInit | null, origin: string | null, contentType = "application/json", maxAge = 0): Response {
  const headers = new Headers();
  if (maxAge > 0) {
    headers.set("Cache-Control", `public, max-age=${maxAge}`);
    headers.set("Access-Control-Allow-Origin", "*");
  } else {
    headers.set("Cache-Control", "no-store");
    headers.set("Vary", "Origin");
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin);
    }
  }
  if (body !== null) {
    headers.set("Content-Type", contentType);
  }
  return new Response(body, {status, headers});
}

/** last.fm sometimes reports errors with a 200 status, so the body decides whether a response may be cached. */
function isLastfmError(body: string): boolean {
  try {
    const parsed = JSON.parse(body);
    return typeof parsed !== "object" || parsed === null || "error" in parsed;
  } catch {
    return true;
  }
}

function error(status: number, message: string, origin: string | null): Response {
  return respond(status, JSON.stringify({message}), origin);
}

BunnySDK.net.http.serve(async (request: Request): Promise<Response> => {
  const requestOrigin = request.headers.get("Origin");
  const origin = requestOrigin && ALLOWED_ORIGINS.has(requestOrigin) ? requestOrigin : null;
  if (!origin) {
    return error(403, "Origin not allowed", null);
  }

  if (request.method === "OPTIONS") {
    const preflight = respond(204, null, origin);
    preflight.headers.set("Access-Control-Allow-Methods", "GET");
    preflight.headers.set("Access-Control-Max-Age", "86400");
    return preflight;
  }
  if (request.method !== "GET") {
    return error(405, "Method not allowed", origin);
  }

  const url = new URL(request.url);
  if (url.pathname !== "/2.0/" && url.pathname !== "/2.0") {
    return error(404, "Not found", origin);
  }

  const method = url.searchParams.get("method") ?? "";
  const allowedParams = METHODS[method.toLowerCase()];
  if (!allowedParams) {
    return error(400, "Unsupported method", origin);
  }

  const limit = url.searchParams.get("limit");
  if (limit !== null && !(Number(limit) >= 1 && Number(limit) <= MAX_PAGE_SIZE)) {
    return error(400, "Invalid limit", origin);
  }

  const key = process.env.LASTFM_KEY;
  if (!key) {
    return error(500, "Proxy is not configured", origin);
  }

  const upstream = new URL(UPSTREAM);
  upstream.searchParams.set("method", method);
  for (const name of allowedParams) {
    const value = url.searchParams.get(name);
    if (value !== null) {
      upstream.searchParams.set(name, value);
    }
  }
  upstream.searchParams.set("api_key", key);
  upstream.searchParams.set("format", "json");

  try {
    // Status and body are passed through untouched: the apps rely on last.fm's own error responses.
    const response = await fetch(upstream, {headers: {"Accept": "application/json"}});
    const contentType = response.headers.get("Content-Type") ?? "application/json";
    const maxAge = CACHE_SECONDS[method.toLowerCase()] ?? 0;
    if (maxAge === 0 || !response.ok) {
      return respond(response.status, response.body, origin, contentType);
    }
    const body = await response.text();
    return respond(response.status, body, origin, contentType, isLastfmError(body) ? 0 : maxAge);
  } catch {
    return error(502, "Could not reach last.fm", origin);
  }
});
