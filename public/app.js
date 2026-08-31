import { renderHome, renderLevel, renderJob, renderError } from './views.js?v=15';

const app = document.getElementById('app');
let indexCache = null;

// Patch scope for job pages: 'all' (recent patches merged) or 'current'.
// Remembered per browser; falls back cleanly where storage is unavailable.
let patchScope = 'all';
try { patchScope = localStorage.getItem('patchScope') === 'current' ? 'current' : 'all'; } catch {}
window.__setPatchScope = (s) => {
  patchScope = s === 'current' ? 'current' : 'all';
  try { localStorage.setItem('patchScope', patchScope); } catch {}
  route();
};

async function getIndex() {
  if (indexCache) return indexCache;
  const res = await fetch('/api/index.json');
  if (!res.ok) throw new Error('No data has been published yet. Check back soon!');
  indexCache = await res.json();
  return indexCache;
}

async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  app.innerHTML = '<p class="loading">Loading…</p>';
  try {
    const index = await getIndex();
    if (parts.length === 0) {
      const status = await fetch('/api/status.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      app.replaceChildren(renderHome(index, status));
    } else if (parts.length === 1) {
      const lvl = index.levels.find((l) => l.slug === parts[0]);
      if (!lvl) throw new Error('Unknown level');
      app.replaceChildren(renderLevel(lvl, index.preview));
    } else {
      const q = patchScope === 'current' ? '?scope=current' : '';
      const res = await fetch(`/api/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}.json${q}`);
      if (!res.ok) throw new Error('No data for this encounter/job combination yet.');
      app.replaceChildren(renderJob(await res.json()));
    }
  } catch (err) {
    app.replaceChildren(renderError(err.message));
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
route();
