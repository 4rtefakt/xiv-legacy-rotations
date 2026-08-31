import { discover, seedRun, drainTick, reaggregate } from './crawl.js';
import { checkBudget } from './fflogs.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

async function authorized(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get('authorization') ?? '';
  const token = header.replace(/^Bearer\s+/i, '');
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(token)),
    crypto.subtle.digest('SHA-256', enc.encode(env.ADMIN_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/**
 * POST /admin/discover | crawl | tick | reaggregate | budget
 * @param {Request} request
 * @param {URL} url
 * @param {Env} env
 */
export async function handleAdmin(request, url, env) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401);

  const action = url.pathname.split('/')[2];
  try {
    switch (action) {
      case 'discover':
        return json(await discover(env));
      case 'crawl':
        return json(await seedRun(env));
      case 'tick':
        return json(await drainTick(env));
      case 'reaggregate':
        return json(await reaggregate(env));
      case 'budget':
        return json(await checkBudget(env));
      default:
        return json({ error: 'unknown action' }, 404);
    }
  } catch (err) {
    console.log(JSON.stringify({ msg: 'admin action failed', action, error: String(err.message) }));
    return json({ error: String(err.message) }, 500);
  }
}
