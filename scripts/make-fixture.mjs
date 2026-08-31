// Build realistic UI fixtures from a local test crawl database (node:sqlite).
// The old opener_json (45s window) stands in for rotation_json; mid-fight data
// and damage tables are synthesized from each log's own real casts so the
// patterns / DPS / damage-share UI has plausible content to render.
//   node scripts/make-fixture.mjs <path-to.sqlite>
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildConsensus } from '../src/consensus.js';
import { aggregateCombo, buildIndex } from '../src/aggregate.js';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('usage: node scripts/make-fixture.mjs <sqlite path>');
const db = new DatabaseSync(dbPath, { readOnly: true });

const isGcd = new Map(
  db.prepare('SELECT id, category FROM ability_meta').all().map((r) => [r.id, r.category !== 'Ability'])
);

// Rough per-hit damage weights so damage shares look plausible.
const WEIGHT = { 'Midare Setsugekka': 640, Higanbana: 500, 'Hissatsu: Guren': 800, 'Ogi Namikiri': 800, Fire: 180, 'Fire III': 240, 'Fire IV': 310, Thunder: 40, 'Thunder III': 70, Foul: 650, Flare: 280 };
const weightOf = (name) => WEIGHT[name] ?? 160;

function synthDamage(casts, scale = 1) {
  return casts
    .filter((c) => c.id < 1000000)
    .map((c, i) => {
      const h = Math.max(1, Math.round(c.total * scale));
      const critRate = 0.18 + ((i * 7) % 10) / 100;
      const dhRate = 0.35 + ((i * 5) % 12) / 100;
      return {
        id: c.id, name: c.name, icon: c.icon,
        total: Math.round(h * weightOf(c.name) * 10),
        h, c: Math.round(h * critRate), m: Math.round(h * dhRate),
      };
    });
}

function synthRotation(opener) {
  // Tile the log's own real 10s+ opener slice out to ~5 minutes so the
  // pattern miner has repeating mid-fight content.
  const seq = [...opener];
  const loop = opener.filter((c) => c.t > 8000);
  if (loop.length >= 4) {
    let t = opener[opener.length - 1]?.t ?? 45000;
    for (let rep = 0; rep < 8; rep++) {
      for (const c of loop) {
        t += isGcd.get(c.a) === false ? 700 : 2200;
        seq.push({ a: c.a, t });
      }
    }
  }
  return seq;
}

function loadRows(runId, job) {
  return db
    .prepare('SELECT * FROM extracts WHERE run_id = ? AND job = ? AND casts_json IS NOT NULL ORDER BY rank')
    .all(runId, job)
    .map((r) => {
      const casts = JSON.parse(r.casts_json);
      const opener = r.opener_json ? JSON.parse(r.opener_json) : null;
      return {
        ...r,
        damage_json: JSON.stringify(synthDamage(casts)),
        rotation_json: opener ? JSON.stringify(synthRotation(opener)) : null,
        opener_damage_json: opener
          ? JSON.stringify(synthDamage(casts.filter((c) => opener.some((o) => o.a === c.id)), 0.04))
          : null,
      };
    });
}

const encounters = [
  { slug: 'ucob', id: 1073, name: 'The Unending Coil of Bahamut', level: 70, partition: 37 },
  { slug: 'uwu', id: 1074, name: "The Weapon's Refrain", level: 70, partition: 37 },
  { slug: 'tea', id: 1075, name: 'The Epic of Alexander', level: 80, partition: 37 },
  { slug: 'dsr', id: 1076, name: "Dragonsong's Reprise", level: 90, partition: 37 },
  { slug: 'top', id: 1077, name: 'The Omega Protocol', level: 90, partition: 37 },
];

const outDir = new URL('./fixtures/', import.meta.url);
mkdirSync(outDir, { recursive: true });

const ETA = process.env.PREVIEW_ETA ?? null; // e.g. "this evening (UTC)"

const pages = [
  ['sam', loadRows(1, 'Samurai')],
  ['blm', loadRows(2, 'BlackMage')],
];
for (const [slug, rows] of pages) {
  const page = aggregateCombo({
    rows, level: 70, sources: [encounters[0]], spec: slug === 'sam' ? 'Samurai' : 'BlackMage',
    runId: 99, isGcd, buildConsensus,
  });
  if (ETA) page.meta.preview = { eta: ETA };
  writeFileSync(new URL(`page-${slug}.json`, outDir), JSON.stringify(page, null, 2));
  console.log(`ucob/${slug}: sample ${page.meta.sampleSize}, opener slots ${page.opener.slots.length}, patterns ${page.patterns.length}`);
}

// Preview mode: only the two sample pages are clickable.
const counts = db
  .prepare("SELECT encounter_id, job, COUNT(*) n FROM extracts WHERE run_id = 2 GROUP BY job")
  .all()
  .map((r) => ({ ...r, encounter_id: 1073 }))
  .filter((r) => !ETA || r.job === 'Samurai' || r.job === 'BlackMage');
const index = buildIndex({ counts, encounters });
if (ETA) index.preview = { eta: ETA };
writeFileSync(new URL('index.json', outDir), JSON.stringify(index, null, 2));
console.log('index written' + (ETA ? ' (preview mode)' : ''));
