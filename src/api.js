const json = (data, status = 200, cache = 'public, max-age=600') =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': cache },
  });

/**
 * GET /api/index.json and GET /api/:encounterSlug/:jobSlug.json — KV reads.
 * @param {URL} url
 * @param {Env} env
 */
export async function handleApi(url, env) {
  const parts = url.pathname.split('/').filter(Boolean); // ["api", ...]

  if (parts.length === 2 && parts[1] === 'index.json') {
    const value = await env.PUB.get('pub:index');
    return value
      ? new Response(value, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } })
      : json({ error: 'no data published yet' }, 404, 'no-store');
  }

  if (parts.length === 3 && parts[2].endsWith('.json')) {
    const enc = parts[1];
    const job = parts[2].slice(0, -'.json'.length);
    if (!/^[a-z0-9]+$/.test(enc) || !/^[a-z0-9]+$/.test(job)) return json({ error: 'bad path' }, 400, 'no-store');
    const value = await env.PUB.get(`pub:${enc}:${job}`);
    return value
      ? new Response(value, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } })
      : json({ error: 'not found' }, 404, 'no-store');
  }

  return json({ error: 'not found' }, 404, 'no-store');
}
