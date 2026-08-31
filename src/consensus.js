const MIN_AGREEMENT = 0.3;
const MAX_DEPTH = 24;
const OPENER_END_MS = 47000; // opener window: ~45s of play
const VARIANT_PREFIX = 12;
const WEAVE_GAP_MS = 1200;
const MIN_WEAVE_SHARE = 0.4;

/**
 * Split one log's cast list into a GCD track with attached weaves.
 * Classification comes from isGcd (XIVAPI ActionCategory); unknown ids fall
 * back to a timing heuristic (close to both neighbours = woven).
 */
function toTracks(seq, isGcd) {
  const known = (id) => isGcd.has(id);
  const gcdByTiming = (i) => {
    const prevGap = i > 0 ? seq[i].t - seq[i - 1].t : Infinity;
    return prevGap >= WEAVE_GAP_MS;
  };
  const pre = [];
  const gcds = [];
  seq.forEach((cast, i) => {
    // Item casts (potions, id >= 1e6) are always oGCDs.
    const gcd = cast.a >= 1000000 ? false : known(cast.a) ? isGcd.get(cast.a) : gcdByTiming(i);
    if (gcd) gcds.push({ a: cast.a, t: cast.t, weaves: [] });
    else if (gcds.length) gcds[gcds.length - 1].weaves.push(cast.a);
    else pre.push(cast.a);
  });
  return { pre, gcds };
}

/**
 * Build a consensus opener from per-log cast sequences.
 * @param {Array<Array<{a: number, t: number}>>} sequences ordered casts
 *   (abilityId, msFromPull) from the first ~45s, one entry per log.
 * @param {Array<{url: string}>} [meta] per-log metadata, same order.
 * @param {Map<number, boolean>} [isGcd] abilityId -> true when the action is
 *   a GCD (Weaponskill/Spell), false when an oGCD (Ability).
 */
export function buildConsensus(sequences, meta = [], isGcd = new Map()) {
  const tracks = [];
  const trackMeta = [];
  const trackOrig = []; // index back into the caller's sequences array
  sequences.forEach((seq, i) => {
    if (!seq?.length) return;
    tracks.push(toTracks(seq, isGcd));
    trackMeta.push(meta[i]);
    trackOrig.push(i);
  });
  if (!tracks.length) return { pre: [], slots: [], variants: [] };

  // Pre-pull / pre-first-GCD oGCDs, by share of logs using them.
  const preTally = new Map();
  for (const t of tracks) for (const a of new Set(t.pre)) preTally.set(a, (preTally.get(a) ?? 0) + 1);
  const pre = [...preTally.entries()]
    .filter(([, n]) => n / tracks.length >= MIN_WEAVE_SHARE)
    .sort((a, b) => b[1] - a[1])
    .map(([a, n]) => ({ abilityId: a, pct: Math.round((n / tracks.length) * 100) }));

  // Majority-prefix walk over the GCD track only — immune to weave-order jitter.
  const slots = [];
  let matching = tracks.map((_, i) => i);
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const tally = new Map();
    for (const i of matching) {
      const gcd = tracks[i].gcds[depth];
      if (!gcd) continue;
      tally.set(gcd.a, (tally.get(gcd.a) ?? 0) + 1);
    }
    if (!tally.size) break;
    let modal = null;
    for (const [ability, count] of tally) {
      if (!modal || count > modal.count || (count === modal.count && ability < modal.ability)) {
        modal = { ability, count };
      }
    }
    const next = matching.filter((i) => tracks[i].gcds[depth]?.a === modal.ability);
    const agreement = next.length / tracks.length;
    if (agreement < MIN_AGREEMENT) break;
    const times = next.map((i) => tracks[i].gcds[depth].t).sort((x, y) => x - y);
    if (times[Math.floor(times.length / 2)] > OPENER_END_MS) break;

    // Weaves used after this GCD by the supporting logs.
    const weaveTally = new Map();
    for (const i of next) {
      for (const a of new Set(tracks[i].gcds[depth].weaves)) weaveTally.set(a, (weaveTally.get(a) ?? 0) + 1);
    }
    const weaves = [...weaveTally.entries()]
      .filter(([, n]) => n / next.length >= MIN_WEAVE_SHARE)
      .sort((a, b) => b[1] - a[1])
      .map(([a, n]) => ({ abilityId: a, pct: Math.round((n / next.length) * 100) }));

    slots.push({
      abilityId: modal.ability,
      agreementPct: Math.round(agreement * 100),
      weaves,
      t: Math.round(times[Math.floor(times.length / 2)]), // median ms from pull
    });
    matching = next;
  }

  // Variants: group logs by their exact opening GCD sequence.
  const groups = new Map();
  tracks.forEach((t, i) => {
    const key = t.gcds.slice(0, VARIANT_PREFIX).map((g) => g.a).join(',');
    if (!groups.has(key)) groups.set(key, { count: 0, exampleIndex: i, members: [] });
    const g = groups.get(key);
    g.count++;
    g.members.push(trackOrig[i]);
  });
  const variants = [...groups.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([key, g]) => ({
      count: g.count,
      abilityIds: key ? key.split(',').map(Number) : [],
      exampleUrl: trackMeta[g.exampleIndex]?.url,
      members: g.members,
    }));

  return { pre, slots, variants };
}
