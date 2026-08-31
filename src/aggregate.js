import { jobBySpec, JOBS } from './jobs.js';
import { EXCLUDED_ABILITIES } from './excluded-abilities.js';
import {
  normalizedOpenerDps, extractPatterns, partyBuffBracket, burstProfile, fillerPriority,
} from './rotation.js';

const PRIMARY_MIN_DPS_SAMPLE = 3; // variant needs this many DPS samples to lead

// Dancer's four dance steps come in RNG order each dance — treat them as one
// generic "Dance Step" so they can't fragment consensus, variants, or stats.
// 15999 Emboite, 16000 Entrechat, 16001 Jete, 16002 Pirouette.
const ABILITY_CANON = new Map([[16000, 15999], [16001, 15999], [16002, 15999]]);

// Data-driven defensive detection: an ability that never deals damage in any
// sampled log AND whose in-game description reads like healing/mitigation is
// hidden from the opener/burst/priority displays (heals, shields, party mits
// like Shield Samba — while damage-neutral OFFENSIVE tools like Battle Litany
// or Meikyo Shisui stay, since their descriptions don't match).
export const DEFENSIVE_DESC = new RegExp(
  [
    'restor(?:es|ing|e)[^.]{0,40}\\bhp\\b', // heals ("restores target's HP")
    'cure potency', // heals + regens (Regen, Sacred Soil, Kardia)
    'healing over time',
    'healing spell', // heal enablers (Zoe, Synastry)
    'barrier', // shields (Adloquium, Succor, Manaward)
    'hp recovery', // healing buffs (Nature's Minne)
    'reduc(?:es|ing)[^.]{0,30}damage taken', // mitigation (Shield Samba, Troubadour)
    'suffer \\d+% of all damage', // area mitigation (Sacred Soil)
    'nullif(?:ies|ying)[^.]{0,30}damage',
    'invulnerab',
    'resurrect',
  ].join('|'),
  'i'
);
// Technical Finish DOUBLE-logs: the real cast (16193-16196) plus a duplicate
// display event (33215-33218) ~0.5s later. Drop the duplicates entirely.
const DUPLICATE_EVENTS = new Set([33215, 33216, 33217, 33218]);
const CANON_NAMES = new Map([[15999, 'Dance Step (random order)']]);
const canon = (id) => ABILITY_CANON.get(id) ?? id;

const OPENER_WINDOW_MS = 45000;

const reportUrl = (code, fightId) => `https://www.fflogs.com/reports/${code}#fight=${fightId}`;

const median = (sorted) => sorted[Math.floor(sorted.length / 2)];
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

/**
 * Build the published page JSON for one (level, job) from the extract rows of
 * every same-level encounter. Pure aside from the injected buildConsensus.
 */
export function aggregateCombo({ rows, level, sources, spec, runId, isGcd, descriptions, categories, buildConsensus, scope = 'all' }) {
  const job = jobBySpec(spec);
  if (!job || !level || !sources?.length || !rows.length) return null;
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  // Merge ordering across encounters: best parses first.
  rows = rows.slice().sort((a, b) => (b.rdps ?? 0) - (a.rdps ?? 0));

  // Opener consensus + rotation analysis over rows with a full cast timeline.
  // Defensive/utility cooldowns are stripped up front so they never surface
  // in the opener, burst, or priority displays.
  const damagingIds = new Set();
  for (const r of rows) {
    if (!r.damage_json) continue;
    for (const e of JSON.parse(r.damage_json)) if (e.total > 0) damagingIds.add(canon(e.id));
  }
  // Names FFLogs could not resolve ("unknown_9a6") are useless in a guide.
  const namedUnknown = new Set();
  for (const r of rows) {
    if (!r.casts_json) continue;
    for (const c of JSON.parse(r.casts_json)) if (/^unknown[_-]/i.test(c.name ?? '')) namedUnknown.add(c.id);
  }
  // Hidden from rotation displays: non-damaging defensives (by description),
  // Limit Breaks (once-per-fight, not something you plan around), item
  // manipulation, and unresolvable ability names.
  const HIDDEN_CATEGORIES = new Set(['Limit Break', 'Item Manipulation']);
  const isDefensive = (id) =>
    HIDDEN_CATEGORIES.has(categories?.get(id)) ||
    namedUnknown.has(id) ||
    (!damagingIds.has(canon(id)) && DEFENSIVE_DESC.test(descriptions?.get(id) ?? ''));

  const openerRows = rows.filter((r) => r.rotation_json);
  const sequences = openerRows.map((r) =>
    JSON.parse(r.rotation_json)
      .filter((c) => !EXCLUDED_ABILITIES.has(c.a) && !DUPLICATE_EVENTS.has(c.a) && !isDefensive(c.a))
      .map((c) => (ABILITY_CANON.has(c.a) ? { ...c, a: canon(c.a) } : c))
  );
  const openerMeta = openerRows.map((r) => ({ url: reportUrl(r.report_code, r.fight_id) }));
  const gcdMap = isGcd ?? new Map();

  // Pass 1: group all logs into opening variants and score each by
  // luck-adjusted DPS (crit/DH rescaled to fight-wide rates).
  const full = buildConsensus(sequences, openerMeta, gcdMap);
  const variants = full.variants;
  const openerDps = openerRows.map((r) =>
    r.opener_damage_json && r.damage_json
      ? normalizedOpenerDps(JSON.parse(r.opener_damage_json), JSON.parse(r.damage_json), OPENER_WINDOW_MS)
      : null
  );
  for (const v of variants) {
    const dps = (v.members ?? []).map((i) => openerDps[i]).filter((x) => x != null).sort((a, b) => a - b);
    v.medianDps = dps.length ? Math.round(dps[Math.floor(dps.length / 2)]) : null;
    v.dpsSample = dps.length;
    const parses = (v.members ?? []).map((i) => openerRows[i].percentile).filter((x) => x != null);
    v.avgParse = parses.length ? Math.round(parses.reduce((a, b) => a + b, 0) / parses.length) : null;
  }

  // The proposed opener is the best-MEASURED variant (given enough DPS
  // samples), not merely the most popular one.
  const qualified = variants.filter((v) => v.dpsSample >= PRIMARY_MIN_DPS_SAMPLE && v.medianDps != null);
  const primary = qualified.length
    ? qualified.reduce((a, b) => (b.medianDps > a.medianDps ? b : a))
    : variants[0];

  // Pass 2: consensus over just the primary variant's logs — the diagram shows
  // that opening in full, with within-variant agreement.
  let pre = full.pre;
  let slots = full.slots;
  let proposed = null;
  let primaryMembers = null;
  if (primary?.members?.length) {
    primaryMembers = primary.members;
    const p2 = buildConsensus(
      primary.members.map((i) => sequences[i]),
      primary.members.map((i) => openerMeta[i]),
      gcdMap
    );
    pre = p2.pre;
    slots = p2.slots;
    proposed = {
      dps: primary.medianDps,
      avgParse: primary.avgParse,
      count: primary.count,
      of: sequences.length,
      bestMeasured: qualified.length > 1,
      // A rarer variant measured higher but lacks the samples to be trusted.
      unprovenHigher: variants.some(
        (v) => v !== primary && v.medianDps != null && v.medianDps > (primary.medianDps ?? 0) && v.dpsSample < PRIMARY_MIN_DPS_SAMPLE
      ),
    };
  }
  for (const v of variants) {
    v.isPrimary = v === primary;
    delete v.members;
  }

  const patterns = extractPatterns(sequences, gcdMap);

  // Map a time span onto consensus slot indices (for bracket rendering).
  const mapToSlots = (startT, endT) => {
    let fromSlot = slots.findIndex((s) => s.t >= startT);
    if (fromSlot === -1) fromSlot = slots.length - 1;
    let toSlot = slots.length - 1;
    for (let i = slots.length - 1; i >= 0; i--) {
      if (slots[i].t <= endT) { toSlot = i; break; }
    }
    return { fromSlot, toSlot: Math.max(toSlot, fromSlot) };
  };

  // Medicated bracket: where the top logs pop their potion, spanning the
  // buff's 30s duration, mapped onto consensus slot indices. Potion TIMING is
  // encounter-specific (e.g. UCoB pots on the opener, UWU holds it), so the
  // bracket is computed per source encounter and the strongest one is shown,
  // labeled with its fight.
  let potionBracket = null;
  if (slots.length) {
    let best = null;
    for (const src of sources) {
      const encSeqs = sequences.filter((_, i) => openerRows[i].encounter_id === src.id);
      if (!encSeqs.length) continue;
      const casts = encSeqs.map((seq) => seq.find((c) => c.a >= 1000000 && c.t <= 40000)).filter(Boolean);
      const share = casts.length / encSeqs.length;
      if (share >= 0.3 && (!best || share > best.share)) best = { share, casts, src };
    }
    if (best) {
      const times = best.casts.map((c) => c.t).sort((a, b) => a - b);
      const startT = times[Math.floor(times.length / 2)];
      const endT = startT + 30000;
      potionBracket = {
        abilityId: best.casts[0].a,
        pct: Math.round(best.share * 100),
        via: sources.length > 1 ? best.src.slug : null,
        startT, endT,
        ...mapToSlots(startT, endT),
      };
    }
  }

  // Party-buffs bracket + burst-window consensus + filler priority, all built
  // on the buff windows received by each player (all opener logs).
  const buffWindowsPerLog = openerRows.map((r) => (r.buff_windows_json ? JSON.parse(r.buff_windows_json) : []));
  let buffBracket = null;
  const bb = slots.length ? partyBuffBracket(buffWindowsPerLog) : null;
  if (bb) buffBracket = { ...bb, ...mapToSlots(bb.startT, bb.endT) };

  const burst = burstProfile(sequences, buffWindowsPerLog, gcdMap);

  const filler = fillerPriority(sequences, buffWindowsPerLog);

  // Ability id -> {name, icon, desc} map from cast tables (covers opener ids
  // too, since anything cast also appears in the fight's cast table).
  const abilities = {};
  for (const r of rows) {
    if (!r.casts_json) continue;
    for (const c of JSON.parse(r.casts_json)) {
      const id = canon(c.id);
      if (!abilities[id]) {
        abilities[id] = {
          name: CANON_NAMES.get(id) ?? c.name,
          icon: c.icon,
          desc: CANON_NAMES.has(id) ? undefined : descriptions?.get(c.id) || undefined,
        };
      }
    }
  }

  // Cast stats: median / IQR of per-log casts PER MINUTE (comparable across
  // encounters of different fight lengths), plus each ability's share of the
  // player's total damage across the sampled logs.
  const perAbility = new Map();
  const statRows = rows.filter((r) => r.casts_json && r.duration_ms > 0);
  for (const r of statRows) {
    const perLog = new Map(); // merge canonicalized ids within one log first
    for (const c of JSON.parse(r.casts_json)) {
      const id = canon(c.id);
      perLog.set(id, (perLog.get(id) ?? 0) + c.total);
    }
    for (const [id, total] of perLog) {
      if (!perAbility.has(id)) perAbility.set(id, []);
      perAbility.get(id).push(Math.round((total / (r.duration_ms / 60000)) * 10) / 10);
    }
  }
  const damageByAbility = new Map();
  let damageTotal = 0;
  for (const r of rows) {
    if (!r.damage_json) continue;
    for (const e of JSON.parse(r.damage_json)) {
      const id = canon(e.id);
      damageByAbility.set(id, (damageByAbility.get(id) ?? 0) + e.total);
      damageTotal += e.total;
      if (!abilities[id] && e.name) abilities[id] = { name: CANON_NAMES.get(id) ?? e.name, icon: e.icon };
    }
  }
  const castStats = [...perAbility.entries()]
    .map(([id, totals]) => {
      const sorted = totals.slice().sort((a, b) => a - b);
      const dmg = damageByAbility.get(Number(id));
      return {
        abilityId: Number(id),
        name: abilities[id]?.name ?? String(id),
        median: median(sorted),
        p25: percentile(sorted, 0.25),
        p75: percentile(sorted, 0.75),
        usedInPct: Math.round((totals.length / statRows.length) * 100),
        damageSharePct: dmg && damageTotal ? Math.round((dmg / damageTotal) * 1000) / 10 : null,
      };
    })
    .sort((a, b) => (b.damageSharePct ?? -1) - (a.damageSharePct ?? -1) || b.median - a.median);

  // Consumables: potion name frequency + food (Well Fed) prevalence.
  const consRows = rows.filter((r) => r.consumables_json).map((r) => JSON.parse(r.consumables_json));
  const potionCounts = new Map();
  let fedCount = 0;
  for (const c of consRows) {
    if (c.wellFed) fedCount++;
    if (c.potion?.name) potionCounts.set(c.potion.name, (potionCounts.get(c.potion.name) ?? 0) + 1);
  }
  const consumables = {
    wellFedPct: consRows.length ? Math.round((fedCount / consRows.length) * 100) : null,
    potions: [...potionCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({
        name,
        count,
        pct: Math.round((count / consRows.length) * 100),
      })),
  };

  // Gear: group identical full sets; also per-item frequency.
  const gearRows = rows.filter((r) => r.gear_json);
  const setGroups = new Map();
  const itemCounts = new Map();
  for (const r of gearRows) {
    const gear = JSON.parse(r.gear_json).filter((g) => g?.name && g.name !== 'Unknown Item');
    const key = gear.map((g) => g.id).sort((a, b) => a - b).join(',');
    if (!setGroups.has(key)) {
      setGroups.set(key, { count: 0, items: gear.map((g) => ({ id: g.id, name: g.name, itemLevel: g.itemLevel ?? null })) });
    }
    setGroups.get(key).count++;
    for (const g of gear) {
      const k = `${g.id}:${g.name}`;
      itemCounts.set(k, (itemCounts.get(k) ?? 0) + 1);
    }
  }
  const gear = {
    sets: [...setGroups.values()].sort((a, b) => b.count - a.count).slice(0, 5),
    items: [...itemCounts.entries()]
      .map(([k, count]) => {
        const [id, name] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
        return { id: Number(id), name, count, pct: Math.round((count / gearRows.length) * 100) };
      })
      .sort((a, b) => b.count - a.count),
  };

  return {
    level: { level, slug: `lv${level}`, name: `Level ${level}` },
    sources: sources.map((s) => ({ id: s.id, slug: s.slug, name: s.name })),
    job: { slug: job.slug, specName: job.spec, name: job.name, role: job.role, icon: job.icon },
    meta: {
      generatedAt: new Date().toISOString(),
      runId,
      scope, // 'all' (recent patches merged) | 'current' (latest patch only)
      patches: (() => {
        const byPatch = new Map();
        for (const r of rows) {
          const key = r.patch ?? '?';
          byPatch.set(key, (byPatch.get(key) ?? 0) + 1);
        }
        return [...byPatch.entries()]
          .sort((a, b) => parseFloat(b[0]) - parseFloat(a[0]))
          .map(([patch, logCount]) => ({ patch, logCount }));
      })(),
      avgParse: (() => {
        const p = rows.map((r) => r.percentile).filter((x) => x != null);
        return p.length ? Math.round(p.reduce((a, b) => a + b, 0) / p.length) : null;
      })(),
      sampleSize: rows.length,
      openerSampleSize: openerRows.length,
      attribution: 'Data sourced from FF Logs (fflogs.com)',
    },
    abilities,
    opener: { pre, slots, variants, proposed, potionBracket, buffBracket },
    burst,
    filler,
    patterns,
    gear,
    consumables,
    castStats,
    logs: rows.slice(0, 150).map((r) => ({
      rank: r.rank,
      parse: r.percentile != null ? Math.round(r.percentile) : null,
      patch: r.patch ?? null,
      via: sourceById.get(r.encounter_id)?.slug ?? null,
      player: r.player_server ? `${r.player_name} @ ${r.player_server}` : r.player_name,
      rdps: r.rdps,
      durationMs: r.duration_ms,
      url: reportUrl(r.report_code, r.fight_id),
    })),
  };
}

/** Build the site index: one entry per sync level, encounters as sources. */
export function buildIndex({ counts, encounters }) {
  const levels = [...new Set(encounters.map((e) => e.level))].sort((a, b) => a - b);
  return {
    generatedAt: new Date().toISOString(),
    levels: levels.map((level) => {
      // Credit only encounters that contributed data this run.
      const withData = new Set(counts.map((c) => c.encounter_id));
      const encs = encounters.filter((e) => e.level === level && withData.has(e.id));
      if (!encs.length) return null;
      const ids = new Set(encs.map((e) => e.id));
      return {
        level,
        slug: `lv${level}`,
        name: `Level ${level}`,
        sources: encs.map((e) => e.name),
        jobs: JOBS.map((job) => {
          const n = counts
            .filter((r) => ids.has(r.encounter_id) && r.job === job.spec)
            .reduce((sum, r) => sum + r.n, 0);
          return { slug: job.slug, name: job.name, role: job.role, icon: job.icon, sampleSize: n };
        }),
      };
    }).filter(Boolean),
  };
}
