// Renders assets/*.svg and README.md from data/config.json, data/stats.json,
// data/glyphs.json and the images in data/.
//
// Every wide module exists twice for GitHub's light and dark themes. Narrow modules switch
// themselves with prefers-color-scheme, so phones always get the right palette even when
// GitHub's page theme and the operating-system theme disagree.
//
// Usage: node scripts/render.mjs
//        node scripts/render.mjs --pin   (re-point README after new assets are committed)
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SERIF, KAI, THEMES, STAR, esc, r1, compact, thousands, fit, wrap,
  sprite, typePath, typeWidth, seeded,
} from './lib.mjs';

const root = new URL('..', import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const cfg = await readJson('data/config.json');
const stats = await readJson('data/stats.json');

const avatar = await (async () => {
  for (const [ext, type] of [['jpg', 'jpeg'], ['png', 'png']]) {
    try {
      return `data:image/${type};base64,${(await readFile(new URL(`data/avatar.${ext}`, root))).toString('base64')}`;
    } catch {
      // try the other extension
    }
  }
  return null;
})();

const slug = (full) => full.split('/')[1].toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
const isMine = (repo) => repo.split('/')[0].toLowerCase() === cfg.user.toLowerCase();

// ---------- the moment and the data being drawn ----------
const DAY = 864e5;
const NOW = process.env.PROFILE_NOW ? new Date(process.env.PROFILE_NOW) : new Date();
const here = Object.fromEntries(
  new Intl.DateTimeFormat('en-US', {
    timeZone: cfg.timezone || 'UTC', hour12: false, year: 'numeric', month: 'numeric', hour: 'numeric',
  }).formatToParts(NOW).map((part) => [part.type, Number(part.value)]),
);
const asleep = here.hour % 24 < 7;
const moonPhase = ((((NOW - Date.UTC(2000, 0, 6, 18, 14)) / DAY / 29.530588853) % 1) + 1) % 1;

const utc = (day) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
const calendar = (() => {
  const { start, counts } = stats.contributions;
  const skip = Math.min(Math.max(0, Math.round((utc(stats.joined || start) - utc(start)) / DAY)), counts.length - 1);
  return { first: utc(start) + skip * DAY, days: counts.slice(skip) };
})();
const weekBuckets = Array.from({ length: Math.ceil(calendar.days.length / 7) }, (_, week) => {
  const start = week * 7;
  const end = Math.min(calendar.days.length, start + 7);
  const values = calendar.days.slice(start, end);
  return { start, end, sum: values.reduce((sum, value) => sum + value, 0) };
});
const weekMax = Math.max(1, ...weekBuckets.map((week) => week.sum));
const dateText = (ms, options) => new Date(ms).toLocaleString('en-US', { timeZone: 'UTC', ...options });

const numbers = {
  repos: thousands(stats.publicRepos),
  stars: compact(stats.ownStars),
  followers: thousands(stats.followers),
  prs: thousands(stats.mergedPRs),
  contributions: thousands(calendar.days.reduce((sum, value) => sum + value, 0)),
  year: here.year,
};
const fill = (sentence) => sentence.replace(/\{(\w+)\}/g, (all, key) => numbers[key] ?? all);
const flat = (sentence) => String(sentence).replace(/\s*\n\s*/g, ' ').trim();

function textLines(text, { size, font = 'latin', maxW, maxLines = 3 }) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let current = '';
    for (const token of paragraph.match(/[\u2e80-\u9fff\uff00-\uffef\u3000-\u303f]|[^\s\u2e80-\u9fff\uff00-\uffef\u3000-\u303f]+|\s+/g) || []) {
      const next = current + token;
      if (!current || /^[，。；：、！？）》」]$/.test(token) || typeWidth(next.trimEnd(), { size, font }) <= maxW) {
        current = next;
        continue;
      }
      lines.push(current.trim());
      current = token.trimStart();
    }
    if (current.trim()) lines.push(current.trim());
  }
  return lines.slice(0, maxLines);
}

const lately = (() => {
  if (cfg.now.zh || cfg.now.en) return { zh: cfg.now.zh, en: cfg.now.en };
  const repo = stats.latest?.repo?.split('/')[1];
  return repo
    ? { zh: cfg.now.autoZh.replace('{repo}', repo), en: cfg.now.autoEn.replace('{repo}', repo) }
    : { zh: '', en: '' };
})();

// ---------- themes ----------
const PAGE = { light: '#ffffff', dark: '#0d1117' };
const PAINTS = ['text', 'sub', 'muted', 'line', 'accent', 'bg'];
const ADAPTIVE = {
  ...Object.fromEntries(PAINTS.map((key) => [key, `url(#p-${key})`])),
  adaptive: true,
};
const modes = {
  light: { ...THEMES.light, bg: PAGE.light },
  dark: { ...THEMES.dark, bg: PAGE.dark },
  narrow: ADAPTIVE,
};
const adaptiveDefs = () => {
  const colors = (theme) => PAINTS.map((key) => `.s-${key}{stop-color:${modes[theme][key]}}`).join('');
  return '<defs>' +
    PAINTS.map((key) =>
      `<linearGradient id="p-${key}" gradientUnits="userSpaceOnUse" x1="0" x2="1"><stop class="s-${key}"/></linearGradient>`,
    ).join('') +
    '</defs>' +
    `<style>${colors('light')}.night{display:none}@media (prefers-color-scheme:dark){${colors('dark')}.day{display:none}.night{display:inline}}</style>`;
};
const dayNight = (mode, day, night) =>
  mode === 'narrow'
    ? `<g class="day">${day}</g><g class="night">${night}</g>`
    : mode === 'dark' ? night : day;
const accentStop = (t, offset, opacity) =>
  `<stop offset="${offset}" ${t.adaptive ? 'class="s-accent"' : `stop-color="${t.accent}"`} stop-opacity="${opacity}"/>`;

const svg = (t, width, height, title, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ` +
  `role="img" aria-label="${esc(title)}" font-family="${SERIF}"><title>${esc(title)}</title>` +
  (t.adaptive ? `${adaptiveDefs()}<rect width="${width}" height="${height}" fill="${t.bg}"/>` : '') +
  `${body}</svg>\n`;

// ---------- type and small drawing primitives ----------
function sys(x, y, str, { size, fill: color, anchor, spacing, italic, family } = {}) {
  const attrs = [
    `x="${r1(x)}" y="${r1(y)}" font-size="${size}" fill="${color}"`,
    italic ? 'font-style="italic"' : '',
    family ? `font-family="${family}"` : '',
    anchor ? `text-anchor="${anchor}"` : '',
    spacing ? `letter-spacing="${spacing}"` : '',
  ].filter(Boolean).join(' ');
  return `<text ${attrs}>${str}</text>`;
}

function set(x, y, str, { size, font = 'latin', fill: color, spacing = 0, anchor = 'start', opacity } = {}) {
  const outline = typePath(x, y, str, { size, font, spacing, anchor });
  if (!outline) {
    return sys(x, y, esc(str), {
      size, fill: color, anchor, spacing,
      italic: font === 'italic', family: font === 'kai' ? KAI : undefined,
    });
  }
  return `<path fill="${color}"${opacity ? ` opacity="${opacity}"` : ''} d="${outline.d}"/>`;
}

const hairline = (t, x, y, width) =>
  `<rect x="${r1(x)}" y="${y}" width="${r1(width)}" height="1" fill="${t.line}"/>`;

const starIcon = (t, x, y, size, attrs = '') =>
  `<path ${attrs} transform="translate(${r1(x)} ${r1(y)}) scale(${r1(size / 16 * 100) / 100})" fill="${t.accent}" d="${STAR}"/>`;

const arrow = (t, x, y, size = 6) =>
  `<path transform="translate(${r1(x)} ${r1(y)})" d="M0 0L${size} -${size}M${size * 0.32} -${size}H${size}V-${size * 0.32}" ` +
  `fill="none" stroke="${t.accent}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>`;

const motion = (rules, classes) =>
  `${rules}@media (prefers-reduced-motion:reduce){${classes}{animation:none}}`;

const ENTER = '@keyframes in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}' +
  '.in{animation:in .9s cubic-bezier(.2,.7,.2,1) both}';
const enter = (delay, inner) =>
  inner ? `<g class="in" style="animation-delay:${delay}s">${inner}</g>` : '';
const breath = (name, low, seconds) =>
  `@keyframes ${name}{0%,100%{opacity:1}50%{opacity:${low}}}.${name}{animation:${name} ${seconds}s ease-in-out infinite}`;
const twinkle = (low) =>
  `@keyframes tw{0%,100%{opacity:${low}}50%{opacity:1}}.tw{animation:tw 3.8s ease-in-out infinite}`;
const sparkle = (t, x, y, radius, delay = 0) =>
  `<path class="tw" style="animation-delay:${-delay}s" transform="translate(${r1(x)} ${r1(y)})" ` +
  `d="M0 ${-radius}Q0 0 ${radius} 0Q0 0 0 ${radius}Q0 0 ${-radius} 0Q0 0 0 ${-radius}Z" fill="${t.accent}"/>`;

function moon(t, cx, cy, radius) {
  const cosine = Math.cos(2 * Math.PI * moonPhase);
  const waxing = moonPhase < 0.5;
  const limb = waxing ? 1 : 0;
  const terminator = (cosine > 0) === waxing ? 0 : 1;
  const lit = `M${cx} ${cy - radius}A${radius} ${radius} 0 0 ${limb} ${cx} ${cy + radius}` +
    `A${r1(Math.max(0.1, Math.abs(cosine) * radius))} ${radius} 0 0 ${terminator} ${cx} ${cy - radius}Z`;
  return `<circle class="ha" cx="${cx}" cy="${cy}" r="${r1(radius * 1.65)}" fill="none" stroke="${t.text}" stroke-width="1"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${t.text}" opacity="0.1"/>` +
    `<path d="${lit}" fill="${t.text}" opacity="0.92"/>`;
}

function starField(t, { x0, x1, y0, y1, count, seed = 11 }) {
  const random = seeded(seed);
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = r1(x0 + random() * (x1 - x0));
    const y = r1(y0 + random() * (y1 - y0));
    const size = random() > 0.82 ? 3 : 2;
    out += `<rect class="tw" style="animation-delay:${-r1(random() * 5)}s" x="${x}" y="${y}" width="${size}" height="${size}" fill="${t.text}" opacity="${r1(0.35 + random() * 0.45)}"/>`;
  }
  return out;
}

function rain(t, { x0, x1, y0, fall, count, seed = 29 }) {
  const random = seeded(seed);
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = r1(x0 + random() * (x1 - x0));
    const y = r1(y0 + random() * 22);
    const length = r1(7 + random() * 11);
    const duration = r1(1.6 + random() * 1.8);
    const delay = -r1(random() * 4);
    out += `<g transform="translate(${x} ${y})"><line class="drop" x1="0" y1="0" x2="-2.4" y2="${length}" ` +
      `stroke="${t.muted}" style="animation-duration:${duration}s;animation-delay:${delay}s"/></g>`;
  }
  return {
    svg: out,
    css: `@keyframes rf{0%{transform:translateY(-18px);opacity:0}10%{opacity:.42}88%{opacity:.28}100%{transform:translateY(${r1(fall)}px);opacity:0}}` +
      '.drop{stroke-width:1;stroke-linecap:round;opacity:0;animation:rf 2.6s linear infinite}',
  };
}

// ---------- images ----------
const embed = async (file) =>
  `data:image/jpeg;base64,${(await readFile(new URL(`data/photos/${file}`, root))).toString('base64')}`;
const photoData = await Promise.all((cfg.photos?.items ?? []).map(async (photo) => ({ ...photo, uri: await embed(photo.file) })));
const portraitData = cfg.portrait ? { ...cfg.portrait, uri: await embed(cfg.portrait.file) } : null;

// A quiet cat on a window ledge, drawn as vectors rather than embedded as another image.
function ledgeCat(t, x, y, scale = 1) {
  return `<g class="cat" transform="translate(${r1(x)} ${r1(y)}) scale(${scale})" opacity="0.86">` +
    `<path class="tail" d="M78 19C85 18 90 23 87 27C84 30 78 26 81 22" fill="none" stroke="${t.text}" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M10 24C8 18 11 12 22 10C29 5 44 4 55 8C64 5 74 8 80 14C85 18 84 23 78 24Z" fill="${t.text}"/>` +
    `<path d="M22 14C16 14 12 11 12 7L10 1L18 4C21 2 25 2 28 4L36 1L34 8C34 12 30 15 25 15Z" fill="${t.text}"/>` +
    `<path d="M13 6L13.5 2.8L17 5.2Z" fill="${t.accent}" opacity="0.72"/>` +
    `<path d="M30 5.2L33 2.8L32 6.4Z" fill="${t.accent}" opacity="0.72"/>` +
    `<path d="M20 10q3.5 2 7 0" fill="none" stroke="${t.bg}" stroke-width="1.5" stroke-linecap="round"/>` +
    `<path d="M49 10c4 3 4 7 0 10M58 8c5 4 6 10 2 14" fill="none" stroke="${t.bg}" stroke-width="1" opacity="0.36" stroke-linecap="round"/>` +
    '</g>';
}

// ---------- opening portrait ----------
function portrait(t, mode) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const p = portraitData;
  const mat = narrow ? 5 : 6;
  const frameW = narrow ? W - pad * 2 : 512;
  const frameX = W - pad - frameW;
  const picW = frameW - mat * 2;
  const picH = (picW * p.h) / p.w;
  const frameH = picH + mat * 2;
  const frameY = narrow ? 190 : 16;
  const picX = frameX + mat;
  const picY = frameY + mat;

  const face = narrow ? { x: 29, y: 35, r: 19 } : { x: 62, y: 57, r: 29 };
  const name = narrow ? { x: 57, y: 49, size: 46 } : { x: 102, y: 81, size: 74 };
  const textX = narrow ? 10 : 36;
  const textW = narrow ? 390 : 322;
  const zh = narrow ? { y: 76, size: 17.2, spacing: 0.8, gap: 21 } : { y: 115, size: 21, spacing: 1.2, gap: 25 };
  const enSize = narrow ? 13.5 : 15;
  const zhLines = textLines(cfg.taglineZh, { size: zh.size, font: 'kai', maxW: textW, maxLines: 2 });
  const enLines = textLines(cfg.taglineEn, { size: enSize, font: 'italic', maxW: textW, maxLines: 2 });
  const enY = narrow ? 99 + (zhLines.length - 1) * zh.gap + 13 : 164;
  const enGap = narrow ? 18 : 20;
  const siteY = enY + Math.max(1, enLines.length - 1) * enGap + (narrow ? 22 : 23);
  const nameW = typeWidth(cfg.name, { size: name.size, font: 'italic' });
  const site = cfg.site?.label;

  const faceMark = avatar
    ? `<clipPath id="face"><circle cx="${face.x}" cy="${face.y}" r="${face.r}"/></clipPath>` +
      `<image href="${avatar}" x="${face.x - face.r}" y="${face.y - face.r}" width="${face.r * 2}" height="${face.r * 2}" ` +
      `clip-path="url(#face)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${face.x}" cy="${face.y}" r="${face.r}" fill="${t.line}"/>` +
      set(face.x, face.y + face.r * 0.34, cfg.name.slice(0, 1), { size: face.r * 0.9, font: 'italic', fill: t.sub, anchor: 'middle' });

  const identity = faceMark +
    `<circle cx="${face.x}" cy="${face.y}" r="${face.r + 2.5}" fill="none" stroke="${t.accent}" stroke-width="1.4" opacity="0.72"/>` +
    `<circle class="orbit" cx="${face.x}" cy="${face.y}" r="${face.r + 7}" fill="none" stroke="${t.accent}" stroke-width="1.3" ` +
    'stroke-linecap="round" stroke-dasharray="1 7" opacity="0.55"/>';

  const handleY = narrow ? 0 : 264;
  const handle = narrow ? '' :
    `<circle cx="3" cy="${handleY - 5}" r="3" fill="${t.accent}"/>` +
    sys(14, handleY, `@${cfg.user} · since ${stats.joined?.slice(0, 4) || 'GitHub'}`, { size: 13.5, fill: t.muted, italic: true }) +
    hairline(t, 14, handleY + 15, textW - 30);

  const css = motion(
    '@keyframes dr{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.dr{animation:dr 1.6s .45s cubic-bezier(.3,.7,.2,1) both}' +
    '@keyframes frame{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.frame{animation:frame 1.8s .35s cubic-bezier(.4,.1,.2,1) both}' +
    '@keyframes pic{from{opacity:0;transform:scale(1.025)}to{opacity:1;transform:scale(1)}}.pic{transform-box:fill-box;transform-origin:center;animation:pic 1.5s .55s cubic-bezier(.2,.7,.2,1) both}' +
    '@keyframes orbit{to{transform:rotate(360deg)}}.orbit{transform-box:fill-box;transform-origin:center;animation:orbit 34s linear infinite}' +
    ENTER + breath('dot', 0.35, 4.8),
    '.dr,.frame,.pic,.orbit,.in,.dot');

  const body = [
    `<style>${css}</style>`,
    `<defs><clipPath id="photo"><rect x="${r1(picX)}" y="${r1(picY)}" width="${r1(picW)}" height="${r1(picH)}" rx="2"/></clipPath>` +
      `<linearGradient id="warm" x1="0" y1="0" x2="0" y2="1">${accentStop(t, 0, 0)}${accentStop(t, 1, 0.15)}</linearGradient></defs>`,
    enter(0, identity + set(name.x, name.y, cfg.name, { size: name.size, font: 'italic', fill: t.text }) +
      `<g class="dot">${set(name.x + nameW + 1, name.y, '.', { size: name.size, fill: t.accent })}</g>`),
    `<path class="dr" pathLength="1" d="M${name.x} ${name.y + (narrow ? 11 : 17)}c${r1(nameW * 0.18)} -6 ${r1(nameW * 0.36)} 5 ${r1(nameW * 0.58)} -2s${r1(nameW * 0.27)} -5 ${r1(nameW * 0.43)} 1" ` +
      `fill="none" stroke="${t.accent}" stroke-width="1.7" stroke-linecap="round" stroke-dasharray="1 1.2" opacity="0.7"/>`,
    ...zhLines.map((line, i) =>
      enter(r1(0.3 + i * 0.08), set(textX, zh.y + i * zh.gap, line, { size: zh.size, font: 'kai', fill: t.text, spacing: zh.spacing }))),
    ...enLines.map((line, i) =>
      enter(r1(0.45 + i * 0.08), sys(textX, enY + i * enGap, esc(line), { size: enSize, fill: t.muted, italic: true }))),
    site ? enter(0.65,
      set(textX, siteY, site, { size: narrow ? 14.5 : 17, font: 'italic', fill: t.accent }) +
      arrow(t, textX + typeWidth(site, { size: narrow ? 14.5 : 17, font: 'italic' }) + 7, siteY - 2, 6)) : '',
    enter(0.75, handle),
    enter(0.9,
      `<rect x="${r1(frameX)}" y="${r1(frameY)}" width="${r1(frameW)}" height="${r1(frameH)}" rx="2.5" fill="${t.bg}" opacity="0.42"/>` +
      `<g class="pic"><image href="${p.uri}" x="${r1(picX)}" y="${r1(picY)}" width="${r1(picW)}" height="${r1(picH)}" ` +
      'preserveAspectRatio="none" clip-path="url(#photo)"/>' +
      `<rect x="${r1(picX)}" y="${r1(picY)}" width="${r1(picW)}" height="${r1(picH)}" fill="url(#warm)" clip-path="url(#photo)"/></g>` +
      `<path class="frame" pathLength="1" d="M${r1(frameX + 0.5)} ${r1(frameY + 0.5)}h${r1(frameW - 1)}v${r1(frameH - 1)}h${r1(1 - frameW)}z" ` +
      'fill="none" stroke="${t.muted}" stroke-width="1" stroke-dasharray="1 1.2" opacity="0.62"/>'),
    p.caption
      ? enter(1.3, set(W - pad, frameY + frameH + (narrow ? 20 : 22), p.caption, {
          size: narrow ? 12 : 13, font: 'italic', fill: t.muted, anchor: 'end',
        }))
      : '',
  ];

  const height = narrow ? frameY + frameH + 38 : Math.max(frameY + frameH + 43, 412);
  return svg(t, W, height, `${cfg.name} — ${flat(cfg.taglineZh)} ${flat(cfg.taglineEn)}${site ? ` ${site}` : ''}`, body.join(''));
}

// ---------- hero: motto, stars, latest work, and one rainy street of tiny lights ----------
function hero(t, mode) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const base = narrow ? 244 : 210;
  const height = narrow ? 300 : 272;
  const cityStart = narrow ? pad : 326;
  const cityEnd = W - pad;
  const pitch = (cityEnd - cityStart) / weekBuckets.length;
  const buildingW = Math.max(4.6, pitch - (narrow ? 2.2 : 2.8));
  const maxBuildingH = narrow ? 74 : 88;
  const minBuildingH = narrow ? 9 : 10;

  const backgroundRandom = seeded(714);
  let farCity = '';
  for (let x = cityStart - 8; x < cityEnd;) {
    const width = 15 + backgroundRandom() * 22;
    const h = 18 + backgroundRandom() * (narrow ? 34 : 44);
    farCity += `<rect x="${r1(x)}" y="${r1(base - h)}" width="${r1(width)}" height="${r1(h)}" fill="${t.muted}" opacity="0.08"/>`;
    x += width + 5 + backgroundRandom() * 8;
  }

  let city = '';
  weekBuckets.forEach((week, index) => {
    const random = seeded(1200 + index * 31);
    const ratio = Math.sqrt(week.sum / weekMax);
    const h = minBuildingH + ratio * maxBuildingH;
    const x = cityStart + index * pitch + (pitch - buildingW) / 2;
    const top = base - h;
    const columns = narrow ? 1 : 2;
    const rows = Math.max(1, Math.floor((h - 9) / 8));
    let windows = '';
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        if (random() > 0.14 + ratio * 0.48) continue;
        const ww = narrow ? 2.1 : 3;
        const wh = narrow ? 2.4 : 3.4;
        const wx = x + ((column + 1) * buildingW) / (columns + 1) - ww / 2;
        const wy = top + 5 + row * 8;
        windows += `<rect x="${r1(wx)}" y="${r1(wy)}" width="${ww}" height="${wh}" fill="${t.accent}" opacity="${r1(0.3 + ratio * 0.55)}"/>`;
      }
    }
    city += `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(buildingW)}" height="${r1(h)}" fill="${t.line}" opacity="0.88"/>` +
      `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(buildingW)}" height="1.2" fill="${t.muted}" opacity="0.52"/>` +
      windows;
    if (week.sum === weekMax) {
      city += `<line x1="${r1(x + buildingW / 2)}" y1="${r1(top)}" x2="${r1(x + buildingW / 2)}" y2="${r1(top - 12)}" stroke="${t.accent}" stroke-width="1.2"/>` +
        sparkle(t, r1(x + buildingW / 2), r1(top - 15), 3.6, 0.6);
    }
  });

  const rainLayer = rain(t, {
    x0: narrow ? 0 : 280,
    x1: W,
    y0: 2,
    fall: base - 8,
    count: narrow ? 34 : 52,
    seed: 2026,
  });

  let reflections = '';
  const reflectionRandom = seeded(404);
  for (let i = 0; i < 11; i++) {
    const width = 18 + reflectionRandom() * (narrow ? 42 : 72);
    const x = (narrow ? 0 : 280) + reflectionRandom() * ((narrow ? 400 : 600) - width);
    reflections += `<rect class="tw" style="animation-delay:${-i * 0.7}s" x="${r1(x)}" y="${base + 9 + i * 4.6}" ` +
      `width="${r1(width)}" height="1.4" rx="0.7" fill="${t.accent}" opacity="${r1(0.48 - i * 0.036)}"/>`;
  }

  const mottoSize = narrow ? 26 : 30;
  const mottoW = typeWidth(cfg.motto.text, { size: mottoSize, font: 'italic' });
  const mottoY = narrow ? 34 : 47;
  const mottoZhX = pad + mottoW + (narrow ? 20 : 25);
  const latestZhY = narrow ? 66 : 84;
  const latestEnY = narrow ? 86 : 105;
  const starY = narrow ? 128 : 152;
  const starCount = thousands(stats.ownStars);
  const catX = narrow ? 298 : 640;
  const catScale = narrow ? 0.72 : 0.94;

  const css = motion(
    rainLayer.css +
    twinkle(0.25) +
    breath('ha', 0.05, 6) +
    '@keyframes orbit{to{transform:rotate(360deg)}}.orbit{transform-box:fill-box;transform-origin:center;animation:orbit 34s linear infinite}' +
    '@keyframes tail{0%,100%{transform:rotate(0)}50%{transform:rotate(5deg)}}.tail{transform-box:fill-box;transform-origin:0 0;animation:tail 4.8s ease-in-out infinite}' +
    '@keyframes catb{0%,100%{transform:translateY(0)}50%{transform:translateY(.8px)}}.cat{transform-box:fill-box;transform-origin:center bottom;animation:catb 4.4s ease-in-out infinite}' +
    ENTER,
    '.drop,.tw,.ha,.orbit,.tail,.cat,.in');

  const text = [
    enter(0.15, set(pad, mottoY, cfg.motto.text, { size: mottoSize, font: 'italic', fill: t.text }) +
      (cfg.motto.zh
        ? `<path class="tw" transform="translate(${r1(mottoZhX - 10)} ${mottoY - mottoSize * 0.27}) rotate(45)" d="M-2.2 -2.2h4.4v4.4h-4.4z" fill="${t.accent}"/>` +
          set(mottoZhX, mottoY, cfg.motto.zh, { size: narrow ? 16 : 18, font: 'kai', fill: t.sub })
        : '')),
    lately.zh ? enter(0.35, sys(pad, latestZhY, esc(lately.zh), { size: narrow ? 14.5 : 15.5, fill: t.muted, family: KAI })) : '',
    lately.en ? enter(0.5, sys(pad, latestEnY, esc(lately.en), { size: narrow ? 12.5 : 13, fill: t.muted, italic: true })) : '',
    enter(0.7,
      starIcon(t, pad, starY - (narrow ? 17 : 19), narrow ? 17 : 19, 'class="tw"') +
      set(pad + 25, starY, starCount, { size: narrow ? 28 : 32, fill: t.text }) +
      sys(pad + 33 + typeWidth(starCount, { size: narrow ? 28 : 32 }), starY, esc(cfg.stars.caption), {
        size: narrow ? 12.5 : 13, fill: t.muted, italic: true,
      })),
    narrow ? '' : enter(0.25, `<rect x="306" y="22" width="1" height="158" fill="${t.line}" opacity="0.8"/>`),
  ];

  const body = [
    `<style>${css}</style>`,
    rainLayer.svg,
    enter(0.35, starField(t, { x0: narrow ? 230 : 520, x1: W - 16, y0: 14, y1: 118, count: narrow ? 8 : 18, seed: 88 })),
    enter(0.3, moon(t, narrow ? 350 : 748, narrow ? 48 : 55, narrow ? 14 : 18)),
    enter(0.55, farCity + city),
    enter(0.8, ledgeCat(t, catX, base - 24 * catScale + 1, catScale)),
    `<rect x="0" y="${base}" width="${W}" height="1.8" fill="${t.text}" opacity="0.22"/>`,
    `<rect x="${pad}" y="${base + 5}" width="${W - pad * 2}" height="1" fill="${t.line}" opacity="0.72"/>`,
    enter(1.0, reflections),
    ...text,
  ];
  return svg(t, W, height,
    `${cfg.name} — ${cfg.motto.text} ${cfg.motto.zh || ''} ${starCount} ${cfg.stars.caption}${lately.zh ? ` ${lately.zh}` : ''}`,
    body.join(''));
}

// ---------- section labels ----------
function label(t, mode, zh, en, deco = 'stars') {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const y = narrow ? 40 : 50;
  const zhSize = narrow ? 18.5 : 21;
  const spacing = narrow ? 3.5 : 5.5;
  const enSize = narrow ? 14 : 15.5;
  const enX = pad + typeWidth(zh, { size: zhSize, font: 'kai', spacing }) + 13;
  const lineX = enX + typeWidth(en, { size: enSize, font: 'italic' }) + 15;
  const lineEnd = W - pad - (deco === 'city' ? 48 : 38);

  let tail = sparkle(t, W - pad - 29, y - 3, 2.6, 1.1) +
    sparkle(t, W - pad - 16, y - 7, narrow ? 5.5 : 6.5, 0) +
    sparkle(t, W - pad - 4, y - 2, 3, 2.2);
  if (deco === 'city') {
    const baseY = y + 2;
    tail = `<g transform="translate(${W - pad - 47} ${baseY - 22})">` +
      [[0, 12, 10], [12, 5, 12], [26, 15, 8], [36, 8, 11]].map(([x, top, w]) =>
        `<rect x="${x}" y="${top}" width="${w}" height="${22 - top}" fill="${t.line}"/>` +
        `<rect x="${x + 2}" y="${top + 4}" width="2.2" height="2.2" fill="${t.accent}"/>`,
      ).join('') +
      `<rect x="-3" y="21" width="50" height="1" fill="${t.muted}" opacity="0.45"/>` +
      sparkle(t, 34, -7, 3, 1.5) + '</g>';
  } else if (deco === 'constellation') {
    const points = [[0, 0], [8, -7], [17, -3], [24, -12], [36, -8]];
    tail = `<g transform="translate(${W - pad - 42} ${y - 2})">` +
      `<path d="${points.map(([x, py], i) => `${i ? 'L' : 'M'}${x} ${py}`).join('')}" fill="none" stroke="${t.muted}" stroke-width="0.8" opacity="0.65"/>` +
      points.map(([x, py], i) => `<circle class="tw" style="animation-delay:${-i * 0.6}s" cx="${x}" cy="${py}" r="${i === 2 ? 2.2 : 1.4}" fill="${i === 2 ? t.accent : t.text}"/>`).join('') +
      '</g>';
  }

  const css = motion(
    '@keyframes lead{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.lead{animation:lead 1.2s .15s cubic-bezier(.3,.7,.2,1) both}' +
    twinkle(0.2) + ENTER,
    '.lead,.tw,.in');
  const body = [
    `<style>${css}</style>`,
    enter(0, set(pad, y, zh, { size: zhSize, font: 'kai', fill: t.text, spacing })),
    enter(0.12, set(enX, y, en, { size: enSize, font: 'italic', fill: t.muted })),
    `<path class="lead" pathLength="1" d="M${r1(lineX)} ${y - 6}H${r1(lineEnd)}" fill="none" stroke="${t.accent}" ` +
      'stroke-width="1.2" stroke-linecap="round" stroke-dasharray="1 1.2" opacity="0.52"/>',
    enter(0.35, tail),
  ];
  return svg(t, W, narrow ? 58 : 72, `${zh} · ${en}`, body.join(''));
}

// ---------- one entry in the works table of contents ----------
const NUMERALS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
function work(t, mode, item, index) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const [owner, name] = item.repo.split('/');
  const mine = isMine(item.repo);
  const info = stats.repos?.[item.repo] || {};
  const prs = stats.prs?.[item.repo] ?? 0;
  const role = cfg.roles[mine ? 'author' : 'contributor'];
  const left = pad + (narrow ? 28 : 46);
  const titleY = narrow ? 28 : 32;
  const nameSize = narrow ? 20.5 : 24;
  const ownerSize = narrow ? 14 : 17;
  const starSize = narrow ? 15 : 17;
  const prefix = mine ? '' : `${owner} / `;
  const prefixW = prefix ? typeWidth(prefix, { size: ownerSize, font: 'italic' }) : 0;
  const stars = info.stars === undefined ? '' : compact(info.stars);
  const starsRight = W - pad - (narrow ? 19 : 24);
  const leaderFrom = left + prefixW + typeWidth(name, { size: nameSize }) + 14;
  const leaderTo = starsRight - typeWidth(stars, { size: starSize }) - 12;
  const css = motion(
    '@keyframes ld{to{stroke-dashoffset:-8.1}}.ld{animation:ld 2.8s linear infinite}' +
    twinkle(0.45) + ENTER,
    '.ld,.tw,.in');
  const arrive = (parts) => `<style>${css}</style>` + enter(r1(0.12 + index * 0.09), parts.join(''));
  const head = [
    set(pad, titleY, `${NUMERALS[index] || index + 1}.`, { size: narrow ? 16 : 18.5, font: 'italic', fill: t.accent }),
    prefix ? set(left, titleY, prefix, { size: ownerSize, font: 'italic', fill: t.muted }) : '',
    set(left + prefixW, titleY, name, { size: nameSize, fill: t.text }),
    leaderTo - leaderFrom > 20
      ? `<line class="ld" x1="${r1(leaderFrom)}" y1="${titleY - 6}" x2="${r1(leaderTo)}" y2="${titleY - 6}" ` +
        'stroke="' + t.muted + '" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="0.1 8" opacity="0.7"/>'
      : '',
    stars ? set(starsRight, titleY, stars, { size: starSize, fill: t.sub, anchor: 'end' }) : '',
    stars ? starIcon(t, starsRight + 5, titleY - (narrow ? 12.5 : 14), narrow ? 13.5 : 15,
      `class="tw" style="animation-delay:${-index * 0.7}s"`) : '',
  ];
  const title = `${item.repo}: ${item.en || item.zh || ''}`;

  if (narrow) {
    const lines = wrap(item.zh || item.en || '', 14.5, W - left - pad, 2);
    const roleLine = role.zh.replace('{n}', prs);
    const body = [
      ...head,
      ...lines.map((line, i) => sys(left, 52 + i * 21, esc(line), { size: 14.5, fill: t.sub, family: KAI })),
      sys(left, 52 + lines.length * 21 + 1, esc(roleLine), { size: 12.5, fill: t.muted, family: KAI }),
    ];
    return svg(t, W, 52 + lines.length * 21 + 22, title, arrive(body));
  }

  const roleW = 155;
  const body = [
    ...head,
    sys(left, 61, esc(fit(item.zh || '', 16, W - left - roleW)), { size: 16, fill: t.sub, family: KAI }),
    sys(left, 83, esc(fit(item.en || '', 13, W - left - roleW)), { size: 13, fill: t.muted, italic: true }),
    sys(W, 61, esc(role.zh.replace('{n}', prs)), { size: 14, fill: t.muted, family: KAI, anchor: 'end' }),
    sys(W, 83, esc(role.en.replace('{n}', prs)), { size: 13, fill: t.muted, italic: true, anchor: 'end' }),
  ];
  return svg(t, W, 108, title, arrive(body));
}

// ---------- the past year as a city that grew window by window ----------
function year(t, mode) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const base = narrow ? 154 : 190;
  const plotW = W - pad * 2;
  const gap = narrow ? 1.5 : 3;
  const pitch = plotW / weekBuckets.length;
  const buildingW = Math.max(4.4, pitch - gap);
  const maxH = narrow ? 72 : 108;
  const minH = narrow ? 9 : 15;
  const height = base + (narrow ? 43 : 49);
  const xDay = (index) => pad + (index / Math.max(1, calendar.days.length - 1)) * plotW;
  const xWeek = (index) => {
    const week = weekBuckets[index];
    return pad + (((week.start + week.end - 1) / 2) / Math.max(1, calendar.days.length - 1)) * plotW;
  };

  const farRandom = seeded(913);
  let farCity = '';
  for (let x = pad - 6; x < W - pad;) {
    const width = 18 + farRandom() * 30;
    const h = 18 + farRandom() * (narrow ? 34 : 58);
    farCity += `<rect x="${r1(x)}" y="${r1(base - h)}" width="${r1(width)}" height="${r1(h)}" fill="${t.muted}" opacity="${r1(0.08 + farRandom() * 0.06)}"/>`;
    x += width + 3 + farRandom() * 8;
  }

  const roofs = [];
  let city = '';
  weekBuckets.forEach((week, index) => {
    const random = seeded(3100 + index * 43);
    const ratio = Math.sqrt(week.sum / weekMax);
    const h = minH + ratio * maxH;
    const top = base - h;
    const x = Math.max(pad, xWeek(index) - buildingW / 2);
    const width = Math.min(buildingW, pad + plotW - x);
    const columns = narrow ? 1 : buildingW > 10 ? 3 : 2;
    const rows = Math.max(1, Math.floor((h - 8) / (narrow ? 7 : 8)));
    let windows = '';
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        if (random() > 0.12 + ratio * 0.58) continue;
        const ww = narrow ? 2.1 : 3.2;
        const wh = narrow ? 2.3 : 3.6;
        const wx = x + ((column + 1) * width) / (columns + 1) - ww / 2;
        const wy = top + 5 + row * (narrow ? 7 : 8);
        windows += `<rect x="${r1(wx)}" y="${r1(wy)}" width="${ww}" height="${wh}" fill="${t.accent}" opacity="${r1(0.25 + ratio * 0.68)}"/>`;
      }
    }
    city += `<g class="rise" style="animation-delay:${r1(index * 0.035 + 0.25)}s">` +
      `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(width)}" height="${r1(h)}" fill="${t.line}" opacity="${index % 2 ? 0.8 : 0.92}"/>` +
      `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(width)}" height="1.4" fill="${t.muted}" opacity="0.62"/>` +
      windows +
      (week.sum === weekMax
        ? `<line x1="${r1(x + width / 2)}" y1="${r1(top)}" x2="${r1(x + width / 2)}" y2="${r1(top - 12)}" stroke="${t.accent}" stroke-width="1.2"/>` +
          sparkle(t, r1(x + width / 2), r1(top - 16), 4, 0.5)
        : '') +
      '</g>';
    roofs.push({ x: x + width / 2, top, height: h, sum: week.sum });
  });

  const months = [];
  calendar.days.forEach((_, index) => {
    const date = new Date(calendar.first + index * DAY);
    if (date.getUTCDate() === 1 || index === 0) months.push({ x: xDay(index), name: dateText(date, { month: 'short' }) });
  });
  if (months.length > 1 && months[1].x - months[0].x < (narrow ? 30 : 38)) months.shift();
  const monthStride = narrow ? 2 : 1;

  const noteSize = narrow ? 11 : 12;
  const noteCandidates = cfg.works
    .filter((item) => isMine(item.repo) && stats.repos?.[item.repo]?.created)
    .map((item) => {
      const index = Math.round((utc(stats.repos[item.repo].created) - calendar.first) / DAY);
      const week = Math.floor(index / 7);
      return {
        text: cfg.milestone.replace('{name}', item.repo.split('/')[1]),
        index,
        week,
        x: xWeek(Math.min(weekBuckets.length - 1, Math.max(0, week))),
      };
    })
    .filter((note) => note.index > 0 && note.index < calendar.days.length - 1)
    .sort((a, b) => a.index - b.index);

  const notes = [];
  const noteStep = narrow ? 16 : 17;
  const noteMinY = narrow ? 58 : 69;
  for (const note of narrow ? [] : noteCandidates) {
    const width = typeWidth(note.text, { size: noteSize, font: 'kai' });
    const labelX = Math.min(W - pad - width / 2 - 2, Math.max(pad + width / 2 + 2, note.x));
    let lane = 0;
    let textY = 0;
    while (lane < 5) {
      const roof = roofs[Math.min(roofs.length - 1, Math.max(0, note.week))];
      textY = roof.top - 11 - lane * noteStep;
      const overlaps = notes.some((other) =>
        Math.abs(other.labelX - labelX) < (other.w + width) / 2 + 9 &&
        Math.abs(other.textY - textY) < noteSize + 5);
      if (textY >= noteMinY && !overlaps) break;
      lane++;
    }
    if (lane >= 5) continue;
    const placed = { ...note, labelX, w: width, textY };
    notes.push(placed);
  }

  const pins = noteCandidates.map((note) => {
    const roof = roofs[Math.min(roofs.length - 1, Math.max(0, note.week))];
    return `<circle class="tw" style="animation-delay:${-r1(note.index / 90)}s" cx="${r1(note.x)}" cy="${r1(roof.top)}" r="2.8" ` +
      `fill="${t.bg}" stroke="${t.accent}" stroke-width="1.5"/>`;
  }).join('');
  const inlineNotes = notes.map((note) => {
    const roof = roofs[Math.min(roofs.length - 1, Math.max(0, note.week))];
    return `<line x1="${r1(note.x)}" y1="${r1(roof.top - 4)}" x2="${r1(note.labelX)}" y2="${r1(note.textY + 4)}" ` +
        `stroke="${t.muted}" stroke-width="1" stroke-dasharray="1 3" opacity="0.8"/>` +
      set(note.labelX, r1(note.textY), note.text, { size: noteSize, font: 'kai', fill: t.sub, anchor: 'middle' });
  }).join('');
  let legendNotes = '';
  if (narrow && noteCandidates.length) {
    let legendX = pad;
    let legendRow = 0;
    for (const note of noteCandidates) {
      const width = typeWidth(note.text, { size: 10.5, font: 'kai' });
      if (legendX > pad && legendX + width > W - pad) {
        legendRow++;
        legendX = pad;
      }
      const y = 58 + legendRow * 15;
      legendNotes += `<circle cx="${r1(legendX + 2)}" cy="${r1(y - 3.4)}" r="1.8" fill="${t.accent}"/>` +
        set(legendX + 8, y, note.text, { size: 10.5, font: 'kai', fill: t.sub });
      legendX += width + 11;
    }
  }
  const noteSvg = pins + inlineNotes + legendNotes;

  const now = roofs.at(-1);
  let puddles = '';
  const puddleRandom = seeded(1226);
  for (let i = 0; i < 8; i++) {
    const width = 24 + puddleRandom() * 68;
    const x = pad + puddleRandom() * Math.max(1, plotW - width);
    puddles += `<rect class="tw" style="animation-delay:${-i * 0.55}s" x="${r1(x)}" y="${base + 7 + i * 3.8}" width="${r1(width)}" height="1.2" ` +
      `rx="0.6" fill="${t.accent}" opacity="${r1(0.3 - i * 0.027)}"/>`;
  }

  const css = motion(
    '@keyframes rise{from{transform:scaleY(.06);opacity:0}to{transform:scaleY(1);opacity:1}}' +
    '.rise{transform-box:fill-box;transform-origin:center bottom;animation:rise .85s cubic-bezier(.2,.7,.2,1) both}' +
    '@keyframes pg{0%{transform:scale(1);opacity:.85}72%,100%{transform:scale(3.2);opacity:0}}' +
    '.pg{transform-box:fill-box;transform-origin:center;animation:pg 2.8s ease-out infinite}' +
    '@keyframes glide{0%{transform:translate(-45px,6px);opacity:0}8%{opacity:.5}88%{opacity:.38}100%{transform:translate(' + (W + 45) + 'px,-20px);opacity:0}}' +
    `.plane{animation:glide 34s linear 2s infinite}` +
    twinkle(0) + breath('se', 0.58, 7) + ENTER,
    '.rise,.pg,.plane,.tw,.se,.in');

  const body = [
    `<style>${css}</style>`,
    `<defs><linearGradient id="cityglow" x1="0" y1="0" x2="0" y2="1">` +
      `${accentStop(t, 0, 0.2)}${accentStop(t, 1, 0)}</linearGradient></defs>`,
    `<rect x="${pad}" y="${base - (narrow ? 92 : 128)}" width="${plotW}" height="${narrow ? 98 : 134}" fill="url(#cityglow)" opacity="0.42"/>`,
    enter(0.1, starField(t, { x0: narrow ? 190 : 430, x1: W - pad - 8, y0: 10, y1: narrow ? 72 : 86, count: narrow ? 8 : 17, seed: 991 })),
    enter(0.2, moon(t, W - pad - 58, narrow ? 25 : 38, narrow ? 9 : 10.5)),
    enter(0.5, farCity),
    city,
    `<rect x="${pad}" y="${base}" width="${plotW}" height="1.6" fill="${t.text}" opacity="0.24"/>`,
    enter(0.8, puddles),
    narrow ? '' : `<g transform="translate(${pad} 65)"><g class="plane" opacity="0.6">` +
      `<path d="M0 0L29 -10L18 7L13 2Z" fill="${t.accent}" opacity="0.75"/>` +
      `<path d="M13 2L29 -10L18 7" fill="none" stroke="${t.bg}" stroke-width="0.8" opacity="0.6"/>` +
      '</g></g>',
    enter(1.1, noteSvg),
    enter(2.0,
      `<circle class="pg" cx="${r1(now.x)}" cy="${r1(now.top - 3)}" r="3.2" fill="none" stroke="${t.accent}" stroke-width="1.3"/>` +
      `<circle cx="${r1(now.x)}" cy="${r1(now.top - 3)}" r="3.2" fill="${t.accent}"/>`),
    enter(0, set(pad + 1, narrow ? 24 : 30, fill(cfg.year.zh), { size: narrow ? 15.5 : 17, font: 'kai', fill: t.sub })),
    enter(0.15, set(pad + 1, narrow ? 43 : 51, fill(cfg.year.en), { size: narrow ? 12.5 : 13, font: 'italic', fill: t.muted })),
    enter(1.5, months
      .filter((month, index) => index % monthStride === 0 && month.x < W - pad - 20)
      .map((month) =>
        `<line x1="${r1(month.x)}" y1="${base + 7}" x2="${r1(month.x)}" y2="${base + 12}" stroke="${t.muted}" stroke-width="1" opacity="0.55"/>` +
        sys(month.x, base + 29, month.name, { size: narrow ? 11 : 12, fill: t.muted, italic: true }),
      ).join('')),
  ];

  return svg(t, W, height, fill(cfg.year.en), body.join(''));
}

// ---------- justified contact sheet of the photographs ----------
function photos(t, mode) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const pad = narrow ? 10 : 0;
  const gap = narrow ? 8 : 10;
  const inner = W - pad * 2;
  const rows = cfg.photos.rows?.[narrow ? 'narrow' : 'wide'] ?? [photoData.map((_, index) => index)];
  let top = 0;
  let seen = 0;
  const frames = [];
  for (const row of rows) {
    const rowH = (inner - gap * (row.length - 1)) /
      row.reduce((sum, index) => sum + photoData[index].w / photoData[index].h, 0);
    let x = pad;
    for (const index of row) {
      const photo = photoData[index];
      const width = (rowH * photo.w) / photo.h;
      const frame = `x="${r1(x)}" y="${r1(top)}" width="${r1(width)}" height="${r1(rowH)}"`;
      frames.push(enter(r1(0.12 * seen++),
        `<clipPath id="ph${index}"><rect ${frame} rx="5"/></clipPath>` +
        `<image href="${photo.uri}" ${frame} preserveAspectRatio="none" clip-path="url(#ph${index})"/>` +
        `<rect ${frame} rx="5" fill="none" stroke="${t.line}" opacity="0.72"/>`));
      x += width + gap;
    }
    top += rowH + gap;
  }
  const bottom = top - gap;
  const capY = Math.round(bottom) + (narrow ? 25 : 28);
  const moreSize = narrow ? 14 : 15.5;
  const moreY = narrow && cfg.photos.more ? capY + 23 : capY;
  const body = [
    `<style>${motion(ENTER, '.in')}</style>`,
    ...frames,
    enter(0.6,
      set(pad, capY, cfg.photos.caption, { size: narrow ? 13.5 : 15, font: 'kai', fill: t.sub, spacing: 1 }) +
      (cfg.photos.more
        ? set(W - pad - 12, moreY, cfg.photos.more, { size: moreSize, font: 'italic', fill: t.accent, anchor: 'end' }) +
          arrow(t, W - pad - 6, moreY - 2, 6)
        : '')),
  ];
  return svg(t, W, moreY + 14,
    photoData.map((photo) => photo.alt).filter(Boolean).join(' · ') || cfg.photos.caption,
    body.join(''));
}

// ---------- colophon: a sleeping pixel cat, the signature, and a last little city ----------
function sleepingCatFrames() {
  const W = 30;
  const H = 13;
  const make = ({ breath = 0, ear = 0, tail = 0 }) => {
    const grid = Array.from({ length: H }, () => Array(W).fill('.'));
    const put = (x, y, ch) => {
      if (x >= 0 && x < W && y >= 0 && y < H) grid[y][x] = ch;
    };
    const disc = (cx, cy, rx, ry, ch) => {
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) put(x, y, ch);
        }
      }
    };
    const tailPath = tail === 0
      ? [[18, 9], [20, 10], [22, 10], [24, 9], [25, 8], [26, 7]]
      : tail === 1
        ? [[18, 9], [20, 10], [22, 10], [24, 10], [26, 9], [27, 8]]
        : [[18, 9], [20, 9], [22, 9], [24, 8], [25, 7], [25, 6]];
    for (const [x, y] of tailPath) {
      put(x, y, 'b');
      put(x, y + 1, 'b');
    }
    disc(12, 8, 8 + breath, 4, 'b');
    disc(8, 6, 4, 3, 'b');
    const earShift = ear ? 1 : 0;
    for (const [x, y] of [[5, 4], [6, 3], [6, 2 - earShift], [10, 4], [11, 3], [11, 2 - earShift]]) put(x, y, 'b');
    put(6, 3 - earShift, 'a');
    put(11, 3 - earShift, 'a');
    put(7, 6, 'd');
    put(8, 6, 'd');
    put(6, 7, 'a');
    return grid.map((row) => row.join(''));
  };
  return [
    { dur: 1500, rows: make({ breath: 0, ear: 0, tail: 0 }) },
    { dur: 900, rows: make({ breath: 0, ear: 1, tail: 1 }) },
    { dur: 1100, rows: make({ breath: 1, ear: 0, tail: 2 }) },
    { dur: 1300, rows: make({ breath: 0, ear: 0, tail: 1 }) },
  ];
}

function footerSkyline(t, W, bandH) {
  const seed = seeded(527);
  const count = W < 500 ? 22 : 34;
  const pitch = (W - 16) / count;
  let out = '';
  for (let i = 0; i < count; i++) {
    const week = weekBuckets[Math.min(weekBuckets.length - 1, Math.floor((i / count) * weekBuckets.length))];
    const ratio = Math.sqrt(week.sum / weekMax);
    const h = 14 + ratio * (bandH - 30);
    const width = Math.max(6, pitch - 2.4);
    const x = 8 + i * pitch + (pitch - width) / 2;
    const top = bandH - 4 - h;
    out += `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(width)}" height="${r1(h)}" fill="${t.line}" opacity="${r1(0.72 + seed() * 0.2)}"/>`;
    const windows = Math.max(1, Math.floor(h / 15));
    for (let row = 0; row < windows; row++) {
      if (seed() > 0.22 + ratio * 0.46) continue;
      out += `<rect x="${r1(x + width / 2 - 1.2)}" y="${r1(top + 6 + row * 10)}" width="2.4" height="2.8" fill="${t.accent}" opacity="${r1(0.4 + ratio * 0.5)}"/>`;
    }
  }
  return `<rect x="0" y="${bandH - 4}" width="${W}" height="4" fill="${t.line}"/>` + out;
}

function footer(t, mode) {
  const narrow = mode === 'narrow';
  const W = narrow ? 420 : 900;
  const catFrames = sleepingCatFrames();
  const catScale = narrow ? 1.85 : 2.45;
  const catW = catFrames[0].rows[0].length * catScale;
  const catH = catFrames[0].rows.length * catScale;
  const top = narrow ? 10 : 14;
  const cat = sprite(
    { b: t.text, a: t.accent, d: t.bg },
    catFrames,
    { x: (W - catW) / 2, y: top, s: catScale, id: 'kat' },
  );
  const sillY = top + catH + 7;
  const quote = cfg.footer.quote || '';
  const quoteY = narrow ? 83 : 112;
  const quoteSize = narrow ? 16.5 : 18;
  const quoteW = quote ? typeWidth(quote, { size: quoteSize, font: 'kai', spacing: 2 }) : 0;
  const signTop = quote ? quoteY + (narrow ? 15 : 19) : (narrow ? 66 : 88);
  const targetSignW = narrow ? 176 : 224;
  const probe = typeWidth(cfg.name, { size: 100, font: 'script' }) || 230;
  const signSize = (targetSignW / probe) * 100;
  const signWidth = typeWidth(cfg.name, { size: signSize, font: 'script' });
  const signBaseY = signTop + signSize * 0.64;
  const signPath = typePath(W / 2, signBaseY, cfg.name, { size: signSize, font: 'script', anchor: 'middle' });
  const sealSize = narrow ? 15 : 17;
  const sealX = W / 2 + signWidth / 2 + 7;
  const sealY = signBaseY - signSize * 0.47;
  const red = '#b9503f';
  const sealGlyphSize = sealSize * 0.68;
  const caption = cfg.footer.caption || '';
  const captionY = signBaseY + (narrow ? 15 : 18);
  const bandY = Math.round(signBaseY + (caption ? (narrow ? 30 : 37) : (narrow ? 18 : 22)));
  const bandH = narrow ? 92 : 114;
  const height = bandY + bandH;

  const css = motion(
    twinkle(0.25) +
    '@keyframes glow{0%,100%{opacity:.42}50%{opacity:.68}}.glow{animation:glow 4.2s ease-in-out infinite}' +
    '@keyframes sig{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.sig{animation:sig 2.2s 1.1s cubic-bezier(.35,.15,.2,1) both}' +
    '@keyframes sl{0%,45%{opacity:0;transform:scale(1.45)}58%,92%{opacity:.95;transform:scale(1)}100%{opacity:.95}}' +
    '.sl{transform-box:fill-box;transform-origin:center;animation:sl 10s cubic-bezier(.2,.9,.3,1) infinite}' +
    ENTER,
    '.tw,.glow,.sig,.sl,.in,.kat,.kat0,.kat1,.kat2,.kat3');

  const daySky = `<circle class="glow" cx="${W / 2}" cy="${bandH - 8}" r="${narrow ? 34 : 45}" fill="${t.accent}" opacity="0.5"/>` +
    `<circle class="glow" cx="${W / 2}" cy="${bandH - 8}" r="${narrow ? 22 : 28}" fill="${t.accent}" opacity="0.42"/>`;
  const nightSky = moon(t, W - (narrow ? 64 : 88), narrow ? 22 : 27, narrow ? 9 : 12) +
    starField(t, { x0: narrow ? 205 : 520, x1: W - 16, y0: 8, y1: narrow ? 45 : 58, count: narrow ? 8 : 18, seed: 51 });

  const body = [
    `<style>${cat.css}${css}</style>`,
    cat.svg,
    `<g class="glow">` +
      `<rect x="${r1(W / 2 - 52)}" y="${sillY}" width="104" height="1.4" rx="0.7" fill="${t.accent}" opacity="0.42"/>` +
      `<rect x="${r1(W / 2 - 31)}" y="${sillY + 6}" width="62" height="1.2" rx="0.6" fill="${t.accent}" opacity="0.28"/>` +
      `<rect x="${r1(W / 2 - 17)}" y="${sillY + 11}" width="34" height="1" rx="0.5" fill="${t.accent}" opacity="0.17"/>` +
      '</g>',
    quote ? enter(0.15,
      `<circle cx="${r1(W / 2 - quoteW / 2 - 15)}" cy="${quoteY - 6}" r="3" fill="${t.accent}" opacity="0.5"/>` +
      `<circle cx="${r1(W / 2 + quoteW / 2 + 12)}" cy="${quoteY - 9}" r="2.3" fill="${t.accent}" opacity="0.5"/>` +
      set(W / 2, quoteY, quote, { size: quoteSize, font: 'kai', fill: t.sub, anchor: 'middle', spacing: 2 })) : '',
    signPath
      ? enter(0.45, `<path fill="${t.text}" d="${signPath.d}"/>`)
      : enter(0.45, set(W / 2, signBaseY, cfg.name, { size: signSize, font: 'script', fill: t.text, anchor: 'middle' })),
    `<path class="sig" pathLength="1" d="M${r1(W / 2 - signWidth * 0.46)} ${r1(signBaseY + 1)}c${r1(signWidth * 0.18)} 8 ${r1(signWidth * 0.35)} -5 ${r1(signWidth * 0.56)} 1s${r1(signWidth * 0.24)} 5 ${r1(signWidth * 0.38)} -1" ` +
      `fill="none" stroke="${t.accent}" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="1 1.2" opacity="0.72"/>`,
    cfg.footer.seal
      ? `<g transform="rotate(-4 ${r1(sealX + sealSize / 2)} ${r1(sealY + sealSize / 2)})"><g class="sl">` +
        `<rect x="${r1(sealX)}" y="${r1(sealY)}" width="${sealSize}" height="${sealSize}" rx="1.6" fill="none" stroke="${red}" stroke-width="1"/>` +
        set(sealX + sealSize / 2, sealY + sealSize / 2 + sealGlyphSize * 0.36, cfg.footer.seal, {
          size: sealGlyphSize, font: 'kai', fill: red, anchor: 'middle',
        }) + '</g></g>'
      : '',
    caption
      ? enter(0.7, set(W / 2 - signWidth * 0.34, captionY, fill(caption), {
          size: narrow ? 8.5 : 9, fill: t.muted, spacing: narrow ? 1 : 1.25,
        }))
      : '',
    `<defs>` +
      `<linearGradient id="fade"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.07" stop-color="#fff"/>` +
      `<stop offset="0.93" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
      `<linearGradient id="lastglow" x1="0" y1="0" x2="0" y2="1">${accentStop(t, 0, 0.19)}${accentStop(t, 1, 0)}</linearGradient>` +
      `<mask id="edge" maskUnits="userSpaceOnUse" x="0" y="${bandY}" width="${W}" height="${bandH}"><rect x="0" y="${bandY}" width="${W}" height="${bandH}" fill="url(#fade)"/></mask></defs>`,
    enter(0.65, `<g mask="url(#edge)">` +
      `<rect x="0" y="${bandY}" width="${W}" height="${bandH}" fill="url(#lastglow)"/>` +
      `<svg x="0" y="${bandY}" width="${W}" height="${bandH}" viewBox="0 0 ${W} ${bandH}" preserveAspectRatio="none">` +
      dayNight(mode, daySky + footerSkyline(t, W, bandH), nightSky + footerSkyline(t, W, bandH)) +
      '</svg></g>'),
  ];
  return svg(t, W, height, `${quote ? `${quote} — ` : ''}${cfg.name}`, body.join(''));
}

// ---------- small linked chips for repositories and contact details ----------
function chip(t, text, { plain = false } = {}) {
  const size = 15;
  const font = plain ? 'kai' : 'italic';
  const textW = typeWidth(text, { size, font });
  const iconW = plain ? 0 : 15;
  const width = Math.ceil(textW + iconW + (plain ? 8 : 25));
  const height = 26;
  const body = (plain ? '' :
      `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${(height - 1) / 2}" fill="none" stroke="${t.line}"/>` +
      `<circle cx="10" cy="13" r="2.2" fill="${t.accent}"/>`) +
    set(plain ? 0 : 18, 17.5, text, { size, font, fill: plain ? t.muted : t.sub });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ` +
    `role="img" aria-label="${esc(text)}"><title>${esc(text)}</title>${body}</svg>\n`;
}

// ---------- write assets ----------
const pinOnly = process.argv.includes('--pin');
const assets = new URL('assets/', root);
if (!pinOnly) {
  await rm(assets, { recursive: true, force: true });
  await mkdir(assets, { recursive: true });
}
let files = 0;
const seen = createHash('sha1');
async function emit(name, draw, which = ['light', 'dark', 'narrow']) {
  for (const mode of which) {
    const file = new URL(`${name}-${mode}.svg`, assets);
    const content = pinOnly ? await readFile(file, 'utf8') : draw(modes[mode], mode);
    if (!pinOnly) await writeFile(file, content);
    seen.update(`${name}-${mode}\n${content}`);
    files++;
  }
}

if (portraitData) await emit('portrait', portrait);
await emit('hero', hero);
await emit('label-works', (t, mode) => label(t, mode, cfg.labels.works.zh, cfg.labels.works.en, 'city'));
for (const [index, item] of cfg.works.entries()) {
  await emit(`work-${slug(item.repo)}`, (t, mode) => work(t, mode, item, index));
}
await emit('label-year', (t, mode) => label(t, mode, cfg.labels.year.zh, cfg.labels.year.en, 'constellation'));
await emit('year', year);
if (photoData.length) {
  await emit('label-photos', (t, mode) => label(t, mode, cfg.labels.photos.zh, cfg.labels.photos.en, 'stars'));
  await emit('photos', photos);
}
await emit('footer', footer);

const themed = ['light', 'dark'];
await emit('chip--more', (t) => chip(t, cfg.labels.more, { plain: true }), themed);
for (const repo of cfg.more || []) await emit(`chip-${slug(repo)}`, (t) => chip(t, repo.split('/')[1]), themed);
await emit('chip--merged', (t) => chip(t, cfg.labels.merged), themed);
if (cfg.contact?.items?.length) {
  await emit('chip--contact', (t) => chip(t, cfg.contact.label || 'contact', { plain: true }), themed);
  for (const [index, item] of cfg.contact.items.entries()) {
    await emit(`chip-contact-${index}`, (t) => chip(t, `${item.service} · ${item.value}`), themed);
  }
}

// ---------- write README.md ----------
const readmePath = new URL('README.md', root);
const before = await readFile(readmePath, 'utf8').catch(() => '');
const digest = seen.digest('hex').slice(0, 16);
let ref = (before.match(/\/([0-9a-f]{40})\/assets\//) || [])[1] || 'main';
let pinnedFor = (before.match(/<!-- images: ([0-9a-f]+) -->/) || [])[1] || '';
if (pinOnly && pinnedFor !== digest) {
  ref = execSync('git rev-parse HEAD', { cwd: fileURLToPath(root), encoding: 'utf8' }).trim();
  pinnedFor = digest;
}

const RAW = `https://raw.githubusercontent.com/${cfg.user}/${cfg.user}/${ref}/assets`;
const GH = 'https://github.com';
const url = (file) => `${RAW}/${file}.svg`;
const pic = (name, alt) =>
  `<picture><source media="(max-width: 600px)" srcset="${url(`${name}-narrow`)}">` +
  `<source media="(prefers-color-scheme: dark)" srcset="${url(`${name}-dark`)}">` +
  `<img src="${url(`${name}-light`)}" alt="${esc(alt)}" width="100%"></picture>`;
const chipPic = (name, alt) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="${url(`${name}-dark`)}">` +
  `<img src="${url(`${name}-light`)}" alt="${esc(alt)}" height="26"></picture>`;
const link = (href, inner) => `<a href="${esc(href)}">${inner}</a>`;
const home = (inner) => (cfg.site?.url ? link(cfg.site.url, inner) : inner);
const mergedAll = `${GH}/search?q=is%3Apr+author%3A${cfg.user}+is%3Amerged+-user%3A${cfg.user}&type=pullrequests`;

const also = cfg.more?.length
  ? [chipPic('chip--more', cfg.labels.more),
      ...cfg.more.map((repo) => link(`${GH}/${repo}`, chipPic(`chip-${slug(repo)}`, repo.split('/')[1]))),
      link(mergedAll, chipPic('chip--merged', cfg.labels.merged))].join('\n  ')
  : '';
const contact = cfg.contact?.items?.length
  ? [chipPic('chip--contact', cfg.contact.label || 'contact'),
      ...cfg.contact.items.map((item, index) => {
        const image = chipPic(`chip-contact-${index}`, `${item.service} · ${item.value}`);
        return item.href ? link(item.href, image) : image;
      })].join('\n  ')
  : '';
const workImages = cfg.works
  .map((item) => `  ${link(`${GH}/${item.repo}`, pic(`work-${slug(item.repo)}`, `${item.repo}: ${item.en || item.zh || ''}`))}`)
  .join('\n');

const readme = `<!-- Generated by scripts/render.mjs from data/config.json. Edit the config, not this file. -->
<!-- images: ${pinnedFor} -->

<p>
  ${portraitData ? `${home(pic('portrait', `${cfg.name} — ${portraitData.alt || flat(cfg.taglineEn)}`))}\n  ` : ''}${home(pic('hero', `${cfg.name} — ${flat(cfg.taglineZh)} ${flat(cfg.taglineEn)} ${cfg.motto.text}${cfg.site ? ` ${cfg.site.label}` : ''}`))}
</p>

<p>
  ${pic('label-works', `${cfg.labels.works.zh} · ${cfg.labels.works.en}`)}
${workImages}
</p>
${also ? `\n<p>\n  ${also}\n</p>\n` : ''}${contact ? `\n<p>\n  ${contact}\n</p>\n` : ''}
<p>
  ${pic('label-year', `${cfg.labels.year.zh} · ${cfg.labels.year.en}`)}
  ${pic('year', fill(cfg.year.en))}
</p>
${photoData.length ? `\n<p>\n  ${pic('label-photos', `${cfg.labels.photos.zh} · ${cfg.labels.photos.en}`)}\n  ${link(cfg.photos.url || cfg.site?.url, pic('photos', photoData.map((photo) => photo.alt).filter(Boolean).join(' · ') || cfg.photos.caption))}\n</p>\n` : ''}<p>
  ${home(pic('footer', `${cfg.footer.quote ? `${cfg.footer.quote} — ` : ''}${cfg.name}`))}
</p>
`;
await writeFile(readmePath, readme);
console.log(pinOnly
  ? `README ${readme === before ? 'already points at the current images' : `now points at ${ref.slice(0, 7)}`}`
  : `rendered ${files} SVGs and README.md · ${asleep ? 'asleep' : 'awake'}, moon ${Math.round(moonPhase * 100)}%`);
