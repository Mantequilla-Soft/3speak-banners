/**
 * The banner itself: an SVG pill rendered to a transparent PNG with resvg.
 *
 * Layout (viewBox units, rendered at SCALE):
 *   [ avatar ]  @username        FOLLOWERS | VIDEOS | SHORTS  |  3SPEAK logo
 *               Last upload · date
 *
 * Text is always the account name, never the profile display name: display
 * names carry emoji and scripts Roboto has no glyphs for, and a tofu box on
 * someone's banner is worse than their plain @handle.
 */
const path = require('path');
const { spawn } = require('child_process');
const { Resvg } = require('@resvg/resvg-js');

const FONT_DIR = path.join(__dirname, '..', 'fonts');
const FONT_OPTS = {
  fontFiles: ['Regular', 'Medium', 'Bold', 'Black'].map((w) => path.join(FONT_DIR, `Roboto-${w}.ttf`)),
  loadSystemFonts: false,
  defaultFontFamily: 'Roboto',
};

const W = 1320;              // whole canvas, incl. room for the drop shadow
const H = 240;
const PILL = { x: 10, y: 10, w: 1300, h: 220 };
const CY = PILL.y + PILL.h / 2;
const SCALE = Number(process.env.BANNER_SCALE) || 1.5;  // 1980 x 360 PNG: sharp at signature sizes, ~2/3 the bytes of 2x

const RED = '#E32933';
const CYAN = '#6DC5D7';
const NAVY = '#313886';

// The 3S mark from 3S_logo.svg (preview-3speak/src/assets/image); it occupies
// x 3.7-160, y 7.5-123.7 of that file's 509x130 viewBox. The spaced wordmark
// is left out: the banner sets "3speak.tv" under the mark instead.
const LOGO_MARK = `
<path fill="${RED}" d="M80.4,65.3c-5.3-5.4-12.8-8.7-22.4-9.9L83.4,30V7.5H7.2v24.7h43.3L27.6,55.4v17.5h9c1.3,0,2.6,0,3.8,0.1c6.5,0.3,11.3,1.3,14.4,3.1c3.7,2.1,5.6,5.4,5.6,9.8c0,4-1.4,7.2-4.4,9.5s-7.3,3.5-13.1,3.5c-7.4,0-14.6-2.3-21.6-6.8L3.7,109.7c10.9,9.4,24.4,14,40.5,14c13.8,0,24.7-3.3,32.5-9.9S88.4,98.2,88.4,87C88.4,78,85.8,70.7,80.4,65.3z"/>
<path fill="${CYAN}" d="M70.5,118.1c-8.8-3.8-15.7-8.9-20.8-15.4L64,86.1c4.3,4.8,9.7,8.5,16,11.1s13.1,4,20.1,4c6.2,0,11-1,14.4-3.1c3.4-2.1,5.1-4.9,5.1-8.5c0-2.9-1.2-5.3-3.6-7.2c-2.4-2-6.3-3.6-11.8-4.9l-17.9-4.1C75,70.7,66.8,66.8,61.5,61.6c-5.3-5.2-7.9-11.7-7.9-19.5c0-10.4,4.1-18.7,12.2-25.1C74,10.7,85.1,7.5,99,7.5c9.7,0,18.4,1.5,26.3,4.6s14.2,7.4,18.9,12.9l-14.1,17.1c-9.4-8.1-20-12.1-31.8-12.1c-6.1,0-10.6,1-13.7,3c-3.1,2-4.7,4.8-4.7,8.2c0,2.7,1.2,4.9,3.5,6.6c2.3,1.7,6.3,3.1,11.9,4.4l19,4.5c11.3,2.5,19.3,6.2,24.2,11.4s7.4,11.6,7.4,19.6c0,11.1-4.1,19.9-12.2,26.3c-8.1,6.4-19.4,9.6-33.9,9.6C89.1,123.7,79.3,121.8,70.5,118.1z"/>
<path fill="${NAVY}" d="M80,97.2c-6.3-2.7-11.7-6.4-16-11.1l-5.4,6.3c-0.6,1-1.3,1.8-2.2,2.6l-6.6,7.8c5,6.5,11.9,11.6,20.7,15.3c2.3-1.2,4.4-2.6,6.3-4.3c4.7-4,7.9-8.8,9.8-14.4C84.3,98.8,82.1,98.1,80,97.2z"/>
<path fill="${NAVY}" d="M53.6,42.1c0,7.8,2.6,14.3,7.9,19.5c5.2,5.1,13.3,8.9,24.2,11.5c-1.3-2.9-3-5.5-5.3-7.8c-5.3-5.4-12.8-8.7-22.4-9.9L83.4,30V9.2c-6.9,1.5-12.7,4.1-17.5,7.9C57.7,23.4,53.6,31.8,53.6,42.1z"/>`;

// Bump whenever the drawing changes: it is part of every banner's signature,
// so the next cycle redraws all of them instead of only the ones whose numbers moved.
const DESIGN_VERSION = 5;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** 987 -> "987", 12345 -> "12.3K", 1234567 -> "1.23M". */
function compact(n) {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (v < 10000) return v.toLocaleString('en-US');
  if (v < 1e6) return `${(v / 1e3).toFixed(v < 1e5 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(v / 1e6).toFixed(v < 1e7 ? 2 : 1).replace(/\.?0+$/, '')}M`;
}

/** Absolute date: the PNG is only redrawn on change, so "2 days ago" would go stale. */
function formatDate(d) {
  if (!d) return null;
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Rendered width of one line of text, measured by resvg itself. */
function textWidth(text, size, weight) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="200"><text x="0" y="150" font-family="Roboto" font-weight="${weight}" font-size="${size}">${esc(text)}</text></svg>`;
  const bbox = new Resvg(svg, { font: FONT_OPTS }).getBBox();
  return bbox ? bbox.width : text.length * size * 0.6;
}

/** Largest font size <= max at which `text` fits in `width`. */
function fitSize(text, max, min, width, weight) {
  const w = textWidth(text, max, weight);
  if (w <= width) return max;
  return Math.max(min, Math.floor((max * width) / w));
}

/**
 * Any image the proxy hands back (jpeg/png/webp/gif, any aspect) -> a 256px
 * square PNG, centre-cropped. ffmpeg rather than a native image lib: it is
 * already on the box and decodes everything Hive avatars come as.
 */
function toSquarePng(buf) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', [
      '-v', 'error', '-i', 'pipe:0',
      '-vf', 'scale=256:256:force_original_aspect_ratio=increase,crop=256:256',
      '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
    ]);
    const chunks = [];
    let err = '';
    const timer = setTimeout(() => ff.kill('SIGKILL'), 15000);
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('error', reject);
    ff.on('close', (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(chunks);
      if (code === 0 && out.length > 0) resolve(out);
      else reject(new Error(`ffmpeg exit ${code}: ${err.trim().slice(0, 200)}`));
    });
    ff.stdin.on('error', () => {});
    ff.stdin.end(buf);
  });
}

/**
 * Avatar as a PNG buffer. Through images.hive.blog so we get one size and a
 * cached copy, keyed on the profile_image URL itself: when the user sets a
 * new avatar the URL changes, so the proxy cannot hand back the old one.
 */
async function fetchAvatar(username, avatarUrl) {
  const url = avatarUrl
    ? `https://images.hive.blog/256x256/${avatarUrl}`
    : `https://images.hive.blog/u/${username}/avatar/medium`;
  const res = await fetch(url, {
    headers: { accept: 'image/png,image/jpeg,image/*;q=0.8', 'user-agent': '3speak-banners/1.0 (+https://3speak.tv)' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`avatar HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > 8 * 1024 * 1024) throw new Error(`avatar size ${buf.length}`);
  return toSquarePng(buf);
}

const BIO_MAX_CHARS = 100;

/**
 * The profile bio as one line of plain text Roboto can draw, cut at
 * BIO_MAX_CHARS with "...". Emoji, CJK and stray combining marks (the
 * "s̷t̷r̷i̷k̷e̷" trick) are dropped rather than drawn as tofu boxes; a bio that
 * is nothing but those comes back empty.
 */
function cleanBio(about) {
  const text = String(about || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    // Latin, Latin Extended, Greek, Cyrillic, general punctuation, currency, letterlike.
    .replace(/[^ -ɏͰ-ϿЀ-ӿḀ-ỿ‐-‧‰-⁞₠-⃀℀-⅏]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(text);
  return chars.length > BIO_MAX_CHARS ? `${chars.slice(0, BIO_MAX_CHARS).join('').trimEnd()}...` : text;
}

/** Greedy word wrap at `maxW`; past `maxLines` the last line ends in "...". */
function wrapText(text, size, weight, maxW, maxLines) {
  const lines = [];
  let cur = '';
  for (const word of text.split(' ')) {
    const next = cur ? `${cur} ${word}` : word;
    if (!cur || textWidth(next, size, weight) <= maxW) cur = next;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && textWidth(`${last}...`, size, weight) > maxW) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}...`;
  return kept;
}

// 24x24 glyphs for the stat capsules.
const ICONS = {
  user: 'M12 3a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM3.5 21c0-4.6 3.8-7.5 8.5-7.5s8.5 2.9 8.5 7.5z',
  star: 'M12 2.5l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 17.4l-6.1 3.5 1.5-6.8-5.2-4.6 6.9-.7z',
  play: 'M8 5v14l11-7z',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
};

function buildSvg({ username, followers, videos, shorts, lastUpload, about, reputation, created, avatarPng }) {
  const AV = { cx: PILL.x + 110, cy: CY, r: 72 };

  // Left column: @name, bio (up to 3 lines), last upload; centred as a block.
  const TX = 226;
  const COL_W = 340;
  const handle = `@${username}`;
  const nameSize = fitSize(handle, 42, 26, COL_W, 700);
  const date = formatDate(lastUpload);
  const bio = cleanBio(about);
  const sinceYear = created ? new Date(`${created}Z`).getUTCFullYear() : null;
  const bioLines = bio ? wrapText(bio, 16, 400, COL_W, 3) : (sinceYear ? [`Hive member since ${sinceYear}`] : []);
  const BIO_LH = 21;
  const nameAscent = nameSize * 0.74;
  const blockH = nameAscent + (bioLines.length ? 28 + (bioLines.length - 1) * BIO_LH : 0) + 30 + 4;
  const nameY = CY - blockH / 2 + nameAscent;
  const bioY0 = nameY + 28;
  const dateY = (bioLines.length ? bioY0 + (bioLines.length - 1) * BIO_LH : nameY) + 30;

  // 2x2 stat capsules, then the logo.
  const CAPS_X = 600;
  const caps = [
    ['user', compact(followers), 'FOLLOWERS', RED],
    ['star', reputation == null ? '-' : String(reputation), 'REPUTATION', '#8A4F9E'],
    ['play', compact(videos), 'VIDEOS', '#5B6BD6'],
    ['bolt', compact(shorts), 'SHORTS', '#3BA9C0'],
  ];
  // "Creator on" / 3S mark / "3speak.tv", stacked and centred on the pill's midline.
  const MARK = { cx: 1165, h: 64, vb: [3, 7, 158, 117] };
  MARK.w = (MARK.h * MARK.vb[2]) / MARK.vb[3];

  const avatar = avatarPng
    ? `<image href="data:image/png;base64,${avatarPng.toString('base64')}" x="${AV.cx - AV.r}" y="${AV.cy - AV.r}" width="${AV.r * 2}" height="${AV.r * 2}" clip-path="url(#avClip)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${AV.cx}" cy="${AV.cy}" r="${AV.r}" fill="url(#avFallback)"/>
       <text x="${AV.cx}" y="${AV.cy + 22}" text-anchor="middle" font-family="Roboto" font-weight="900" font-size="64" fill="#FFFFFF">${esc(username[0].toUpperCase())}</text>`;

  const capsules = caps.map(([icon, value, label, color], i) => {
    const x = CAPS_X + (i % 2) * 205;
    const y = CY - 72 + Math.floor(i / 2) * 80;
    const size = fitSize(value, 25, 18, 112, 700);
    return `
    <rect x="${x}" y="${y}" width="192" height="64" rx="32" fill="#FFFFFF" fill-opacity="0.06" stroke="#FFFFFF" stroke-opacity="0.1"/>
    <circle cx="${x + 32}" cy="${y + 32}" r="22" fill="${color}"/>
    <svg x="${x + 21}" y="${y + 21}" width="22" height="22" viewBox="0 0 24 24"><path fill-rule="evenodd" fill="#FFFFFF" d="${ICONS[icon]}"/></svg>
    <text x="${x + 64}" y="${y + 31}" font-family="Roboto" font-weight="700" font-size="${size}" fill="#FFFFFF">${esc(value)}</text>
    <text x="${x + 64}" y="${y + 50}" font-family="Roboto" font-weight="500" font-size="11" letter-spacing="1.6" fill="#9AA6D6">${label}</text>`;
  }).join('');

  const bioText = bioLines.map((line, i) =>
    `<text x="${TX}" y="${bioY0 + i * BIO_LH}" font-family="Roboto" font-size="16" fill="${bio ? '#E6EAFF' : '#9AA6D6'}" fill-opacity="${bio ? 0.82 : 1}">${esc(line)}</text>`).join('');

  const dateLine = date
    ? `<circle cx="${TX + 6}" cy="${dateY - 6}" r="5" fill="${CYAN}"/>
       <text x="${TX + 20}" y="${dateY}" font-family="Roboto" font-size="17" fill="#9AA6D6">Last upload <tspan font-weight="500" fill="#E6EAFF">${esc(date)}</tspan></text>`
    : `<text x="${TX}" y="${dateY}" font-family="Roboto" font-size="17" fill="#9AA6D6">No uploads yet</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="pillFill" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0D1124"/>
      <stop offset="0.55" stop-color="#171C3F"/>
      <stop offset="1" stop-color="#241634"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.10"/>
      <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.02"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${RED}"/>
      <stop offset="0.5" stop-color="#8A4F9E"/>
      <stop offset="1" stop-color="${CYAN}"/>
    </linearGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${RED}"/>
      <stop offset="1" stop-color="${CYAN}"/>
    </linearGradient>
    <linearGradient id="avFallback" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${NAVY}"/>
      <stop offset="1" stop-color="#1B6F80"/>
    </linearGradient>
    <radialGradient id="glow" cx="${AV.cx}" cy="${AV.cy}" r="230" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${CYAN}" stop-opacity="0.22"/>
      <stop offset="1" stop-color="${CYAN}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowR" cx="${PILL.x + PILL.w - 120}" cy="${CY}" r="260" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${RED}" stop-opacity="0.14"/>
      <stop offset="1" stop-color="${RED}" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="pillClip"><rect x="${PILL.x}" y="${PILL.y}" width="${PILL.w}" height="${PILL.h}" rx="${PILL.h / 2}"/></clipPath>
    <clipPath id="avClip"><circle cx="${AV.cx}" cy="${AV.cy}" r="${AV.r}"/></clipPath>
    <filter id="shadow" x="-5%" y="-20%" width="110%" height="150%">
      <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000000" flood-opacity="0.35"/>
    </filter>
  </defs>

  <rect x="${PILL.x}" y="${PILL.y}" width="${PILL.w}" height="${PILL.h}" rx="${PILL.h / 2}" fill="url(#pillFill)" filter="url(#shadow)"/>
  <g clip-path="url(#pillClip)">
    <rect x="${PILL.x}" y="${PILL.y}" width="${PILL.w}" height="${PILL.h}" fill="url(#glow)"/>
    <rect x="${PILL.x}" y="${PILL.y}" width="${PILL.w}" height="${PILL.h}" fill="url(#glowR)"/>
    <rect x="${PILL.x}" y="${PILL.y}" width="${PILL.w}" height="${PILL.h / 2}" fill="url(#sheen)"/>
  </g>
  <rect x="${PILL.x + 1.5}" y="${PILL.y + 1.5}" width="${PILL.w - 3}" height="${PILL.h - 3}" rx="${(PILL.h - 3) / 2}" fill="none" stroke="url(#edge)" stroke-width="3" stroke-opacity="0.9"/>

  <circle cx="${AV.cx}" cy="${AV.cy}" r="${AV.r + 8}" fill="none" stroke="url(#ring)" stroke-width="5"/>
  <circle cx="${AV.cx}" cy="${AV.cy}" r="${AV.r + 2}" fill="#0D1124"/>
  ${avatar}

  <text x="${TX}" y="${nameY}" font-family="Roboto" font-weight="700" font-size="${nameSize}" fill="#FFFFFF">${esc(handle)}</text>
  ${bioText}
  ${dateLine}

  ${capsules}
  <line x1="1030" y1="${CY - 60}" x2="1030" y2="${CY + 60}" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="1.5"/>

  <text x="${MARK.cx}" y="${CY - 48}" text-anchor="middle" font-family="Roboto" font-size="18" letter-spacing="0.4" fill="#9AA6D6">Creator on</text>
  <svg x="${MARK.cx - MARK.w / 2}" y="${CY - 38}" width="${MARK.w}" height="${MARK.h}" viewBox="${MARK.vb.join(' ')}">${LOGO_MARK}</svg>
  <text x="${MARK.cx}" y="${CY + 56}" text-anchor="middle" font-family="Roboto" font-weight="500" font-size="21" letter-spacing="0.6" fill="#E6EAFF">3speak.tv</text>
</svg>`;
}

function renderPng(data) {
  const svg = buildSvg(data);
  const resvg = new Resvg(svg, {
    font: FONT_OPTS,
    fitTo: { mode: 'zoom', value: SCALE },
    background: 'rgba(0,0,0,0)',
  });
  return resvg.render().asPng();
}

module.exports = { buildSvg, renderPng, fetchAvatar, compact, formatDate, DESIGN_VERSION };
