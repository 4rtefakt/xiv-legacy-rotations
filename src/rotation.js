const CRIT_BONUS = 0.4; // FF crit multiplier ~1.40x at legacy syncs (approximation)
const DH_BONUS = 0.25; // direct hit is a fixed 1.25x
const MIDFIGHT_START_MS = 40000;
const OPENER_MS = 45000;
const BURST_MIN_OVERLAP = 2; // >= 2 party buffs active = a burst window
const BURST_LEAD_MS = 1500; // include casts slightly before the buffs land
const BURST_SPAN_MS = 16000; // fixed span so windows align across logs
const NGRAM_MIN = 3;
const NGRAM_MAX = 6;
const MIN_LOG_SHARE = 0.5;
const MIN_OCCURRENCES_PER_LOG = 3;

/**
 * Luck-adjusted opener DPS for one log.
 * Rescales each ability's opener-window damage from its window crit/DH rates
 * to the player's full-fight rates for that ability, damping crit luck.
 * Entries are slim damage rows: {id, total, h, c, m} where h/c/m combine
 * direct hits and DoT ticks.
 * @returns {number|null} normalized DPS over the window, or null without data
 */
export function normalizedOpenerDps(openerEntries, fightEntries, windowMs) {
  if (!openerEntries?.length || !windowMs) return null;
  const fightRates = new Map();
  for (const e of fightEntries ?? []) {
    if (e.h > 0) fightRates.set(e.id, { c: e.c / e.h, m: e.m / e.h });
  }
  let sum = 0;
  for (const e of openerEntries) {
    const f = fightRates.get(e.id);
    if (!f || !(e.h > 0)) {
      sum += e.total;
      continue;
    }
    const cw = e.c / e.h;
    const mw = e.m / e.h;
    const expected = (1 + CRIT_BONUS * f.c) * (1 + DH_BONUS * f.m);
    const observed = (1 + CRIT_BONUS * cw) * (1 + DH_BONUS * mw);
    sum += e.total * (expected / observed);
  }
  return sum / (windowMs / 1000);
}

/**
 * Merged party-buff bracket over the opener window.
 * @param {Array<Array<{a, from, to}>>} buffWindowsPerLog per opener log
 * @returns {{pct, avgCount, startT, endT}|null}
 */
export function partyBuffBracket(buffWindowsPerLog) {
  const perLog = buffWindowsPerLog
    .map((ws) => (ws ?? []).filter((w) => w.from < OPENER_MS && w.to > 0))
    .filter((ws) => ws.length);
  if (!buffWindowsPerLog.length || perLog.length / buffWindowsPerLog.length < 0.3) return null;
  const med = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)];
  return {
    pct: Math.round((perLog.length / buffWindowsPerLog.length) * 100),
    avgCount: Math.round((perLog.reduce((n, ws) => n + new Set(ws.map((w) => w.a)).size, 0) / perLog.length) * 10) / 10,
    startT: Math.max(0, med(perLog.map((ws) => Math.min(...ws.map((w) => w.from))))),
    endT: Math.min(OPENER_MS, med(perLog.map((ws) => Math.max(...ws.map((w) => Math.min(w.to, OPENER_MS)))))),
  };
}

/** Intervals where >= minOverlap party buffs are active simultaneously. */
export function findBurstWindows(buffWindows, minOverlap = BURST_MIN_OVERLAP) {
  const edges = [];
  for (const w of buffWindows ?? []) {
    edges.push([w.from, 1], [w.to, -1]);
  }
  edges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  let depth = 0;
  let start = null;
  for (const [t, d] of edges) {
    depth += d;
    if (depth >= minOverlap && start == null) start = t;
    else if (depth < minOverlap && start != null) {
      out.push({ from: start, to: t });
      start = null;
    }
  }
  // Merge near-adjacent intervals (buff application jitter).
  const merged = [];
  for (const w of out) {
    const last = merged[merged.length - 1];
    if (last && w.from - last.to < 1000) last.to = w.to;
    else merged.push({ ...w });
  }
  return merged;
}

/**
 * Collect burst-window cast sequences (re-anchored to the window start) from
 * every mid-fight burst of every log, for consensus over "the average burst".
 */
export function extractBurstSequences(sequences, buffWindowsPerLog) {
  const out = [];
  sequences.forEach((seq, i) => {
    for (const b of findBurstWindows(buffWindowsPerLog[i] ?? [])) {
      if (b.from < OPENER_MS + 5000) continue; // the opener has its own diagram
      const casts = (seq ?? [])
        .filter((c) => c.t >= b.from - BURST_LEAD_MS && c.t <= b.from + BURST_SPAN_MS)
        .map((c) => ({ a: c.a, t: c.t - b.from + BURST_LEAD_MS }));
      if (casts.length >= 4) out.push(casts);
    }
  });
  return out;
}

/**
 * The "average burst window" as a full timed combo. Burst casts are not
 * position-consistent across windows (players enter them mid-combo, so both
 * prefix consensus and per-position modal casts collapse for combo jobs).
 * Instead: pick the REPRESENTATIVE window — the real burst whose ability
 * usage is closest (cosine similarity) to the average of all windows — and
 * show its actual sequence, annotating every cast with the share of all
 * windows that also use that ability.
 */
export function burstProfile(sequences, buffWindowsPerLog, isGcd) {
  const wins = extractBurstSequences(sequences, buffWindowsPerLog);
  if (wins.length < 8) return null;

  // Per-window ability-count vectors, the mean vector, and per-ability shares.
  const vecs = wins.map((w) => {
    const v = new Map();
    for (const c of w) if (c.a < 1000000) v.set(c.a, (v.get(c.a) ?? 0) + 1);
    return v;
  });
  const share = new Map();
  const mean = new Map();
  for (const v of vecs) {
    for (const [a, n] of v) {
      share.set(a, (share.get(a) ?? 0) + 1);
      mean.set(a, (mean.get(a) ?? 0) + n / vecs.length);
    }
  }
  let meanNorm = 0;
  for (const [, m] of mean) meanNorm += m * m;

  let best = -1;
  let bestScore = -1;
  vecs.forEach((v, i) => {
    let dot = 0;
    let norm = 0;
    for (const [a, n] of v) {
      dot += n * (mean.get(a) ?? 0);
      norm += n * n;
    }
    const score = dot / Math.sqrt(norm * meanNorm || 1);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });

  const pctOf = (a) => Math.round(((share.get(a) ?? 0) / wins.length) * 100);
  const pre = [];
  const slots = [];
  for (const c of wins[best]) {
    if (c.a >= 1000000) continue; // potions have their own bracket
    if (isGcd.get(c.a) === true) {
      slots.push({ abilityId: c.a, agreementPct: pctOf(c.a), t: c.t, weaves: [] });
    } else if (slots.length) {
      slots[slots.length - 1].weaves.push({ abilityId: c.a, pct: pctOf(c.a) });
    } else {
      pre.push({ abilityId: c.a, pct: pctOf(c.a) });
    }
  }
  if (slots.length < 3) return null;
  return { windowCount: wins.length, representative: true, pre, slots };
}

/**
 * Ability priority between bursts: GCD and oGCD usage outside the opener and
 * burst windows (item casts excluded).
 * @returns {Array<{abilityId, castsPerMin, sharePct}>}
 */
export function fillerPriority(sequences, buffWindowsPerLog) {
  const counts = new Map();
  let totalCasts = 0;
  let totalMs = 0;
  sequences.forEach((seq, i) => {
    const casts = (seq ?? []).filter((c) => c.t > OPENER_MS && c.a < 1000000);
    if (!casts.length) return;
    const bursts = findBurstWindows(buffWindowsPerLog[i] ?? []);
    const inBurst = (t) => bursts.some((b) => t >= b.from - BURST_LEAD_MS && t <= b.from + BURST_SPAN_MS);
    let kept = 0;
    for (const c of casts) {
      if (inBurst(c.t)) continue;
      counts.set(c.a, (counts.get(c.a) ?? 0) + 1);
      kept++;
    }
    totalCasts += kept;
    const span = casts[casts.length - 1].t - OPENER_MS;
    const burstMs = bursts.reduce((n, b) => n + Math.min(BURST_SPAN_MS, Math.max(0, b.to - b.from)), 0);
    totalMs += Math.max(1, span - burstMs);
  });
  if (!totalCasts) return [];
  return [...counts.entries()]
    .map(([abilityId, n]) => ({
      abilityId,
      castsPerMin: Math.round((n / (totalMs / 60000)) * 10) / 10,
      sharePct: Math.round((n / totalCasts) * 1000) / 10,
    }))
    .sort((a, b) => b.sharePct - a.sharePct)
    .slice(0, 12);
}

/**
 * Mine the recurring mid-fight GCD loops from full-fight cast sequences.
 * @param {Array<Array<{a: number, t: number}>>} sequences full-fight casts per log
 * @param {Map<number, boolean>} isGcd abilityId -> is GCD
 * @returns {Array<{abilityIds: number[], occurrences: number, logSharePct: number}>}
 */
export function extractPatterns(sequences, isGcd) {
  const logs = sequences
    .map((seq) =>
      (seq ?? [])
        .filter((c) => c.t > MIDFIGHT_START_MS && c.a < 1000000 && isGcd.get(c.a) === true)
        .map((c) => c.a)
    )
    .filter((ids) => ids.length >= NGRAM_MAX * 2);
  if (!logs.length) return [];

  // Count n-gram occurrences per log.
  const perLog = logs.map((ids) => {
    const counts = new Map();
    for (let n = NGRAM_MIN; n <= NGRAM_MAX; n++) {
      for (let i = 0; i + n <= ids.length; i++) {
        const key = ids.slice(i, i + n).join(',');
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  });

  // Aggregate: a pattern counts for a log when it repeats there.
  const agg = new Map();
  for (const counts of perLog) {
    for (const [key, n] of counts) {
      if (n < MIN_OCCURRENCES_PER_LOG) continue;
      const cur = agg.get(key) ?? { occurrences: 0, logCount: 0 };
      cur.occurrences += n;
      cur.logCount += 1;
      agg.set(key, cur);
    }
  }

  let patterns = [...agg.entries()]
    .map(([key, v]) => ({
      key,
      abilityIds: key.split(',').map(Number),
      occurrences: v.occurrences,
      logSharePct: Math.round((v.logCount / logs.length) * 100),
    }))
    .filter((p) => p.logSharePct >= MIN_LOG_SHARE * 100);

  // Subsumption: drop a short pattern when a kept longer one contains it and
  // repeats nearly as often (the longer loop is the informative one).
  patterns.sort((a, b) => b.abilityIds.length - a.abilityIds.length || b.occurrences - a.occurrences);
  const kept = [];
  for (const p of patterns) {
    const swallowed = kept.some(
      (q) => `,${q.key},`.includes(`,${p.key},`) && q.occurrences >= 0.6 * p.occurrences
    );
    if (!swallowed) kept.push(p);
  }

  return kept
    .sort((a, b) => b.occurrences * b.abilityIds.length - a.occurrences * a.abilityIds.length)
    .slice(0, 5)
    .map(({ key, ...p }) => p);
}
