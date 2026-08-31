import { renderHome, renderLevel, renderJob, renderError } from './views.js?v=13';

const app = document.getElementById('app');
let indexCache = null;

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
      app.replaceChildren(renderHome(index));
    } else if (parts.length === 1) {
      const lvl = index.levels.find((l) => l.slug === parts[0]);
      if (!lvl) throw new Error('Unknown level');
      app.replaceChildren(renderLevel(lvl, index.preview));
    } else {
      const res = await fetch(`/api/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}.json`);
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
