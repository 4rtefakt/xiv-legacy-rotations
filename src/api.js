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

  // Crawl progress for the home-page tracker. Totals grow while a run is
  // still discovering work, so the percentage is an estimate.
  if (parts.length === 2 && parts[1] === 'status.json') {
    const run = await env.DB.prepare(
      'SELECT id, status, started_at, finished_at FROM runs ORDER BY id DESC LIMIT 1'
    ).first();
    if (!run) return json({ running: false }, 200, 'public, max-age=60');
    const counts = await env.DB.prepare(
      `SELECT SUM(status IN ('done', 'error')) AS done, COUNT(*) AS total
       FROM tasks WHERE run_id = ?`
    )
      .bind(run.id)
      .first();
    return json(
      {
        running: run.status === 'running',
        runId: run.id,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        done: counts.done ?? 0,
        total: counts.total ?? 0,
      },
      200,
      'public, max-age=60'
    );
  }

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
    // ?scope=current serves the latest-patch-only aggregation.
    const suffix = url.searchParams.get('scope') === 'current' ? ':cur' : '';
    const value = await env.PUB.get(`pub:${enc}:${job}${suffix}`);
    return value
      ? new Response(value, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } })
      : json({ error: 'not found' }, 404, 'no-store');
  }

  return json({ error: 'not found' }, 404, 'no-store');
}
