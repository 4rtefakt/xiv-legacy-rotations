import { handleApi } from './api.js';
import { handleAdmin } from './admin.js';
import { seedRun, drainTick } from './crawl.js';

const SEED_CRON = '0 3 * * 1';

export default {
  /** @param {Request} request @param {Env} env */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(url, env);
    if (url.pathname.startsWith('/admin/')) return handleAdmin(request, url, env);
    // Anything else is handled by static assets (run_worker_first excludes it),
    // but keep a fallback for safety.
    return new Response('not found', { status: 404 });
  },

  /** @param {ScheduledController} controller @param {Env} env */
  async scheduled(controller, env) {
    try {
      if (controller.cron === SEED_CRON) {
        const result = await seedRun(env);
        console.log(JSON.stringify({ msg: 'seeded weekly run', ...result }));
      } else {
        const result = await drainTick(env);
        if (!result.idle) console.log(JSON.stringify({ msg: 'drain tick', ...result }));
      }
    } catch (err) {
      console.log(JSON.stringify({ msg: 'scheduled handler failed', cron: controller.cron, error: String(err.message) }));
    }
  },
};
