// Keeps data/glyphs.json current: outlines for every character the page sets in its own fonts
// (Spectral regular + italic for Latin, LXGW WenKai for Chinese, Mrs Saint Delafield for the
// signature). The fonts are downloaded into .cache/ only when a needed character is missing.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const GF = 'https://raw.githubusercontent.com/google/fonts/main/ofl';
const FONTS = {
  latin: { file: 'Spectral-Regular.ttf', url: `${GF}/spectral/Spectral-Regular.ttf` },
  italic: { file: 'Spectral-Italic.ttf', url: `${GF}/spectral/Spectral-Italic.ttf` },
  kai: { file: 'LXGWWenKai-Regular.ttf', url: 'https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/LXGWWenKai-Regular.ttf' },
  script: { file: 'MrsSaintDelafield-Regular.ttf', url: `${GF}/mrssaintdelafield/MrsSaintDelafield-Regular.ttf` },
};

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const PUNCTUATION = '·—–…‘’“”©';
const CHINESE_PUNCTUATION = '，。；：、！？（）《》「」『』～';
const config = await readFile(new URL('data/config.json', root), 'utf8');
const fromConfig = [...new Set([...config].filter((ch) => ch.codePointAt(0) > 0x7f))].join('');
const wanted = {
  latin: ASCII + PUNCTUATION,
  italic: ASCII + PUNCTUATION,
  script: ASCII + PUNCTUATION,
  kai: ASCII + PUNCTUATION + CHINESE_PUNCTUATION + fromConfig,
};

const cachePath = new URL('data/glyphs.json', root);
const cache = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, 'utf8')) : {};
const missing = Object.fromEntries(Object.entries(wanted).map(([name, chars]) => {
  const have = cache[name]?.source === FONTS[name].url ? cache[name].glyphs : {};
  return [name, [...new Set(chars)].filter((ch) => !(ch in have) && !cache[name]?.absent?.includes(ch))];
}));
if (Object.values(missing).every((list) => !list.length)) {
  console.log('glyphs: up to date');
  process.exit(0);
}

const { default: opentype } = await import('opentype.js');
const fontDir = new URL('.cache/fonts/', root);
await mkdir(fontDir, { recursive: true });
for (const [name, { file, url }] of Object.entries(FONTS)) {
  if (!missing[name].length) continue;
  const path = new URL(file, fontDir);
  if (!existsSync(path)) {
    console.log(`glyphs: downloading ${file}`);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
    await writeFile(path, Buffer.from(await r.arrayBuffer()));
  }
  const data = await readFile(path);
  const font = opentype.parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  if (cache[name]?.source !== url) cache[name] = { source: url, upm: font.unitsPerEm, glyphs: {}, absent: [] };
  for (const ch of missing[name]) {
    const glyph = font.charToGlyph(ch);
    if (!glyph || glyph.index === 0) { cache[name].absent.push(ch); continue; }
    const d = glyph.getPath(0, 0, font.unitsPerEm).commands.map((c) => {
      const n = (v) => Math.round(v);
      if (c.type === 'M' || c.type === 'L') return `${c.type}${n(c.x)} ${n(c.y)}`;
      if (c.type === 'Q') return `Q${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`;
      if (c.type === 'C') return `C${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`;
      return 'Z';
    }).join('');
    cache[name].glyphs[ch] = [Math.round(glyph.advanceWidth), d];
  }
  console.log(`glyphs: ${name} +${missing[name].length - cache[name].absent.filter((ch) => missing[name].includes(ch)).length}`);
}

const lines = Object.entries(cache).map(([name, font]) => {
  const glyphs = Object.entries(font.glyphs).sort(([a], [b]) => a.codePointAt(0) - b.codePointAt(0))
    .map(([ch, value]) => `   ${JSON.stringify(ch)}: ${JSON.stringify(value)}`).join(',\n');
  return ` ${JSON.stringify(name)}: {\n  "source": ${JSON.stringify(font.source)},\n  "upm": ${font.upm},\n  "absent": ${JSON.stringify(font.absent)},\n  "glyphs": {\n${glyphs}\n  }\n }`;
});
await writeFile(cachePath, `{\n${lines.join(',\n')}\n}\n`);
