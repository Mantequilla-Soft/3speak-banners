/**
 * Upload counts + last upload date, read-only from the 3Speak Mongo.
 *
 * ⚠️ The $match clauses are COPIED from the checker's `/user/:username/counts`
 * and `/users/counts` (3speakchecks/routes/user.js), which in turn mirror the
 * profile tabs. A banner that disagrees with the profile it links to is worse
 * than no banner, so if those queries change, change these too.
 *  - videos = legacy `videos` + embed long-form
 *  - shorts = keyed on `embed_url` + `processed` (shorts carry NO hive_permlink)
 * The last upload date is the newest row among exactly those counted rows.
 */
const { MongoClient, ObjectId } = require('mongodb');

const BANNED_FILTER = { banned: { $ne: true } };
const OWNERS_PER_QUERY = 100;

let client;
let db;

async function connect() {
  if (db) return db;
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 4, readPreference: 'secondaryPreferred' });
  await client.connect();
  db = client.db(process.env.DATABASE_NAME || 'threespeak');
  return db;
}

async function close() {
  if (client) await client.close();
  client = null;
  db = null;
}

const longFormMatch = (owner) => ({
  owner, status: 'published', short: false, listed_on_3speak: true,
  hive_author: { $ne: null }, hive_permlink: { $ne: null }, ...BANNED_FILTER,
});
const shortsMatch = (owner) => ({
  owner, status: 'published', short: true, processed: true,
  embed_url: { $exists: true, $ne: null }, listed_on_3speak: { $ne: false },
});
const legacyMatch = (owner) => ({
  owner, status: 'published', publishFailed: { $ne: true }, ...BANNED_FILTER,
});

/** owner -> { videos, shorts, lastUpload: Date|null } */
async function getUploadStats(owners) {
  const d = await connect();
  const embed = d.collection('embed-video');
  const legacy = d.collection('videos');
  const out = new Map(owners.map((o) => [o, { videos: 0, shorts: 0, lastUpload: null }]));

  const tally = (col, match, dateField) => col.aggregate([
    { $match: match },
    { $group: { _id: '$owner', n: { $sum: 1 }, last: { $max: `$${dateField}` } } },
  ]).toArray();

  for (let i = 0; i < owners.length; i += OWNERS_PER_QUERY) {
    const inChunk = { $in: owners.slice(i, i + OWNERS_PER_QUERY) };
    const [ev, es, lv] = await Promise.all([
      tally(embed, longFormMatch(inChunk), 'createdAt'),
      tally(embed, shortsMatch(inChunk), 'createdAt'),
      tally(legacy, legacyMatch(inChunk), 'created'),
    ]);
    const bump = (rows, key) => {
      for (const r of rows) {
        const s = out.get(r._id);
        if (!s) continue;
        s[key] += r.n;
        const last = r.last instanceof Date ? r.last : (r.last ? new Date(r.last) : null);
        if (last && !Number.isNaN(last.getTime()) && (!s.lastUpload || last > s.lastUpload)) s.lastUpload = last;
      }
    };
    bump(ev, 'videos');
    bump(es, 'shorts');
    bump(lv, 'videos');
  }
  return out;
}

/**
 * Accounts with a published upload created at/after `since`.
 * Filters on `_id` (always indexed) rather than createdAt/created, which on
 * embed-video only sit behind compound indexes we could not use here.
 */
async function getUploadersSince(since) {
  const d = await connect();
  const idFloor = { _id: { $gte: ObjectId.createFromTime(Math.floor(since.getTime() / 1000)) } };
  const [embedOwners, legacyOwners] = await Promise.all([
    d.collection('embed-video').distinct('owner', { ...idFloor, status: 'published' }),
    d.collection('videos').distinct('owner', { ...idFloor, status: 'published' }),
  ]);
  return [...new Set([...embedOwners, ...legacyOwners])].filter((o) => typeof o === 'string');
}

/** Accounts flagged banned in contentcreators (same source as the checker's /check). */
async function getBanned(owners) {
  const d = await connect();
  const rows = await d.collection('contentcreators')
    .find({ username: { $in: owners }, banned: true }, { projection: { username: 1 } })
    .toArray();
  return new Set(rows.map((r) => r.username));
}

/** Does `owner` have any upload row (any status) created at/after `since`? Two indexed lookups. */
async function hasUploadSince(owner, since) {
  const d = await connect();
  const q = { owner, _id: { $gte: ObjectId.createFromTime(Math.floor(since.getTime() / 1000)) } };
  const opts = { projection: { _id: 1 } };
  const [a, b] = await Promise.all([
    d.collection('embed-video').findOne(q, opts),
    d.collection('videos').findOne(q, opts),
  ]);
  return Boolean(a || b);
}

module.exports = { connect, close, getUploadStats, getUploadersSince, getBanned, hasUploadSince };
