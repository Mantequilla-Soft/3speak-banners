/**
 * The refresh loop.
 *
 * 1. Enroll: every account with a published upload since BANNER_ENROLL_SINCE
 *    (default 2026-10-18, the day banners launched) gets a banner, plus
 *    BANNER_EXTRA_USERS. Enrolment is permanent: a creator who stops uploading
 *    keeps a banner that still tracks their followers and avatar.
 * 2. For every enrolled account, build a signature of what the banner shows
 *    (followers, videos, shorts, last upload day, avatar URL, bio, reputation). Re-render only
 *    when it changed, so a PNG's mtime/ETag moves exactly when its content does.
 *
 * Only the enrolment query looks back a bounded window (see ENROLL_LOOKBACK_MS),
 * so a cycle costs the same on day 300 as on day 1, apart from the per-account
 * stats, which are batched (100 owners per aggregation, 20 per Hive batch).
 */
const { getProfiles } = require('./hive');
const { getUploadStats, getUploadersSince, getBanned, hasUploadSince } = require('./stats');
const { renderPng, fetchAvatar, DESIGN_VERSION } = require('./render');
const store = require('./store');

const HIVE_ACCOUNT_RE = /^[a-z][a-z0-9.-]{2,15}$/;
const ENROLL_SINCE = new Date(process.env.BANNER_ENROLL_SINCE || process.env.ENROLL_SINCE || '2026-10-18T00:00:00Z');
const EXTRA_USERS = (process.env.BANNER_EXTRA_USERS || process.env.EXTRA_USERS || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter((s) => HIVE_ACCOUNT_RE.test(s));
// An upload is created, then published minutes (or for scheduled posts, days)
// later. Look back far enough that a row created before the last cycle but
// published since is still caught.
const ENROLL_LOOKBACK_MS = 14 * 24 * 3600 * 1000;

const signatureOf = (s) => JSON.stringify([DESIGN_VERSION, s.followers, s.videos, s.shorts, s.lastUpload ? s.lastUpload.toISOString().slice(0, 10) : null, s.avatar, s.about, s.reputation, s.created]);

let running = false;

// ONE state object per process, shared by the cycle and on-demand renders, so
// neither can save a stale copy over the other's enrolments.
let sharedState = null;
const getState = () => {
  if (!sharedState) sharedState = store.loadState();
  return sharedState;
};

async function enroll(state) {
  const now = Date.now();
  const floor = new Date(Math.max(ENROLL_SINCE.getTime(), (state.lastEnrollAt ? Date.parse(state.lastEnrollAt) : 0) - ENROLL_LOOKBACK_MS));
  const owners = await getUploadersSince(floor);
  let added = 0;
  for (const o of [...owners, ...EXTRA_USERS]) {
    if (!HIVE_ACCOUNT_RE.test(o) || state.users[o]) continue;
    state.users[o] = { enrolledAt: new Date(now).toISOString(), sig: null, renderedAt: null, avatarOk: false };
    added += 1;
  }
  state.lastEnrollAt = new Date(now).toISOString();
  return added;
}

/** Render one account from fresh inputs. Returns true if a new PNG was written. */
async function renderOne(state, account, inputs, { force = false } = {}) {
  const entry = state.users[account];
  const sig = signatureOf(inputs);
  // A banner drawn with the placeholder avatar (proxy hiccup) is retried every
  // cycle until the real avatar makes it in.
  if (!force && entry.sig === sig && entry.avatarOk) return false;

  let avatarPng = null;
  try {
    avatarPng = await fetchAvatar(account, inputs.avatar);
  } catch (err) {
    console.warn(`[worker] @${account} avatar failed (${err.message}); drawing the initial`);
  }
  // Never replace a banner that has a real avatar with a placeholder one.
  if (!avatarPng && entry.avatarOk && !force) return false;

  store.savePng(account, renderPng({ username: account, ...inputs, avatarPng }));
  entry.sig = sig;
  entry.avatarOk = Boolean(avatarPng);
  entry.renderedAt = new Date().toISOString();
  return true;
}

/**
 * Gather inputs for `accounts`. Accounts Hive did not answer are left out (their
 * old banner stays); banned accounts come back with `banned: true`.
 */
async function gather(accounts) {
  const [uploads, profiles, banned] = await Promise.all([getUploadStats(accounts), getProfiles(accounts), getBanned(accounts)]);
  const out = new Map();
  for (const a of accounts) {
    if (banned.has(a)) { out.set(a, { banned: true }); continue; }
    const p = profiles.get(a);
    const u = uploads.get(a);
    if (p && u) out.set(a, { ...u, ...p });
  }
  return out;
}

async function runCycle() {
  if (running) return { skipped: true };
  running = true;
  const t0 = Date.now();
  try {
    const state = getState();
    const added = await enroll(state);
    const accounts = Object.keys(state.users);
    const inputs = await gather(accounts);
    let rendered = 0;
    for (const [account, inp] of inputs) {
      if (inp.banned) {
        // Banned creators get no banner; one drawn before the ban is taken down.
        if (state.users[account].renderedAt) store.removePng(account);
        Object.assign(state.users[account], { sig: null, renderedAt: null, avatarOk: false, banned: true });
        continue;
      }
      delete state.users[account].banned;
      try {
        if (await renderOne(state, account, inp)) rendered += 1;
      } catch (err) {
        console.error(`[worker] @${account} render failed:`, err.message);
      }
    }
    store.saveState(state);
    const summary = { enrolled: accounts.length, added, answered: inputs.size, rendered, ms: Date.now() - t0 };
    console.log('[worker] cycle', JSON.stringify(summary));
    return summary;
  } finally {
    running = false;
  }
}

/** Enroll (if needed) and redraw one account right now. CLI + on-demand. */
async function renderNow(account, { force = true } = {}) {
  const state = getState();
  if (!state.users[account]) state.users[account] = { enrolledAt: new Date().toISOString(), sig: null, renderedAt: null, avatarOk: false };
  const inputs = (await gather([account])).get(account);
  if (!inputs) throw new Error(`no data for @${account} (Hive did not answer, or no such account)`);
  if (inputs.banned) throw new Error(`@${account} is banned; no banner`);
  await renderOne(state, account, inputs, { force });
  store.saveState(state);
  return { account, ...inputs, file: store.pngPath(account), entry: state.users[account] };
}

/*
 * On-demand: a request for a banner that does not exist yet. A video post
 * embeds /banners/<owner>.png the moment it is published, while enrolment only
 * runs every 5 minutes; Hive's image proxies fetch the image on first view and
 * would cache our 404. So a creator with an upload since ENROLL_SINCE is drawn
 * right there in the request (~1-2 s). Anyone else stays a 404, remembered for
 * a while so a stream of junk names costs one Mongo lookup each, not one each
 * time.
 */
const ON_DEMAND_MAX = 2;               // renders at once; the rest wait their turn
const NO_BANNER_TTL_MS = 10 * 60 * 1000;
const ERROR_TTL_MS = 60 * 1000;
const noBanner = new Map();            // account -> retry-after timestamp
const inflight = new Map();            // account -> Promise<boolean>
let active = 0;
const waiting = [];

async function withSlot(fn) {
  while (active >= ON_DEMAND_MAX) await new Promise((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}

function remember(account, ttl) {
  if (noBanner.size > 10000) noBanner.clear();
  noBanner.set(account, Date.now() + ttl);
}

/** Resolves true once a PNG for `account` exists on disk. Never throws. */
function renderOnDemand(account) {
  const until = noBanner.get(account);
  if (until && until > Date.now()) return Promise.resolve(false);
  if (inflight.has(account)) return inflight.get(account);
  const job = withSlot(async () => {
    if (!(await hasUploadSince(account, ENROLL_SINCE))) {
      remember(account, NO_BANNER_TTL_MS);
      return false;
    }
    await renderNow(account, { force: true });
    console.log(`[worker] @${account} drawn on demand`);
    return true;
  }).catch((err) => {
    // Banned, unknown to Hive, or a node hiccup: try again later, not now.
    remember(account, /banned/.test(err.message) ? NO_BANNER_TTL_MS : ERROR_TTL_MS);
    console.warn(`[worker] @${account} on-demand render skipped: ${err.message}`);
    return false;
  }).finally(() => inflight.delete(account));
  inflight.set(account, job);
  return job;
}

module.exports = { runCycle, renderNow, renderOnDemand, HIVE_ACCOUNT_RE };
