/**
 * Redraw one account's banner now, outside the 5-minute loop.
 *   node render-cli.js tibfox
 * Enrolls the account if it was not already.
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });

const { renderNow, HIVE_ACCOUNT_RE } = require('./lib/worker');
const { close } = require('./lib/stats');

(async () => {
  const account = String(process.argv[2] || '').replace(/^@/, '').toLowerCase();
  if (!HIVE_ACCOUNT_RE.test(account)) {
    console.error('usage: node render-cli.js <hive account>');
    process.exit(2);
  }
  const r = await renderNow(account);
  console.log(JSON.stringify({ account: r.account, followers: r.followers, videos: r.videos, shorts: r.shorts, lastUpload: r.lastUpload, avatar: r.avatar, avatarOk: r.entry.avatarOk, file: r.file }, null, 1));
  await close();
  // Keep-alive sockets from fetch() would hold a one-shot CLI open for minutes.
  process.exit(0);
})().catch(async (err) => {
  console.error(err.message);
  await close().catch(() => {});
  process.exit(1);
});
