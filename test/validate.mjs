// Structural validation for the shipped page (no DOM needed).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

let bad = 0;
const check = (cond, label, detail) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { bad++; console.log(`  FAIL  ${label}${detail ? `  <-- ${detail}` : ''}`); }
};

console.log('\nJSON-LD');
const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
check(blocks.length === 3, '3 JSON-LD blocks', String(blocks.length));
blocks.forEach((b, i) => {
  try {
    const o = JSON.parse(b);
    check(true, `block ${i + 1} parses (${o['@type']}${o.mainEntity ? `, ${o.mainEntity.length} Q` : ''})`);
  } catch (e) {
    check(false, `block ${i + 1} parses`, e.message);
  }
});
const faq = JSON.parse(blocks[2]);
const visibleFaq = [...html.matchAll(/<details><summary>(.*?)<\/summary>/g)].map((m) => m[1]);
check(faq.mainEntity.length === visibleFaq.length,
  `FAQ count matches visible <details> (${visibleFaq.length})`,
  `JSON-LD ${faq.mainEntity.length} vs visible ${visibleFaq.length}`);
for (const q of faq.mainEntity) {
  check(visibleFaq.includes(q.name), `JSON-LD question has visible counterpart: ${q.name}`);
}

console.log('\nMeta / SEO');
for (const [re, label] of [
  [/<title>[^<]{10,}<\/title>/, 'title present'],
  [/<meta name="description" content="[^"]{80,}"/, 'description present'],
  [/<link rel="canonical" href="https:\/\//, 'canonical absolute URL'],
  [/<meta property="og:image" content="https:\/\/[^"]+og\.png"/, 'og:image absolute URL'],
  [/<meta name="twitter:card" content="summary_large_image">/, 'twitter card'],
  [/<html lang="ja">/, 'lang=ja'],
]) check(re.test(html), label);

// The title was updated once without the OG/Twitter copies, which kept stale
// phrasing in social cards and in crawler-facing previews.
const pageTitle = html.match(/<title>(.*?)<\/title>/)[1];
const ogTitle = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] || '';
const twTitle = html.match(/<meta name="twitter:title" content="([^"]*)"/)?.[1] || '';
const ogDesc = html.match(/<meta property="og:description" content="([^"]*)"/)?.[1] || '';
const twDesc = html.match(/<meta name="twitter:description" content="([^"]*)"/)?.[1] || '';
const head = (s) => s.split('｜')[0];
check(ogTitle && head(ogTitle) === head(pageTitle), 'og:title shares the title headline', ogTitle);
check(twTitle && head(twTitle).startsWith('字幕の自動改行ツール'), 'twitter:title carries the primary keyword', twTitle);
check(ogDesc.length >= 60, 'og:description is descriptive enough', String(ogDesc.length));
check(twDesc.length >= 30, 'twitter:description is descriptive enough', String(twDesc.length));
check(!/20字・2行・禁則処理に自動対応/.test(html), 'no stale pre-rename phrasing left in meta tags');

console.log('\nMarkup balance');
for (const tag of ['details', 'table', 'tbody', 'thead', 'div', 'main', 'textarea', 'select']) {
  const open = (html.match(new RegExp(`<${tag}[\\s>]`, 'g')) || []).length;
  const close = (html.match(new RegExp(`</${tag}>`, 'g')) || []).length;
  check(open === close, `<${tag}> balanced (${open}/${close})`, `${open} open vs ${close} close`);
}

console.log('\nScript -> DOM wiring');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const ids = [...new Set([...script.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
const missing = ids.filter((id) => !new RegExp(`id="${id}"`).test(html));
check(ids.length > 10, `script references ${ids.length} element ids`);
check(missing.length === 0, 'every referenced id exists in the markup', missing.join(', '));
check(!/getElementById\('[^']+'\)/.test(script), 'script uses the $ helper only (single lookup path)');

console.log('\nContent guards');
check(/2026年11月時点/.test(html), 'competitor claim carries a date');
const stray = html.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || [];
check(stray.length === 0, 'no unexpected control chars', JSON.stringify(stray.slice(0, 5)));

console.log('\nDomain consistency');
const canon = html.match(/<link rel="canonical" href="https:\/\/([^/"]+)\//);
check(!!canon, 'canonical carries an absolute URL');
const host = canon && canon[1];
// third-party hosts that are allowed to appear (analytics, schema.org vocab, repo link)
const ALLOW_HOSTS = new Set(['schema.org', 'cloud.umami.is', 'github.com']);
const hosts = [...new Set([...html.matchAll(/https:\/\/([^/"'\s<)]+)/g)].map((m) => m[1]))];
const foreign = hosts.filter((h) => h !== host && !ALLOW_HOSTS.has(h));
check(foreign.length === 0, `only ${host} + allowlisted third parties in index.html`, foreign.join(', '));

const umami = html.match(/<script[^>]*cloud\.umami\.is\/script\.js[^>]*>/);
check(!!umami, 'umami analytics script present');
check(umami && /data-website-id="[0-9a-f-]{36}"/.test(umami[0]), 'umami script carries a website id');
check(!/localhost\.cc|example\.com|your-domain|subwrap\.localhost/i.test(html), 'no placeholder domain left');
check(html.includes(`<meta property="og:image" content="https://${host}/og.png"`), 'og:image uses the same host');
check(html.includes(`"url":"https://${host}/"`), 'JSON-LD WebApplication url uses the same host');

const robots = readFileSync(join(here, '..', 'robots.txt'), 'utf8');
const sitemap = readFileSync(join(here, '..', 'sitemap.xml'), 'utf8');
check(robots.includes(`https://${host}/sitemap.xml`), 'robots.txt Sitemap points at the same host');
check(sitemap.includes(`<loc>https://${host}/</loc>`), 'sitemap.xml <loc> uses the same host');
check(!/localhost\.cc/i.test(robots + sitemap), 'no placeholder domain in robots/sitemap');

// Crawlers parse the first line literally: a UTF-8 BOM in front of "User-agent"
// makes it an unknown directive, and the Sitemap line may be ignored.
console.log('\nCrawler files');
for (const f of ['robots.txt', 'sitemap.xml', 'index.html']) {
  const b = readFileSync(join(here, '..', f));
  check(!(b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF), `${f} has no UTF-8 BOM`);
}
check(robots.startsWith('User-agent:'), 'robots.txt starts with User-agent');
check(/^Sitemap:\s+https:\/\/\S+$/m.test(robots), 'robots.txt has a Sitemap line');

console.log('\nPages');
const PAGES = [
  { file: 'index.html', url: `https://${host}/` },
  { file: 'articles/subtitle-linebreak-implementation/index.html', url: `https://${host}/articles/subtitle-linebreak-implementation/` },
];
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const pageHtml = {};
for (const p of PAGES) {
  const abs = join(here, '..', p.file);
  const text = readFileSync(abs, 'utf8');
  pageHtml[p.file] = text;
  const bytes = readFileSync(abs);
  check(!(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF), `${p.file}: no BOM`);
  check(text.includes(`<link rel="canonical" href="${p.url}">`), `${p.file}: canonical is ${p.url}`);
  check(text.includes(`<title>`), `${p.file}: has a title`);
  check(locs.includes(p.url), `sitemap lists ${p.url}`);
  const blocks = [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  let parsed = 0;
  for (const b of blocks) { try { JSON.parse(b[1]); parsed++; } catch { /* counted below */ } }
  check(blocks.length > 0 && parsed === blocks.length, `${p.file}: all ${blocks.length} JSON-LD blocks parse`);
}
check(Object.keys(pageHtml).length === locs.length, 'sitemap URL count matches page count', `${locs.length} vs ${PAGES.length}`);
check(pageHtml['index.html'].includes('href="/articles/subtitle-linebreak-implementation/"'), 'home page links to the article');
check(pageHtml['articles/subtitle-linebreak-implementation/index.html'].includes('href="/"'), 'article links back to the tool');

console.log(`\n${'-'.repeat(52)}`);
if (bad) { console.log(`RESULT: FAILED (${bad})`); process.exit(1); }
console.log('RESULT: OK');
