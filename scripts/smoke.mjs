// Node smoke test for the pure aggregation pipeline: synthetic logs -> page JSON.
// Also writes fixture JSON to scripts/fixtures/ for local frontend development:
//   node scripts/smoke.mjs
//   npx wrangler kv key put --local --binding PUB pub:index --path scripts/fixtures/index.json
//   npx wrangler kv key put --local --binding PUB pub:ucob:sam --path scripts/fixtures/page.json
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildConsensus } from '../src/consensus.js';
import { aggregateCombo, buildIndex } from '../src/aggregate.js';
import {
  normalizedOpenerDps, extractPatterns, partyBuffBracket, findBurstWindows,
  extractBurstSequences, fillerPriority,
} from '../src/rotation.js';
import { JOBS } from '../src/jobs.js';

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

// --- consensus: 3 logs agree on GCDs 1-2, one diverges at GCD 3 ---
const GCD = 2500;
const seq = (ids, weaves = []) => {
  let t = 0;
  return ids.map((a, i) => {
    t += weaves.includes(i) ? 700 : GCD;
    return { a, t };
  });
};
const opening = [
  seq([101, 102, 201, 103, 104], [2]), // 201 woven after 102
  seq([101, 102, 201, 103, 104], [2]),
  seq([101, 102, 201, 999, 104], [2]),
];
const isGcd = new Map([[101, true], [102, true], [103, true], [104, true], [999, true], [105, true], [201, false]]);
const { slots, variants } = buildConsensus(opening, opening.map((_, i) => ({ url: `https://example.com/${i}` })), isGcd);
check('consensus follows GCD majority', slots.map((s) => s.abilityId).join(',').startsWith('101,102,103'));
check('agreement decays after divergence', slots[2].agreementPct === 67 && slots[0].agreementPct === 100);
check('weave attached to its GCD', slots[1].weaves.length === 1 && slots[1].weaves[0].abilityId === 201 && slots[1].weaves[0].pct === 100);
check('variants grouped with members', variants.length === 2 && variants[0].count === 2 && variants[0].members.length === 2);
const fallback = buildConsensus(opening, [], new Map());
check('timing fallback classifies weave', fallback.slots[1]?.weaves?.[0]?.abilityId === 201);

// --- consensus stops at the ~45s opener boundary ---
const longLog = seq(Array.from({ length: 24 }, () => 101)); // 24 identical GCDs, 60s
const capped = buildConsensus([longLog, longLog], [], isGcd);
check('opener capped at ~45s', capped.slots.length <= 19 && capped.slots.length >= 17);

// --- luck normalization: hot opener window gets adjusted down ---
const fightDmg = [{ id: 101, name: 'A', icon: null, total: 100000, h: 100, c: 20, m: 40 }];
const hotWindow = [{ id: 101, name: 'A', icon: null, total: 12000, h: 10, c: 8, m: 8 }]; // 80% crit luck
const coldWindow = [{ id: 101, name: 'A', icon: null, total: 9000, h: 10, c: 2, m: 4 }]; // at fight rates
const hot = normalizedOpenerDps(hotWindow, fightDmg, 30000);
const cold = normalizedOpenerDps(coldWindow, fightDmg, 30000);
check('hot crit window normalized down', hot < 12000 / 30);
check('at-rate window unchanged', Math.abs(cold - 9000 / 30) < 0.01);

// --- rotation patterns: filler loop detected mid-fight ---
const fullFight = (n) => {
  const loop = [];
  let t = 45000;
  for (let i = 0; i < n; i++) {
    for (const a of [101, 102, 103]) {
      loop.push({ a, t });
      t += GCD;
    }
    loop.push({ a: 201, t: t - GCD + 700 }); // woven oGCD, must be ignored
  }
  // Potion popped as a weave after the third GCD; Rampart (static exclusion),
  // a healing oGCD (id 301, defensive by description) and a Limit Break
  // (id 302) — all must be stripped from displays by the aggregate layer.
  return [
    ...seq([101, 102, 103]),
    { a: 34600427, t: 8200 }, { a: 7531, t: 52000 }, { a: 301, t: 53000 }, { a: 302, t: 54000 },
    { a: 303, t: 55000 },
    ...loop,
  ];
};
const patterns = extractPatterns([fullFight(12), fullFight(12), fullFight(10)], isGcd);
check('filler loop mined', patterns.length > 0 && patterns[0].logSharePct === 100);
check('pattern is GCD-only', patterns.every((p) => !p.abilityIds.includes(201)));

// --- party buffs, burst windows, filler priority ---
const BUFFS = [
  { a: 1000786, from: 2500, to: 17500 }, { a: 1001002, from: 3600, to: 23600 },   // opener
  { a: 1000786, from: 60000, to: 75000 }, { a: 1001002, from: 61000, to: 76000 }, // burst 1
  { a: 1000786, from: 100000, to: 115000 }, { a: 1001002, from: 101000, to: 116000 }, // burst 2
];
const bb = partyBuffBracket([BUFFS, BUFFS, BUFFS]);
check('party buff bracket', bb.pct === 100 && bb.avgCount === 2 && bb.startT === 2500 && bb.endT <= 45000);
const bw = findBurstWindows(BUFFS);
check('burst windows found', bw.length === 3 && bw[1].from === 61000 && bw[1].to === 75000);
const burstSeqs = extractBurstSequences([fullFight(12), fullFight(12)], [BUFFS, BUFFS]);
check('burst sequences skip opener, hit mid-fight', burstSeqs.length === 4 && burstSeqs.every((s) => s.length >= 4));
const prio = fillerPriority([fullFight(12), fullFight(12)], [BUFFS, BUFFS]);
check('filler priority includes oGCDs, ranked', prio.some((f) => f.abilityId === 201) && prio[0].sharePct >= prio[1].sharePct);

// --- aggregate: synthetic extract rows -> page JSON ---
const enc = { id: 9999, slug: 'ucob', name: 'The Unending Coil of Bahamut (Ultimate)', level: 70, partition: 5 };
const mkRow = (i, rotationSeq) => ({
  run_id: 1,
  encounter_id: 9999,
  job: 'Samurai',
  report_code: `CODE${i}`,
  fight_id: 1,
  player_name: `Player ${i}`,
  player_server: 'Ragnarok',
  percentile: 99 - i,
  part_id: i < 7 ? 37 : 31,
  patch: i < 7 ? '7.5' : '7.4',
  source_id: i,
  rank: i + 1,
  rdps: 5000 - i * 10,
  duration_ms: 600000 + i * 1000,
  gear_json: null,
  casts_json: JSON.stringify([
    { id: 101, name: 'Gyofu', icon: '000101.png', total: 40 + i },
    { id: 102, name: 'Jinpu', icon: '000102.png', total: 20 },
    { id: 201, name: 'Meikyo Shisui', icon: '000201.png', total: 5 },
    { id: 16000, name: 'Entrechat', icon: 'step.png', total: 4 },
    { id: 16001, name: 'Jete', icon: 'step.png', total: 4 },
    { id: 303, name: 'unknown_9a6', icon: null, total: 3 },
    ...(i < 8 ? [{ id: 39727, name: 'Grade 8 Tincture of Strength', icon: 'potion.png', total: 2 }] : []),
  ]),
  consumables_json: JSON.stringify({
    wellFed: i < 9 ? { uptimePct: 100 } : null,
    medicated: { uses: 2 },
    potion: i < 8 ? { id: 39727, name: 'Grade 8 Tincture of Strength', uses: 2 } : null,
  }),
  damage_json: JSON.stringify([
    { id: 101, name: 'Gyofu', icon: '000101.png', total: 500000 + i * 1000, h: 100, c: 20, m: 40 },
    { id: 102, name: 'Jinpu', icon: '000102.png', total: 250000, h: 50, c: 10, m: 20 },
  ]),
  rotation_json: rotationSeq ? JSON.stringify(rotationSeq) : null,
  buff_windows_json: rotationSeq ? JSON.stringify(BUFFS) : null,
  opener_damage_json: rotationSeq
    ? JSON.stringify([{ id: 101, name: 'Gyofu', icon: '000101.png', total: 40000 + (i % 3) * 5000, h: 12, c: 3, m: 5 }])
    : null,
  fetched_at: new Date().toISOString(),
});
const rows = Array.from({ length: 10 }, (_, i) => mkRow(i, i < 5 ? fullFight(12) : null));
const page = aggregateCombo({
  rows, level: 70, sources: [{ id: 9999, slug: 'ucob', name: enc.name }], spec: 'Samurai', runId: 1, isGcd,
  descriptions: new Map([
    [101, 'Delivers a test attack with a potency of 100.'],
    [301, "Restores target's HP. Cure Potency: 700"],
    [302, 'Deals unaspected damage to all nearby enemies.'],
  ]),
  categories: new Map([[301, 'Ability'], [302, 'Limit Break']]),
  buildConsensus,
});

check('page keyed by level', page.level.slug === 'lv70' && page.job.slug === 'sam' && page.sources[0].slug === 'ucob');
check('sample sizes', page.meta.sampleSize === 10 && page.meta.openerSampleSize === 5);
check('opener slots present', page.opener.slots.length >= 3);
check('slots carry median timestamps', page.opener.slots.every((s) => Number.isInteger(s.t)) && page.opener.slots[0].t > 0);
check('potion bracket computed', page.opener.potionBracket?.pct === 100 && page.opener.potionBracket.fromSlot >= 0
  && page.opener.potionBracket.toSlot >= page.opener.potionBracket.fromSlot);
check('buff bracket on page', page.opener.buffBracket?.pct === 100 && page.opener.buffBracket.toSlot >= page.opener.buffBracket.fromSlot);
check('burst grid on page', page.burst?.windowCount === 10 && page.burst.slots.length >= 4);
check('burst shows repeats (full combo, not dedup)',
  new Set(page.burst.slots.map((s) => s.abilityId)).size < page.burst.slots.length);
check('filler priority on page', page.filler.length >= 3 && page.filler[0].castsPerMin > 0);
check('variant has dps + no members leak', page.opener.variants.every((v) => !('members' in v)) && page.opener.variants[0].medianDps > 0);
check('proposed opener with dps', page.opener.proposed?.count === 5 && page.opener.proposed.dps > 0);
check('avg parse on proposed + variants + meta',
  page.opener.proposed.avgParse >= 70 && page.opener.variants[0].avgParse > 0 && page.meta.avgParse > 0);
check('patches metadata with per-patch counts',
  page.meta.patches.length === 2 && page.meta.patches[0].patch === '7.5' && page.meta.patches[0].logCount === 7);
check('logs carry parse + patch', page.logs[0].parse >= 90 && page.logs[0].patch === '7.5');
check('scope label defaults to all', page.meta.scope === 'all');
check('primary variant flagged', page.opener.variants.filter((v) => v.isPrimary).length === 1);
const inDisplays = (id) => page.filler.some((f) => f.abilityId === id)
  || page.opener.slots.some((s) => s.abilityId === id || s.weaves.some((w) => w.abilityId === id))
  || (page.burst?.slots ?? []).some((s) => s.abilityId === id || s.weaves.some((w) => w.abilityId === id));
check('static defensives stripped from displays', !inDisplays(7531));
check('described heals stripped from displays', !inDisplays(301));
check('limit breaks stripped from displays', !inDisplays(302));
check('unresolvable ability names stripped', !inDisplays(303));
check('descriptions merged into abilities', page.abilities[101].desc?.includes('potency'));
check('dance steps canonicalized', page.abilities[15999]?.name.startsWith('Dance Step')
  && !page.castStats.some((c) => c.abilityId === 16000 || c.abilityId === 16001)
  && page.castStats.some((c) => c.abilityId === 15999));
check('patterns on page', page.patterns.length > 0);
check('cast stats have damage share', page.castStats[0].damageSharePct > 0 && page.castStats[0].abilityId === 101);
check('potion frequency', page.consumables.potions[0].count === 8 && page.consumables.wellFedPct === 90);
check('logs have urls', page.logs[0].url.includes('CODE0'));

// --- index ---
const index = buildIndex({
  counts: [
    { encounter_id: 9999, job: 'Samurai', n: 10 },
    { encounter_id: 9998, job: 'Samurai', n: 7 },
  ],
  encounters: [enc, { ...enc, id: 9998, slug: 'uwu', name: "The Weapon's Refrain" }],
});
check('index keyed by level', index.levels.length === 1 && index.levels[0].slug === 'lv70' && index.levels[0].sources.length === 2);
check('index lists all jobs', index.levels[0].jobs.length === JOBS.length);
check('index merges same-level samples', index.levels[0].jobs.find((j) => j.slug === 'sam').sampleSize === 17);

mkdirSync(new URL('./fixtures', import.meta.url), { recursive: true });
writeFileSync(new URL('./fixtures/page.json', import.meta.url), JSON.stringify(page, null, 2));
writeFileSync(new URL('./fixtures/index.json', import.meta.url), JSON.stringify(index, null, 2));
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed; fixtures written to scripts/fixtures/');
process.exit(failures ? 1 : 0);
