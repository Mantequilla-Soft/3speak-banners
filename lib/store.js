/**
 * Persistent state on disk: one PNG per account + state.json.
 *
 * state.json = { users: { [account]: { enrolledAt, sig, renderedAt, avatarOk } }, lastEnrollAt }
 * Every write is tmp + rename, so a crash mid-write leaves the previous file,
 * never a half-written PNG served to a forum.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.BANNER_DATA_DIR || path.join(__dirname, '..', 'data');
const PNG_DIR = path.join(DATA_DIR, 'banners');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

fs.mkdirSync(PNG_DIR, { recursive: true });

function writeAtomic(file, buf) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { users: s.users || {}, lastEnrollAt: s.lastEnrollAt || null };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[store] state.json unreadable, starting empty:', err.message);
    return { users: {}, lastEnrollAt: null };
  }
}

function saveState(state) {
  writeAtomic(STATE_FILE, JSON.stringify(state, null, 1));
}

const pngPath = (account) => path.join(PNG_DIR, `${account}.png`);

function savePng(account, buf) {
  writeAtomic(pngPath(account), buf);
}

function removePng(account) {
  fs.rmSync(pngPath(account), { force: true });
}

module.exports = { DATA_DIR, PNG_DIR, loadState, saveState, pngPath, savePng, removePng };
