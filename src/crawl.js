import { gql, checkBudget } from './fflogs.js';
import { JOBS, ENCOUNTERS } from './jobs.js';
import { buildConsensus } from './consensus.js';
import { aggregateCombo, buildIndex } from './aggregate.js';

// Workers Paid: 1000 subrequests/invocation, so throughput is points-budget
// bound, not subrequest bound. Tasks run in parallel chunks to keep wall time
// well under the minute between drain ticks.
const TASKS_PER_TICK = 30;
const TASK_CONCURRENCY = 6;
const RANKINGS_KEEP = 50; // consumables/stats sample per (encounter, job)
const PARSE_FLOOR = 70; // minimum parse percentile a log must have to be sampled
const OPENER_WINDOW_MS = 45000; // opener window: first ~45s of play
const MAX_ATTEMPTS = 3;

const now = () => new Date().toISOString();

/** Read a config value (JSON) from D1. */
export async function getConfig(env, key) {
  const row = await env.DB.prepare('SELECT value FROM config WHERE key = ?').bind(key).first();
  return row ? JSON.parse(row.value) : null;
}

export async function setConfig(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(key, JSON.stringify(value))
    .run();
}

/**
 * Discover current encounter IDs + partitions for the five legacy ultimates.
 * Legacy ultimates get a NEW encounter id each expansion re-release, so we pick
 * the instance living in the newest expansion's zone.
 */
export async function discover(env) {
  const data = await gql(
    env,
    `{ worldData { zones {
        id name
        expansion { id name }
        partitions { id name default }
        encounters { id name }
    } } }`
  );
  const zones = data.worldData.zones ?? [];
  // Enabled ultimates (data sources), grouped into level pages:
  // lv70 = UCoB + UWU, lv80 = TEA, lv90 = DSR + TOP.
  const enabled = ['ucob', 'uwu', 'tea', 'dsr', 'top'];
  const chosen = [];
  const candidates = [];
  for (const enc of ENCOUNTERS.filter((e) => enabled.includes(e.slug))) {
    let best = null;
    for (const zone of zones) {
      for (const e of zone.encounters ?? []) {
        if (!enc.match.test(e.name)) continue;
        // Partitions come in Standard/Non-Standard pairs per patch, with a
        // triple of pairs per patch (international / CN / KR mirrors); the
        // FIRST "Standard Comps (X.Y)" of each patch is the international
        // one. Crawl the current patch plus the two before it.
        const byPatch = new Map();
        for (const p of zone.partitions ?? []) {
          const m = /^Standard.*\(([\d.]+)\)/.exec(p.name ?? '');
          if (m && !byPatch.has(m[1])) byPatch.set(m[1], p.id);
        }
        const patches = [...byPatch.entries()]
          .sort((a, b) => parseFloat(b[0]) - parseFloat(a[0]))
          .slice(0, 3)
          .map(([patch, id], i) => ({ id, patch, current: i === 0 }));
        const cand = {
          slug: enc.slug,
          id: e.id,
          name: e.name,
          level: enc.level,
          zone: zone.name,
          expansionId: zone.expansion?.id ?? 0,
          partition: patches[0]?.id ?? (zone.partitions ?? []).find((p) => p.default)?.id ?? null,
          partitions: patches,
        };
        candidates.push(cand);
        if (!best || cand.expansionId > best.expansionId) best = cand;
      }
    }
    if (best) chosen.push(best);
  }
  await setConfig(env, 'encounters', chosen);
  return { chosen, candidates };
}

/** Weekly seed: create a new run with 105 rankings tasks. A healthy run in
 * progress (younger than 5 days) is left alone; only stale ones are failed. */
export async function seedRun(env) {
  const encounters = await getConfig(env, 'encounters');
  if (!encounters?.length) throw new Error('no encounters configured — run /admin/discover first');

  const active = await env.DB.prepare("SELECT id, started_at FROM runs WHERE status = 'running' ORDER BY id DESC LIMIT 1").first();
  if (active) {
    const ageMs = Date.now() - Date.parse(active.started_at);
    if (ageMs < 5 * 24 * 3600 * 1000) return { skipped: 'run in progress', runId: active.id };
    await env.DB.prepare("UPDATE runs SET status = 'failed', finished_at = ? WHERE status = 'running'")
      .bind(now())
      .run();
  }
  const run = await env.DB.prepare(
    "INSERT INTO runs (started_at, status, partition_note) VALUES (?, 'running', ?) RETURNING id"
  )
    .bind(now(), JSON.stringify(encounters.map((e) => ({ slug: e.slug, id: e.id, partition: e.partition }))))
    .first();

  const stmt = env.DB.prepare(
    "INSERT INTO tasks (run_id, kind, encounter_id, job, payload, status) VALUES (?, 'rankings', ?, ?, ?, 'pending')"
  );
  const inserts = [];
  for (const enc of encounters) {
    const partitions = enc.partitions?.length ? enc.partitions : [{ id: enc.partition, patch: null, current: true }];
    for (const job of JOBS) {
      for (const part of partitions) {
        inserts.push(stmt.bind(run.id, enc.id, job.spec, JSON.stringify(part)));
      }
    }
  }
  await env.DB.batch(inserts);
  return { runId: run.id, tasks: inserts.length };
}

/**
 * One drain tick: claim up to TASKS_PER_TICK pending tasks and process them.
 * Returns a small status object for logging / the admin route.
 */
export async function drainTick(env) {
  const run = await env.DB.prepare("SELECT * FROM runs WHERE status = 'running' ORDER BY id DESC LIMIT 1").first();
  if (!run) return { idle: true };

  // Atomic claim: concurrent invocations (cron + manual ticks) get disjoint
  // task sets. A 'claimed' task whose invocation died is reclaimable after 10m.
  const staleCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { results: tasks } = await env.DB.prepare(
    `UPDATE tasks SET status = 'claimed', updated_at = ?1 WHERE id IN (
       SELECT id FROM tasks
       WHERE run_id = ?2 AND (status = 'pending' OR (status = 'claimed' AND updated_at < ?3))
       ORDER BY CASE kind WHEN 'rankings' THEN 0 WHEN 'extract' THEN 1 WHEN 'opener' THEN 2
                          WHEN 'aggregate' THEN 3 ELSE 4 END, id
       LIMIT ?4)
     RETURNING *`
  )
    .bind(now(), run.id, staleCutoff, TASKS_PER_TICK)
    .all();

  if (!tasks.length) return await advancePhase(env, run);

  let done = 0;
  let errors = 0;
  try {
    // Only burn points-budget checks when this batch actually calls FFLogs.
    // A 429 here (request-rate cap, distinct from points) is a back-off, not
    // an error — the finally below releases the claimed batch either way.
    const needsApi = tasks.some((t) => t.kind === 'rankings' || t.kind === 'extract' || t.kind === 'opener');
    if (needsApi) {
      let budget;
      try {
        budget = await checkBudget(env);
      } catch (err) {
        if (err.status === 429) {
          console.log(JSON.stringify({ msg: 'request-rate limited, backing off' }));
          return { throttled: true, requestLimited: true };
        }
        throw err;
      }
      if (!budget.ok) {
        console.log(JSON.stringify({ msg: 'points budget exceeded, backing off', ...budget }));
        return { throttled: true, ...budget };
      }
    }

    let rateLimited = false;
    for (let i = 0; i < tasks.length && !rateLimited; i += TASK_CONCURRENCY) {
      const chunk = tasks.slice(i, i + TASK_CONCURRENCY);
      const outcomes = await Promise.all(
        chunk.map(async (task) => {
          try {
            await handleTask(env, run, task);
            await env.DB.prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ?")
              .bind(now(), task.id)
              .run();
            return 'done';
          } catch (err) {
            if (err.status === 429) return '429';
            const attempts = task.attempts + 1;
            const status = attempts >= MAX_ATTEMPTS ? 'error' : 'pending';
            await env.DB.prepare('UPDATE tasks SET attempts = ?, status = ?, last_error = ?, updated_at = ? WHERE id = ?')
              .bind(attempts, status, String(err.message).slice(0, 500), now(), task.id)
              .run();
            console.log(JSON.stringify({ msg: 'task failed', taskId: task.id, kind: task.kind, error: String(err.message).slice(0, 200) }));
            return 'error';
          }
        })
      );
      done += outcomes.filter((o) => o === 'done').length;
      errors += outcomes.filter((o) => o === 'error').length;
      if (outcomes.includes('429')) {
        rateLimited = true;
        console.log(JSON.stringify({ msg: 'HTTP 429, stopping tick' }));
      }
    }
  } finally {
    // Always release whatever this invocation claimed but did not finish
    // (throttle, request cap, thrown error) so the next tick picks it up.
    await env.DB.prepare("UPDATE tasks SET status = 'pending' WHERE run_id = ? AND status = 'claimed' AND updated_at = ?")
      .bind(run.id, tasks[0].updated_at)
      .run();
  }
  return { runId: run.id, processed: tasks.length, done, errors };
}

/** No pending tasks: either seed the aggregate phase or finish the run. */
async function advancePhase(env, run) {
  // Another invocation may still be working (claimed) or have released tasks
  // back (pending) — never advance, and especially never fail the run, while
  // any unfinished task exists.
  const inFlight = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM tasks WHERE run_id = ? AND status IN ('pending', 'claimed')"
  )
    .bind(run.id)
    .first();
  if (inFlight.n > 0) return { runId: run.id, waiting: inFlight.n };

  const agg = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM tasks WHERE run_id = ? AND kind IN ('aggregate', 'publish-index')"
  )
    .bind(run.id)
    .first();

  if (agg.n === 0) {
    // Pages are keyed (level, job): one aggregate task per level+job, fed by
    // every same-level encounter's extracts. The task's encounter_id column
    // carries the LEVEL (70/80/90) for aggregate tasks.
    const encounters = await getConfig(env, 'encounters');
    const levelOf = new Map(encounters.map((e) => [e.id, e.level]));
    const { results: combos } = await env.DB.prepare(
      'SELECT DISTINCT encounter_id, job FROM extracts WHERE run_id = ?'
    )
      .bind(run.id)
      .all();
    if (!combos.length) {
      await env.DB.prepare("UPDATE runs SET status = 'failed', finished_at = ? WHERE id = ?").bind(now(), run.id).run();
      return { runId: run.id, failed: 'no extracts produced' };
    }
    const levelCombos = new Set();
    for (const c of combos) {
      const level = levelOf.get(c.encounter_id);
      if (level) levelCombos.add(`${level}:${c.job}`);
    }
    const stmt = env.DB.prepare(
      "INSERT INTO tasks (run_id, kind, encounter_id, job, status) VALUES (?, 'aggregate', ?, ?, 'pending')"
    );
    const inserts = [...levelCombos].map((key) => {
      const [level, job] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      return stmt.bind(run.id, Number(level), job);
    });
    inserts.push(
      env.DB.prepare("INSERT INTO tasks (run_id, kind, status) VALUES (?, 'publish-index', 'pending')").bind(run.id)
    );
    await env.DB.batch(inserts);
    return { runId: run.id, seededAggregates: inserts.length - 1 };
  }

  await env.DB.prepare("UPDATE runs SET status = 'done', finished_at = ? WHERE id = ?").bind(now(), run.id).run();
  return { runId: run.id, finished: true };
}

async function handleTask(env, run, task) {
  switch (task.kind) {
    case 'rankings':
      return handleRankings(env, run, task);
    case 'extract':
      return handleExtract(env, run, task);
    case 'opener':
      return handleOpener(env, run, task);
    case 'aggregate':
      return handleAggregate(env, run, task);
    case 'publish-index':
      return handlePublishIndex(env, run);
    default:
      throw new Error(`unknown task kind ${task.kind}`);
  }
}

/** One rankings task = one (encounter, job, partition). Pages through the
 * whole ranked pool so each entry gets a real parse percentile, then keeps
 * only parses at or above PARSE_FLOOR (capped at RANKINGS_KEEP). */
async function handleRankings(env, run, task) {
  const part = task.payload ? JSON.parse(task.payload) : { id: null, patch: null, current: true };

  const all = [];
  for (let page = 1; page <= 8; page++) {
    const data = await gql(
      env,
      `query ($id: Int!, $spec: String!, $partition: Int, $page: Int!) {
        worldData { encounter(id: $id) {
          characterRankings(specName: $spec, metric: rdps, partition: $partition, page: $page)
        } }
      }`,
      { id: task.encounter_id, spec: task.job, partition: part.id, page }
    );
    const cr = data.worldData?.encounter?.characterRankings;
    all.push(...(cr?.rankings ?? []));
    if (!cr?.hasMorePages) break;
  }
  const pool = all.length;
  const entries = all
    .map((r, i) => ({ ...r, rank: i + 1, percentile: Math.round((100 * (1 - (i + 1) / pool)) * 10) / 10 }))
    .filter((r) => r.percentile >= PARSE_FLOOR)
    .slice(0, RANKINGS_KEEP);

  const rowStmt = env.DB.prepare(
    `INSERT OR REPLACE INTO extracts
     (run_id, encounter_id, job, report_code, fight_id, player_name, player_server, rank, percentile, part_id, patch, rdps, duration_ms, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const taskStmt = env.DB.prepare(
    "INSERT INTO tasks (run_id, kind, encounter_id, job, payload, status) VALUES (?, 'extract', ?, ?, ?, 'pending')"
  );
  const batch = [];
  for (const r of entries) {
    const code = r.report?.code;
    const fightID = r.report?.fightID;
    if (!code || fightID == null) continue;
    // Anonymized logs randomize actor names, so the player can't be resolved.
    if (r.name === 'Anonymous' || code.startsWith('a:')) continue;
    batch.push(
      rowStmt.bind(
        run.id, task.encounter_id, task.job,
        code, fightID, r.name ?? '?', r.server?.name ?? null,
        r.rank, r.percentile, part.id, part.patch, r.amount ?? null, r.duration ?? null, now()
      )
    );
    batch.push(
      taskStmt.bind(
        run.id, task.encounter_id, task.job,
        JSON.stringify({ reportCode: code, fightID, playerName: r.name ?? '?', needsOpener: true })
      )
    );
  }
  if (batch.length) await env.DB.batch(batch);
  console.log(JSON.stringify({ msg: 'rankings', enc: task.encounter_id, job: task.job, patch: part.patch, pool, kept: entries.length }));
}

/** Resolve the fight (timing + actors), then fetch per-player cast/buff tables. */
async function handleExtract(env, run, task) {
  const p = JSON.parse(task.payload);

  let cached = await env.DB.prepare('SELECT * FROM reports_cache WHERE report_code = ? AND fight_id = ?')
    .bind(p.reportCode, p.fightID)
    .first();
  if (!cached) {
    const data = await gql(
      env,
      `query ($code: String!, $fight: Int!) {
        reportData { report(code: $code) {
          fights(fightIDs: [$fight]) { id startTime endTime }
          masterData { actors(type: "Player") { id name server } }
        } }
      }`,
      { code: p.reportCode, fight: p.fightID }
    );
    const report = data.reportData?.report;
    const fight = report?.fights?.[0];
    if (!fight) throw new Error(`fight ${p.fightID} not found in report ${p.reportCode}`);
    cached = {
      report_code: p.reportCode,
      fight_id: p.fightID,
      start_time: fight.startTime,
      end_time: fight.endTime,
      actors_json: JSON.stringify(report.masterData?.actors ?? []),
    };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO reports_cache (report_code, fight_id, start_time, end_time, actors_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(cached.report_code, cached.fight_id, cached.start_time, cached.end_time, cached.actors_json, now())
      .run();
  }

  const actors = JSON.parse(cached.actors_json);
  const actor = actors.find((a) => a.name === p.playerName);
  if (!actor) throw new Error(`actor "${p.playerName}" not found in ${p.reportCode}`);

  const data = await gql(
    env,
    `query ($code: String!, $fight: Int!, $source: Int!) {
      reportData { report(code: $code) {
        casts: table(dataType: Casts, fightIDs: [$fight], sourceID: $source)
        buffs: table(dataType: Buffs, fightIDs: [$fight], sourceID: $source)
        damage: table(dataType: DamageDone, fightIDs: [$fight], sourceID: $source)
      } }
    }`,
    { code: p.reportCode, fight: p.fightID, source: actor.id }
  );
  const report = data.reportData?.report;
  const castEntries = report?.casts?.data?.entries ?? [];
  const buffEntries = report?.buffs?.data?.auras ?? [];
  const damage = slimDamage(report?.damage?.data?.entries);

  const casts = castEntries.map((e) => ({
    id: e.guid,
    name: e.name,
    icon: e.abilityIcon ?? null,
    total: e.total,
  }));
  const durationMs = cached.end_time - cached.start_time;
  const wellFed = buffEntries.find((b) => /well fed/i.test(b.name ?? ''));
  const medicated = buffEntries.find((b) => /medicated/i.test(b.name ?? ''));
  const potionCast = castEntries.find((e) =>
    /tincture|gemdraught|grade .* of (strength|dexterity|intelligence|mind|vitality)/i.test(e.name ?? '')
  );
  const consumables = {
    wellFed: wellFed ? { uptimePct: Math.round(((wellFed.totalUptime ?? 0) / durationMs) * 100) } : null,
    medicated: medicated ? { uses: medicated.totalUses ?? null } : null,
    potion: potionCast ? { id: potionCast.guid, name: potionCast.name, uses: potionCast.total } : null,
  };

  const writes = [
    env.DB.prepare(
      `UPDATE extracts SET source_id = ?, casts_json = ?, consumables_json = ?, damage_json = ?, duration_ms = ?, fetched_at = ?
       WHERE run_id = ? AND encounter_id = ? AND job = ? AND report_code = ? AND fight_id = ? AND player_name = ?`
    ).bind(
      actor.id, JSON.stringify(casts), JSON.stringify(consumables), JSON.stringify(damage), durationMs, now(),
      run.id, task.encounter_id, task.job, p.reportCode, p.fightID, p.playerName
    ),
  ];
  if (p.needsOpener) {
    // WHERE NOT EXISTS guards against duplicate opener tasks if this extract
    // somehow runs twice (e.g. a stale-claim retry after a slow invocation).
    writes.push(
      env.DB.prepare(
        `INSERT INTO tasks (run_id, kind, encounter_id, job, payload, status)
         SELECT ?1, 'opener', ?2, ?3, ?4, 'pending'
         WHERE NOT EXISTS (
           SELECT 1 FROM tasks WHERE run_id = ?1 AND kind = 'opener' AND encounter_id = ?2 AND job = ?3 AND payload = ?4
         )`
      ).bind(
        run.id, task.encounter_id, task.job,
        JSON.stringify({
          reportCode: p.reportCode,
          fightID: p.fightID,
          playerName: p.playerName,
          sourceID: actor.id,
          fightStart: cached.start_time,
          fightEnd: cached.end_time,
        })
      )
    );
  }
  await env.DB.batch(writes);
}

/** Fetch the full-fight cast timeline, an opener-window damage table, and the
 * buff events on this player (for party-buff brackets and burst windows). */
async function handleOpener(env, run, task) {
  const p = JSON.parse(task.payload);
  const fightEnd = p.fightEnd ?? p.fightStart + 1200000;
  const data = await gql(
    env,
    `query ($code: String!, $fight: Int!, $source: Int!, $start: Float!, $end: Float!, $openerEnd: Float!) {
      reportData { report(code: $code) {
        events(dataType: Casts, fightIDs: [$fight], sourceID: $source,
               startTime: $start, endTime: $end, limit: 10000, useAbilityIDs: true) { data }
        buffs: events(dataType: Buffs, fightIDs: [$fight],
                      startTime: $start, endTime: $end, limit: 10000, useAbilityIDs: true) { data }
        openerDamage: table(dataType: DamageDone, fightIDs: [$fight], sourceID: $source,
                            startTime: $start, endTime: $openerEnd)
      } }
    }`,
    {
      code: p.reportCode,
      fight: p.fightID,
      source: p.sourceID,
      start: p.fightStart,
      end: fightEnd,
      openerEnd: p.fightStart + OPENER_WINDOW_MS,
    }
  );
  const report = data.reportData?.report;
  const events = report?.events?.data ?? [];
  // type "cast" = completed casts; drop auto-attacks (7 = attack, 8 = shot).
  const rotation = events
    .filter((e) => e.type === 'cast' && e.abilityGameID !== 7 && e.abilityGameID !== 8)
    .map((e) => ({ a: e.abilityGameID, t: Math.round(e.timestamp - p.fightStart) }));
  const openerDamage = slimDamage(report?.openerDamage?.data?.entries);

  // Party-buff windows: buffs applied to this player by OTHER players.
  // NOTE: FFLogs' targetID/filterExpression filters do not work as expected on
  // the Buffs event stream (they match the source axis), so we fetch the whole
  // stream and filter here. The actor list keeps NPC/boss auras out.
  const cached = await env.DB.prepare('SELECT actors_json FROM reports_cache WHERE report_code = ? AND fight_id = ?')
    .bind(p.reportCode, p.fightID)
    .first();
  const playerIds = new Set((cached ? JSON.parse(cached.actors_json) : []).map((a) => a.id));
  const buffEvents = report?.buffs?.data ?? [];
  if (buffEvents.length === 10000) {
    console.log(JSON.stringify({ msg: 'buff events truncated at limit', report: p.reportCode, fight: p.fightID }));
  }
  const open = new Map(); // abilityGameID -> window start
  const windows = [];
  for (const e of buffEvents) {
    if (e.targetID !== p.sourceID || e.sourceID === p.sourceID || !playerIds.has(e.sourceID)) continue;
    const t = Math.round(e.timestamp - p.fightStart);
    if (e.type === 'applybuff' && !open.has(e.abilityGameID)) open.set(e.abilityGameID, t);
    else if (e.type === 'removebuff' && open.has(e.abilityGameID)) {
      windows.push({ a: e.abilityGameID, from: open.get(e.abilityGameID), to: t });
      open.delete(e.abilityGameID);
    }
  }
  for (const [a, from] of open) windows.push({ a, from, to: Math.round(fightEnd - p.fightStart) });

  await env.DB.prepare(
    `UPDATE extracts SET rotation_json = ?, opener_damage_json = ?, buff_windows_json = ?
     WHERE run_id = ? AND encounter_id = ? AND job = ? AND report_code = ? AND fight_id = ? AND player_name = ?`
  )
    .bind(
      JSON.stringify(rotation), JSON.stringify(openerDamage), JSON.stringify(windows),
      run.id, task.encounter_id, task.job, p.reportCode, p.fightID, p.playerName
    )
    .run();
}

/** Slim a DamageDone table entry list down to what aggregation needs.
 * h/c/m combine direct hits and DoT ticks (both roll crit/DH in FF). */
function slimDamage(entries) {
  return (entries ?? []).map((e) => ({
    id: e.guid,
    name: e.name,
    icon: e.abilityIcon ?? null,
    total: e.total,
    h: (e.hitCount ?? 0) + (e.tickCount ?? 0),
    c: (e.critHitCount ?? 0) + (e.critTickCount ?? 0),
    m: (e.multistrikeHitCount ?? 0) + (e.multistrikeTickCount ?? 0),
  }));
}

/** Aggregate one (level, job) page — task.encounter_id carries the LEVEL for
 * aggregate tasks, and every same-level encounter's extracts feed the page. */
async function handleAggregate(env, run, task) {
  const level = task.encounter_id;
  const encounters = await getConfig(env, 'encounters');
  const levelEncs = encounters.filter((e) => e.level === level);
  if (!levelEncs.length) return;

  const placeholders = levelEncs.map(() => '?').join(',');
  const { results: rows } = await env.DB.prepare(
    `SELECT * FROM extracts WHERE run_id = ? AND job = ? AND encounter_id IN (${placeholders})`
  )
    .bind(run.id, task.job, ...levelEncs.map((e) => e.id))
    .all();
  if (!rows.length) return;

  const rotationIds = new Set();
  for (const r of rows) {
    if (!r.rotation_json) continue;
    for (const c of JSON.parse(r.rotation_json)) rotationIds.add(c.a);
  }
  const { isGcd, descriptions, categories } = await classifyAbilities(env, [...rotationIds]);

  // Publish two scopes: all recent patches merged (default, shown with a
  // warning) and the current patch only (the "?scope=current" toggle).
  const currentParts = new Set(
    levelEncs.flatMap((e) => (e.partitions ?? []).filter((p) => p.current).map((p) => p.id))
  );
  const scopes = [
    ['all', rows, ''],
    ['current', rows.filter((r) => r.part_id == null || currentParts.has(r.part_id)), ':cur'],
  ];
  for (const [scope, scopeRows, suffix] of scopes) {
    const presentIds = new Set(scopeRows.map((r) => r.encounter_id));
    const page = aggregateCombo({
      rows: scopeRows, level, sources: levelEncs.filter((e) => presentIds.has(e.id)),
      spec: task.job, runId: run.id, isGcd, descriptions, categories, buildConsensus, scope,
    });
    if (!page) continue;
    await env.PUB.put(`pub:${page.level.slug}:${page.job.slug}${suffix}`, JSON.stringify(page));
  }
}

/**
 * abilityId -> GCD/oGCD classification plus tooltip descriptions, from XIVAPI
 * ActionCategory/Description, cached in D1. Item ids (potions, > 1e6) and ids
 * XIVAPI doesn't know stay unmapped — consensus falls back to timing.
 */
async function classifyAbilities(env, ids) {
  const isGcd = new Map();
  const descriptions = new Map();
  const categories = new Map();
  const actionIds = ids.filter((id) => id > 0 && id < 1000000);
  if (!actionIds.length) return { isGcd, descriptions, categories };

  const placeholders = actionIds.map(() => '?').join(',');
  const { results: known } = await env.DB.prepare(
    `SELECT id, category, description FROM ability_meta WHERE id IN (${placeholders})`
  )
    .bind(...actionIds)
    .all();
  for (const row of known) {
    if (row.description == null) continue; // refetch to pick up the description
    isGcd.set(row.id, row.category !== 'Ability');
    descriptions.set(row.id, row.description);
    categories.set(row.id, row.category);
  }

  const missing = actionIds.filter((id) => !isGcd.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const res = await fetch(
      `https://xivapi.com/Action?ids=${chunk.join(',')}&columns=ID,Name,ActionCategory.Name,Description`
    );
    if (!res.ok) {
      console.log(JSON.stringify({ msg: 'xivapi lookup failed', status: res.status }));
      break; // timing fallback covers the rest
    }
    const data = await res.json();
    const inserts = [];
    for (const a of data.Results ?? []) {
      const category = a.ActionCategory?.Name ?? null;
      if (!category) continue;
      const desc = (a.Description ?? '').replace(/<[^>]+>/g, '').replace(/\n{2,}/g, '\n').trim();
      isGcd.set(a.ID, category !== 'Ability');
      descriptions.set(a.ID, desc);
      categories.set(a.ID, category);
      inserts.push(
        env.DB.prepare('INSERT OR REPLACE INTO ability_meta (id, name, category, description) VALUES (?, ?, ?, ?)').bind(
          a.ID, a.Name ?? null, category, desc
        )
      );
    }
    if (inserts.length) await env.DB.batch(inserts);
  }
  return { isGcd, descriptions, categories };
}

async function handlePublishIndex(env, run) {
  const { results: counts } = await env.DB.prepare(
    `SELECT encounter_id, job, COUNT(*) AS n
     FROM extracts WHERE run_id = ? GROUP BY encounter_id, job`
  )
    .bind(run.id)
    .all();
  const encounters = await getConfig(env, 'encounters');
  const index = buildIndex({ counts, encounters });
  await env.PUB.put('pub:index', JSON.stringify(index));
}

/** Re-queue aggregate + index tasks for the most recent completed run. */
export async function reaggregate(env) {
  const run = await env.DB.prepare(
    "SELECT * FROM runs WHERE status IN ('done', 'running') ORDER BY id DESC LIMIT 1"
  ).first();
  if (!run) throw new Error('no run to re-aggregate');
  await env.DB.prepare(
    "DELETE FROM tasks WHERE run_id = ? AND kind IN ('aggregate', 'publish-index')"
  )
    .bind(run.id)
    .run();
  await env.DB.prepare("UPDATE runs SET status = 'running', finished_at = NULL WHERE id = ?").bind(run.id).run();
  return { runId: run.id, note: 'aggregate tasks will reseed on next tick' };
}
