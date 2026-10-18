/**
 * Hive reads for the banner: follower count and the avatar URL.
 *
 * Same split as the checker's badges route (routes/badges.js), for the same
 * reasons:
 *   - `condenser_api.get_accounts` takes a whole chunk of names in ONE call and
 *     carries the raw profile JSON (so the avatar URL), but has no follow counts.
 *   - `bridge.get_profile` has the counts, one account per call, so those go
 *     in the same JSON-RPC batch.
 */
const HIVE_RPC_ENDPOINTS = (process.env.HIVE_RPC_ENDPOINTS || 'https://techcoderx.com,https://api.deathwing.me,https://api.hive.blog')
  .split(',').map((s) => s.trim()).filter(Boolean);

const BATCH = 20;            // accounts per JSON-RPC batch (1 + 20 calls)
const TIMEOUT_MS = 15000;

async function rpcBatch(batch) {
  let lastErr;
  for (const node of HIVE_RPC_ENDPOINTS) {
    try {
      const res = await fetch(node, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`${node} HTTP ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json)) throw new Error(`${node} answered a batch with a non-array`);
      return json;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('no Hive RPC endpoint configured');
}

/** The `profile` object out of an account's metadata. */
function parseProfileMeta(raw) {
  for (const field of ['posting_json_metadata', 'json_metadata']) {
    try {
      const parsed = JSON.parse(raw[field] || '{}');
      if (parsed && parsed.profile && Object.keys(parsed.profile).length) return parsed.profile;
    } catch {
      /* a hand-edited account can hold unparseable metadata; try the next */
    }
  }
  return {};
}

/**
 * account -> { followers, avatar, about, reputation, created } for every account Hive knows.
 * An account missing from the map was not answered (node trouble or the
 * account does not exist); callers keep its previous banner rather than
 * render a zero.
 */
async function getProfiles(accounts) {
  const out = new Map();
  for (let i = 0; i < accounts.length; i += BATCH) {
    const chunk = accounts.slice(i, i + BATCH);
    const batch = [
      { jsonrpc: '2.0', id: 'accounts', method: 'condenser_api.get_accounts', params: [chunk] },
      ...chunk.map((name, n) => ({ jsonrpc: '2.0', id: `p${n}`, method: 'bridge.get_profile', params: { account: name } })),
    ];
    const results = await rpcBatch(batch);

    const avatars = new Map();
    const abouts = new Map();
    const bridge = new Map();
    for (const r of results) {
      if (!r) continue;
      if (r.id === 'accounts' && Array.isArray(r.result)) {
        for (const raw of r.result) {
          const meta = parseProfileMeta(raw);
          const img = meta.profile_image;
          abouts.set(raw.name, typeof meta.about === 'string' ? meta.about : '');
          avatars.set(raw.name, typeof img === 'string' && /^https?:\/\//i.test(img.trim()) ? img.trim() : '');
        }
      } else if (r.result && r.result.name && r.result.stats) {
        bridge.set(r.result.name, r.result);
      }
    }
    for (const name of chunk) {
      const b = bridge.get(name);
      if (avatars.has(name) && b) {
        out.set(name, {
          followers: Number(b.stats.followers) || 0,
          avatar: avatars.get(name),
          // From the raw account, not bridge: hivemind truncates profile text.
          about: abouts.get(name) || '',
          // As Hive frontends show it: 73.79 -> 73.
          reputation: typeof b.reputation === 'number' ? Math.floor(b.reputation) : null,
          created: b.created || null,
        });
      }
    }
  }
  return out;
}

module.exports = { getProfiles };
