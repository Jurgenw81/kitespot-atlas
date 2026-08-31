/**
 * kite-wx — Open-Meteo proxy with a shared edge cache.
 *
 * Open-Meteo's free tier bills per location and rate-limits per IP: 10k/day,
 * 5k/hour, 600/min. Without a proxy, every visitor spends from that budget
 * independently and a handful of judges hitting the Atlas at once can trip it.
 *
 * With this Worker in front, identical requests are answered from Cloudflare's
 * edge cache. The first visitor to ask for a given set of coordinates pays one
 * upstream call; everyone else in the next 10 minutes pays nothing, and all
 * upstream traffic comes from Cloudflare's IPs rather than each visitor's.
 *
 * Deploy:
 *   npm create cloudflare@latest kite-wx -- --type=hello-world
 *   (replace src/index.js with this file)
 *   npx wrangler deploy
 *
 * Then in kitespot-atlas.html set:
 *   const WX_PROXY = 'https://kite-wx.<your-subdomain>.workers.dev';
 */

const UPSTREAM = 'https://api.open-meteo.com';
const EDGE_TTL = 600;          // 10 minutes — forecasts don't move faster
const BROWSER_TTL = 300;       // let the browser reuse for 5

// Only these endpoints are proxied. Without this the Worker is an open relay.
const ALLOWED_PATHS = new Set(['/v1/forecast']);

// Cap the coordinate list so nobody can turn the Worker into a bulk scraper.
const MAX_LOCATIONS = 60;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function bad(status, message) {
  return new Response(JSON.stringify({ error: true, reason: message }), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return bad(405, 'Only GET is supported');

    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, proxies: UPSTREAM, edgeTtl: EDGE_TTL }), {
        headers: { 'Content-Type': 'application/json', ...cors },
      });
    }
    if (!ALLOWED_PATHS.has(url.pathname)) return bad(404, `Unsupported path ${url.pathname}`);

    const lat = url.searchParams.get('latitude');
    if (!lat) return bad(400, 'Missing latitude');
    if (lat.split(',').length > MAX_LOCATIONS)
      return bad(400, `Too many locations (max ${MAX_LOCATIONS})`);

    // Sorting the params gives the same cache key regardless of parameter order,
    // so two clients asking the same question share one cached answer.
    const params = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    const upstreamUrl = `${UPSTREAM}${url.pathname}?${new URLSearchParams(params)}`;
    const cacheKey = new Request(upstreamUrl, { method: 'GET' });
    const cache = caches.default;

    const hit = await cache.match(cacheKey);
    if (hit) {
      const res = new Response(hit.body, hit);
      res.headers.set('X-Cache', 'HIT');
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    }

    let upstream;
    try {
      upstream = await fetch(upstreamUrl, {
        headers: { 'User-Agent': 'kitespot-atlas (open-meteo proxy)' },
        cf: { cacheTtl: EDGE_TTL, cacheEverything: true },
      });
    } catch (err) {
      return bad(502, `Upstream unreachable: ${err.message}`);
    }

    const body = await upstream.text();

    // Pass errors through untouched — the app reads Open-Meteo's own `reason`
    // string — but never cache them, or one 429 poisons the edge for 10 minutes.
    if (!upstream.ok) {
      return new Response(body, {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json', 'X-Cache': 'MISS', ...cors },
      });
    }

    const res = new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${BROWSER_TTL}, s-maxage=${EDGE_TTL}`,
        'X-Cache': 'MISS',
        ...cors,
      },
    });

    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    return res;
  },
};
