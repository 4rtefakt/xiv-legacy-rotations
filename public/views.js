const ICON_BASE = 'https://assets.rpglogs.com/img/ff/abilities/';
const JOB_ICON_BASE = 'https://xivapi.com/i/062000/';

function jobIcon(job, cls = 'job-icon') {
  if (!job?.icon) return null;
  const img = el('img', { class: cls, src: `${JOB_ICON_BASE}${job.icon}.png`, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.remove());
  return img;
}
const ROLES = [
  ['tank', 'Tanks'],
  ['healer', 'Healers'],
  ['melee', 'Melee DPS'],
  ['ranged', 'Physical Ranged'],
  ['caster', 'Magical Ranged'],
];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : '?');
const fmtDuration = (ms) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Ability icon with graceful fallback to a text chip; hover shows the
 * custom tooltip (name, context, skill description). */
function abilityIcon(abilityId, abilities, cls = 'ability-icon') {
  const info = abilities?.[abilityId];
  const name = info?.name ?? `#${abilityId}`;
  if (info?.icon) {
    const img = el('img', { class: cls, src: ICON_BASE + info.icon, alt: name, 'data-aid': abilityId, loading: 'lazy' });
    img.addEventListener('error', () => img.replaceWith(el('span', { class: 'ability-chip', 'data-aid': abilityId }, name)));
    return img;
  }
  return el('span', { class: 'ability-chip', 'data-aid': abilityId }, name);
}

// --- global ability tooltip -------------------------------------------------
let tipAbilities = {};
const tip = el('div', { class: 'ability-tip' });
tip.hidden = true;
document.body.append(tip);
document.addEventListener('mouseover', (e) => {
  const host = e.target.closest?.('[data-aid]');
  if (!host) return;
  const info = tipAbilities[host.dataset.aid];
  const ctx = host.closest('[data-ctx]')?.dataset.ctx;
  tip.replaceChildren(
    el('div', { class: 'tip-name' }, info?.name ?? `#${host.dataset.aid}`),
    ctx ? el('div', { class: 'tip-ctx' }, ctx) : '',
    info?.desc ? el('div', { class: 'tip-desc' }, info.desc) : '');
  const r = host.getBoundingClientRect();
  tip.style.left = `${Math.round(Math.min(window.innerWidth - 300, Math.max(8, r.left)))}px`;
  tip.style.top = `${Math.round(r.bottom + 8 + window.scrollY)}px`;
  tip.hidden = false;
});
document.addEventListener('mouseout', (e) => {
  if (e.target.closest?.('[data-aid]')) tip.hidden = true;
});

export function renderError(message) {
  return el('div', { class: 'container' },
    el('p', { class: 'error' }, message),
    el('p', {}, el('a', { href: '#/' }, '← Back to home')),
  );
}

/** Patch-scope banner on job pages: warn when older patches are merged in,
 * with a toggle between the two published aggregations. */
function scopeBanner(meta) {
  const patches = meta.patches ?? [];
  if (meta.scope === 'current') {
    return el('div', { class: 'scope-banner' },
      `Showing the current patch only${patches[0] ? ` (${patches[0].patch}, ${patches[0].logCount} logs)` : ''}. `,
      el('button', { class: 'scope-toggle', onclick: () => window.__setPatchScope('all') },
        'Include previous patches for a larger sample'));
  }
  if (patches.length > 1) {
    return el('div', { class: 'scope-banner warn' },
      `⚠ Includes logs from patches ${patches.map((p) => `${p.patch} (${p.logCount})`).join(', ')} — minor job or balance changes may apply between patches. `,
      el('button', { class: 'scope-toggle', onclick: () => window.__setPatchScope('current') },
        'Use current patch only'));
  }
  return null;
}

function previewBanner(preview) {
  if (!preview) return null;
  return el('div', { class: 'preview-banner' },
    el('strong', {}, 'Sample preview — this is temporary demo data. '),
    `The real data set (top-ranked FF Logs kills) is being collected right now and should replace this automatically ${preview.eta ?? 'soon'}.`);
}

/** Home-page footer widget: live progress of an in-flight data refresh. */
function crawlTracker(status) {
  if (!status?.running || !status.total) return null;
  const pct = Math.min(99, Math.round((status.done / status.total) * 100));
  return el('div', { class: 'crawl-tracker' },
    el('div', { class: 'crawl-tracker-line' },
      `🔄 Data refresh in progress — ${status.done.toLocaleString()} of ~${status.total.toLocaleString()} tasks (${pct}%)`),
    el('div', { class: 'freq-track' }, el('div', { class: 'freq-fill', style: `width:${pct}%` })),
    el('div', { class: 'hint' },
      `Started ${new Date(status.startedAt).toLocaleString()} · the task count grows while new work is discovered, so the percentage is an estimate. Current data stays live until the refresh completes.`));
}

export function renderHome(index, status) {
  return el('div', { class: 'container' },
    previewBanner(index.preview),
    el('header', { class: 'hero' },
      el('h1', {}, 'XIV Legacy Rotations'),
      el('p', { class: 'tagline' },
        'Openers, gear and consumables for legacy ultimates — extracted from what top FF Logs players actually do, not from level 100 guides.'),
    ),
    el('div', { class: 'card-grid' },
      ...index.levels.map((lvl) =>
        el('a', { class: 'card', href: `#/${lvl.slug}` },
          el('span', { class: 'card-level' }, `Lv ${lvl.level}`),
          el('h2', {}, lvl.name),
          el('span', { class: 'card-meta' },
            `${lvl.jobs.filter((j) => j.sampleSize > 0).length} jobs with data · from ${lvl.sources.join(' + ')}`),
        )
      )
    ),
    crawlTracker(status),
    renderFooter(index.generatedAt),
  );
}

export function renderLevel(lvl, preview) {
  return el('div', { class: 'container' },
    previewBanner(preview),
    breadcrumb([['#/', 'Home']], lvl.name),
    el('h1', {}, lvl.name),
    el('p', { class: 'meta-line' }, `Extracted from top-ranked logs of ${lvl.sources.join(' and ')}.`),
    ...ROLES.map(([role, label]) => {
      const jobs = lvl.jobs.filter((j) => j.role === role);
      return el('section', {},
        el('h3', { class: `role-label role-${role}` }, label),
        el('div', { class: 'job-grid' },
          ...jobs.map((j) => {
            const body = [
              jobIcon(j),
              el('div', { class: 'job-card-text' },
                el('strong', {}, j.name),
                el('span', { class: 'job-sample' }, j.sampleSize > 0 ? `${j.sampleSize} logs` : 'no data')),
            ];
            return j.sampleSize > 0
              ? el('a', { class: `job-card role-${role}`, href: `#/${lvl.slug}/${j.slug}` }, ...body)
              : el('div', { class: `job-card role-${role} disabled`, title: 'No ranked logs found for this job' }, ...body);
          })
        )
      );
    }),
    renderFooter(),
  );
}

export function renderJob(page) {
  const { level, sources, job, meta, abilities, opener, burst, filler, gear, consumables, castStats, logs } = page;
  tipAbilities = abilities ?? {};
  const sourceNames = (sources ?? []).map((s) => s.name).join(' and ');
  return el('div', { class: 'container' },
    previewBanner(meta.preview),
    breadcrumb([['#/', 'Home'], [`#/${level.slug}`, level.name]], job.name),
    el('h1', { class: 'job-title' },
      jobIcon(job, 'job-icon large'),
      el('span', { class: `role-${job.role}` }, job.name),
      el('span', { class: 'job-title-enc' }, ` — ${level.name}`)),
    el('p', { class: 'meta-line' },
      `Aggregated from ${meta.sampleSize} top-ranked ${sourceNames} logs (${meta.openerSampleSize} full timelines`
      + (meta.avgParse != null ? `, avg parse ${meta.avgParse}` : '') + `) · updated ${fmtDate(meta.generatedAt)}`),
    scopeBanner(meta),

    section('Proposed opener',
      opener.slots.length
        ? el('div', {},
            opener.proposed
              ? el('p', { class: 'proposed-line' },
                  el('strong', {}, `≈${opener.proposed.dps?.toLocaleString() ?? '?'} DPS`),
                  ` luck-adjusted over the first 45s · ${opener.proposed.bestMeasured ? 'the best-measured opening' : 'the most common opening'} among the top logs (used by ${opener.proposed.count} of ${opener.proposed.of}${opener.proposed.avgParse != null ? `, avg parse ${opener.proposed.avgParse}` : ''})`,
                  opener.proposed.unprovenHigher
                    ? el('span', { class: 'hint' },
                        ' — rarer variations below measured higher, but on too few logs (< 3) to rule out run-to-run luck')
                    : null)
              : null,
            renderOpenerStrip(opener, abilities),
            el('p', { class: 'hint' },
              'Big icons on the rail are GCDs; the small raised icons after a GCD are the oGCDs woven there. Hover any icon for the skill description.'),
            renderVariants(opener.variants, abilities))
        : el('p', { class: 'hint' }, 'Not enough opener data for a consensus.')),

    burst
      ? section('Average burst window',
          el('div', {},
            el('p', { class: 'hint' },
              `A real, representative burst from the top logs — the window closest to the average of ${burst.windowCount} mid-fight bursts (two or more party buffs up). Hover an icon to see how many of those windows also use it.`),
            renderOpenerStrip({ pre: burst.pre, slots: burst.slots }, abilities, { showPull: false, noFade: true })))
      : null,

    filler?.length
      ? section('Priority between bursts',
          el('div', {},
            el('p', { class: 'hint' },
              'GCD and oGCD usage outside the opener and burst windows — what actually fills the time, most-used first.'),
            fillerList(filler, abilities)))
      : null,

    section('Consumables',
      el('div', {},
        consumables.wellFedPct != null
          ? el('p', {}, `${consumables.wellFedPct}% of top logs had food active (the log records the buff, not which dish — check a linked log's gear notes for specifics).`)
          : null,
        consumables.potions?.length
          ? freqBars(consumables.potions.map((p) => ({ label: p.name, count: p.count, pct: p.pct })))
          : el('p', { class: 'hint' }, 'No potion usage detected.'))),

    // FFXIV combat logs don't record gear, so this section only appears if
    // that ever changes upstream.
    gear?.sets?.length
      ? section('Gear',
          el('div', {},
            el('h4', {}, 'Most common full sets'),
            ...gear.sets.map((s) =>
              el('details', { class: 'gear-set' },
                el('summary', {}, `${s.count} of ${meta.sampleSize} logs · ${s.items.length} pieces`),
                el('ul', {}, ...s.items.map((it) =>
                  el('li', {}, `${it.name}${it.itemLevel ? ` (i${it.itemLevel})` : ''}`))))),
            el('h4', {}, 'Item popularity'),
            freqBars(gear.items.slice(0, 15).map((it) => ({ label: it.name, count: it.count, pct: it.pct })))))
      : null,

    section('Cast rates',
      el('div', { class: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {},
            el('th', {}, 'Ability'), el('th', {}, 'Casts/min'), el('th', {}, 'Typical range'),
            el('th', {}, 'Dmg share'), el('th', {}, 'Used in'))),
          el('tbody', {},
            ...castStats.slice(0, 15).map((s) => castStatRow(s, abilities)),
            ...(castStats.length > 15
              ? [el('tr', { class: 'show-more-row' },
                  el('td', { colspan: '5' },
                    el('button', {
                      class: 'show-more',
                      onclick: (e) => {
                        const tbody = e.target.closest('tbody');
                        e.target.closest('tr').remove();
                        for (const s of castStats.slice(15, 60)) tbody.append(castStatRow(s, abilities));
                      },
                    }, `Show ${castStats.length - 15} more abilities`)))]
              : []))))),

    section('Source logs',
      el('div', {},
        el('p', { class: 'hint' }, 'Every number on this page is derived from these ranked FF Logs kills:'),
        el('ol', { class: 'log-list' }, ...logs.map((l) =>
          el('li', {},
            el('a', { href: l.url, target: '_blank', rel: 'noopener' }, l.player),
            ` — ${Math.round(l.rdps)} rdps${l.parse != null ? ` · p${l.parse}` : ''}${l.durationMs ? ` · ${fmtDuration(l.durationMs)}` : ''}${l.via ? ` · ${l.via.toUpperCase()}` : ''}${l.patch ? ` · ${l.patch}` : ''}`))))),

    renderFooter(meta.generatedAt),
  );
}

/** Balance-style opener diagram: GCDs on a rail with name + slot number
 * below; oGCDs raised "exponent-style" right after the GCD they follow. */
function renderOpenerStrip(opener, abilities, opts = {}) {
  const { showPull = true, noFade = false } = opts;
  const strip = el('div', { class: 'opener-rail' });
  if (opener.pre?.length) {
    strip.append(el('div', { class: 'pre-group' },
      el('div', { class: 'weave-sup pre-weaves' }, ...opener.pre.map((w) => weaveIcon(w, abilities))),
      el('span', { class: 'gcd-name' }, showPull ? 'pre-pull' : 'lead-in')));
  }
  if (showPull) strip.append(el('div', { class: 'pull-divider' }, el('span', {}, 'Pull')));
  opener.slots.forEach((slot, i) => {
    const name = abilities?.[slot.abilityId]?.name ?? `#${slot.abilityId}`;
    const time = slot.t != null ? `~${(slot.t / 1000).toFixed(1)}s · ` : '';
    strip.append(el('div', { class: 'opener-slot' },
      el('div', {
        class: 'gcd-block',
        style: noFade ? '' : `opacity:${Math.max(0.65, slot.agreementPct / 100)}`,
        'data-ctx': noFade
          ? `${time}${slot.agreementPct}% of burst windows use this`
          : `${time}${slot.agreementPct}% of these logs agree up to here`,
      },
        abilityIcon(slot.abilityId, abilities),
        el('span', { class: 'gcd-name' }, name),
        el('span', { class: 'gcd-num' }, String(i + 1)),
        slot.agreementPct < 100 ? el('span', { class: 'gcd-agree' }, `${slot.agreementPct}%`) : null),
      slot.weaves?.length
        ? el('div', { class: 'weave-sup' }, ...slot.weaves.map((w) => weaveIcon(w, abilities, noFade)))
        : null));
  });
  const brackets = [];
  if (opener.potionBracket) {
    brackets.push({
      ...opener.potionBracket,
      iconId: opener.potionBracket.abilityId,
      text: `Medicated · ${opener.potionBracket.pct}% of ${opener.potionBracket.via ? opener.potionBracket.via.toUpperCase() + ' ' : ''}logs`,
      title: `Potion popped here by ${opener.potionBracket.pct}% of ${opener.potionBracket.via ? opener.potionBracket.via.toUpperCase() : 'these'} logs (potion timing differs per fight); Medicated lasts 30s`,
    });
  }
  if (opener.buffBracket) {
    brackets.push({
      ...opener.buffBracket,
      text: `Party buffs · ~${opener.buffBracket.avgCount} avg · ${opener.buffBracket.pct}% of logs`,
      title: `Window where buffs from other party members are active on this player (median across logs, ~${opener.buffBracket.avgCount} distinct buffs on average)`,
    });
  }
  brackets.forEach((b, level) => attachBracket(strip, b, abilities, level));
  if (brackets.length) strip.classList.add(`brackets-${brackets.length}`);
  return el('div', { class: 'opener-scroll' }, strip);
}

/** Balance-style underline bracket spanning a time window. Positioned after
 * mount by measuring the slot elements (the layout is not time-scaled). */
function attachBracket(strip, b, abilities, level) {
  const bracket = el('div', { class: `span-bracket level-${level}`, title: b.title },
    el('span', { class: 'bracket-label' },
      b.iconId ? abilityIcon(b.iconId, abilities, 'ability-icon small') : null,
      b.text));
  strip.append(bracket);
  requestAnimationFrame(() => {
    const blocks = strip.querySelectorAll('.gcd-block');
    const from = blocks[b.fromSlot];
    const to = blocks[Math.min(b.toSlot, blocks.length - 1)];
    if (!from || !to) return bracket.remove();
    const base = strip.getBoundingClientRect().left;
    const left = from.getBoundingClientRect().left - base;
    const right = to.getBoundingClientRect().right - base;
    bracket.style.left = `${Math.round(left)}px`;
    bracket.style.width = `${Math.round(Math.max(60, right - left))}px`;
  });
}

function weaveIcon(w, abilities, noFade = false) {
  return el('div', {
    class: 'weave-item',
    style: noFade ? '' : `opacity:${Math.max(0.65, w.pct / 100)}`,
    'data-ctx': `woven here · ${w.pct}%`,
  }, abilityIcon(w.abilityId, abilities, 'ability-icon small'));
}

function renderVariants(variants, abilities) {
  if (!variants || variants.length < 2) return null;
  return el('details', { class: 'variants', open: '' },
    el('summary', {}, `${variants.length} opening variations among top logs`),
    ...variants.map((v) =>
      el('div', { class: 'variant' },
        el('span', { class: 'variant-count' }, `${v.count}×`),
        el('div', { class: 'variant-seq' }, ...v.abilityIds.map((id) => abilityIcon(id, abilities, 'ability-icon small'))),
        v.medianDps != null
          ? el('span', { class: 'variant-dps', title: 'Median opener DPS across these logs, crit/direct-hit luck normalized to each player’s full-fight rates' },
              `≈${v.medianDps.toLocaleString()} dps`)
          : null,
        v.avgParse != null
          ? el('span', { class: 'variant-parse', title: 'Average parse percentile of the logs using this opening' }, `avg parse ${v.avgParse}`)
          : null,
        v.isPrimary ? el('span', { class: 'best-badge' }, 'shown above') : null,
        v.exampleUrl ? el('a', { href: v.exampleUrl, target: '_blank', rel: 'noopener' }, 'example log') : null)),
    el('p', { class: 'hint' },
      'The diagram above shows the variation with the best luck-adjusted DPS (when enough logs measure it). DPS medians come from small samples — treat close numbers as a tie.'));
}

function fillerList(filler, abilities) {
  return el('div', { class: 'freq-bars' }, ...filler.map((f, i) => {
    const name = abilities?.[f.abilityId]?.name ?? `#${f.abilityId}`;
    return el('div', { class: 'freq-row filler-row' },
      el('span', { class: 'freq-label' },
        el('span', { class: 'filler-rank' }, `${i + 1}.`),
        abilityIcon(f.abilityId, abilities, 'ability-icon small'), ' ', name),
      el('div', { class: 'freq-track' }, el('div', { class: 'freq-fill', style: `width:${Math.min(100, f.sharePct * 2)}%` })),
      el('span', { class: 'freq-pct' }, `${f.castsPerMin}/min`));
  }));
}

function castStatRow(s, abilities) {
  return el('tr', {},
    el('td', { class: 'ability-cell' }, abilityIcon(s.abilityId, abilities, 'ability-icon small'), ' ', s.name),
    el('td', {}, String(s.median)),
    el('td', {}, `${s.p25}–${s.p75}`),
    el('td', {}, s.damageSharePct != null ? `${s.damageSharePct}%` : '—'),
    el('td', {}, `${s.usedInPct}%`));
}

function freqBars(items) {
  return el('div', { class: 'freq-bars' }, ...items.map((it) =>
    el('div', { class: 'freq-row' },
      el('span', { class: 'freq-label', title: it.label }, it.label),
      el('div', { class: 'freq-track' }, el('div', { class: 'freq-fill', style: `width:${it.pct}%` })),
      el('span', { class: 'freq-pct' }, `${it.pct}%`))));
}

function section(title, body) {
  return el('section', { class: 'panel' }, el('h2', {}, title), body);
}

function breadcrumb(links, current) {
  const bc = el('nav', { class: 'breadcrumb' });
  for (const [href, label] of links) {
    bc.append(el('a', { href }, label), ' / ');
  }
  bc.append(el('span', {}, current));
  return bc;
}

function renderFooter(generatedAt) {
  return el('footer', {},
    el('p', {},
      'Data sourced from ', el('a', { href: 'https://www.fflogs.com', target: '_blank', rel: 'noopener' }, 'FF Logs'), '. ',
      'This is a fan project, not affiliated with Square Enix or FF Logs. ',
      'FINAL FANTASY XIV © SQUARE ENIX CO., LTD.'),
    generatedAt ? el('p', { class: 'hint' }, `Data refreshed ${fmtDate(generatedAt)} · refreshes weekly`) : null);
}
