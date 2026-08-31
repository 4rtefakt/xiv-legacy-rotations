const TOKEN_URL = 'https://www.fflogs.com/oauth/token';
const API_URL = 'https://www.fflogs.com/api/v2/client';
const TOKEN_KEY = 'fflogs:token';

/**
 * Get a client-credentials access token, cached in KV.
 * @param {Env} env
 * @returns {Promise<string>}
 */
export async function getToken(env) {
  const cached = await env.PUB.get(TOKEN_KEY);
  if (cached) return cached;

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: env.FFLOGS_CLIENT_ID.trim(),
    client_secret: env.FFLOGS_CLIENT_SECRET.trim(),
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', body });
  if (!res.ok) {
    throw new Error(`fflogs token request failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  // Refresh well before expiry; tokens usually last much longer than an hour.
  const ttl = Math.max(3600, (data.expires_in ?? 86400) - 3600);
  await env.PUB.put(TOKEN_KEY, data.access_token, { expirationTtl: ttl });
  return data.access_token;
}

/**
 * Run a GraphQL query against the FFLogs client API.
 * Throws on HTTP or GraphQL errors. A thrown error with .status === 429
 * signals the caller to stop for this invocation.
 * @param {Env} env
 * @param {string} query
 * @param {Record<string, unknown>} [variables]
 */
export async function gql(env, query, variables = {}) {
  const token = await getToken(env);
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 401) {
    // Token revoked/expired early: drop cache so the next invocation re-auths.
    await env.PUB.delete(TOKEN_KEY);
  }
  if (!res.ok) {
    const err = new Error(`fflogs API ${res.status}: ${(await res.text()).slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  const body = await res.json();
  if (body.errors?.length) {
    throw new Error(`fflogs GraphQL error: ${JSON.stringify(body.errors).slice(0, 500)}`);
  }
  return body.data;
}

/**
 * Check points spent this hour. Returns true if it is safe to keep querying.
 * @param {Env} env
 */
export async function checkBudget(env) {
  const data = await gql(env, `{ rateLimitData { limitPerHour pointsSpentThisHour } }`);
  const { limitPerHour, pointsSpentThisHour } = data.rateLimitData;
  return {
    ok: pointsSpentThisHour < 0.8 * limitPerHour,
    limitPerHour,
    pointsSpentThisHour,
  };
}
