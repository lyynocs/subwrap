// Regression suite for SubWrap index.html
// Runs the inline module script in a stubbed DOM and checks the invariants
// registered in HANDOFF section 5 (verified behaviour).
//
// Usage: node test/regress.mjs
// Exit code 0 = all pass, 1 = at least one failure.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(here, '..', 'index.html');
const html = readFileSync(htmlPath, 'utf8');

const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!m) {
  console.error('FATAL: inline module script not found in index.html');
  process.exit(1);
}
const code = m[1];

/* ---------- stubbed DOM ---------- */
const els = new Map();
function mkEl(id) {
  const el = {
    id,
    value: '',
    style: {},
    textContent: '',
    innerHTML: '',
    onclick: null,
    checked: false,
    children: [],
    listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    querySelector() { return mkEl(id + ':child'); },
    scrollIntoView() {},
    click() {},
  };
  els.set(id, el);
  return el;
}
for (const id of ['in', 'out', 'maxChars', 'maxLines', 'split', 'run', 'copy', 'dl', 'stats', 'warn',
                  'drop', 'files', 'pick', 'batchSummary', 'batchWrap', 'batchTable', 'batchActions',
                  'zipBtn', 'clearBtn', 'outFmt', 'keepSpeaker', 'glossary', 'qaBox', 'qaCount', 'qaList']) {
  const el = mkEl(id);
  // In a real DOM textContent and innerHTML are two views of the same children,
  // so tests must not be able to read a stale value from the other one.
  let text = '';
  let html = '';
  Object.defineProperty(el, 'textContent', {
    get: () => text,
    set: (v) => { text = String(v); html = String(v); el.children.length = 0; },
  });
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (v) => { html = String(v); text = String(v); el.children.length = 0; },
  });
}
els.get('maxChars').value = '20';
els.get('maxLines').value = '2';
els.get('split').value = 'cue';
els.get('outFmt').value = 'auto';
els.get('glossary').value = '';
els.get('keepSpeaker').checked = false;
els.get('maxChars').value = '20';
els.get('maxLines').value = '2';
els.get('split').value = 'cue';

const createdEls = [];
const createdBlobs = [];
const win = {};
const sandbox = {
  window: win,
  document: {
    getElementById: (id) => els.get(id) || mkEl(id),
    createElement: (tag) => {
      const el = mkEl('created:' + Math.random());
      el.tag = tag;
      createdEls.push(el);
      return el;
    },
  },
  navigator: { clipboard: { writeText: async () => {} } },
  Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; createdBlobs.push(this); } },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
  setTimeout: (fn, ms) => 0,
  clearTimeout: () => {},
  TextEncoder,
  TextDecoder,
  console,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const exposed = `${code}\nglobalThis.__api = { wrapCue, detect, parseSrt, parseVtt, parseAss, buildSrt, buildVtt, buildAss, run, processText, buildZip, crc32, wrappedName, parseGlossary, applyGlossary, splitSpeaker, qaCheck, toMs, srtTime, assTime, readOptions, clampChars, clampLines, handleFiles, downloadZip, getBatch: () => batch };`;
vm.runInContext(exposed, sandbox, { filename: 'index.inline.js' });
const api = sandbox.__api;

/* ---------- tiny assert helpers ---------- */
let failures = 0;
let passes = 0;
function ok(cond, label, detail) {
  if (cond) { passes++; console.log(`  PASS  ${label}`); }
  else { failures++; console.log(`  FAIL  ${label}${detail ? `  <-- ${detail}` : ''}`); }
}
function eq(actual, expected, label) {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  ok(same, label, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const NG_HEAD = '、。，．！？!?）)」』】〕〉》］｝ー…‥ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ';

// Run the full pipeline the way the UI does: set inputs, call run(), read output.
function runThrough(input, { maxChars = 20, maxLines = 2, mode = 'cue', outFmt = 'auto', keepSpeaker = false, glossary = '' } = {}) {
  els.get('in').value = input;
  els.get('maxChars').value = String(maxChars);
  els.get('maxLines').value = String(maxLines);
  els.get('split').value = mode;
  els.get('outFmt').value = outFmt;
  els.get('keepSpeaker').checked = keepSpeaker;
  els.get('glossary').value = glossary;
  api.run();
  return {
    out: els.get('out').value,
    stats: els.get('stats').innerHTML,
    warn: els.get('warn').textContent,
    fmt: win.__lastFmt,
    qaVisible: els.get('qaBox').style.display,
    qaCount: els.get('qaCount').textContent,
    qaRows: els.get('qaList').children.length,
  };
}

/* ---------- cases ---------- */

console.log('\n[1] long SRT cue: split into multiple cues, time apportioned, contiguous');
{
  // 63 chars, no punctuation -> 4 lines of <=20 chars -> 2 cues of 2 lines
  const text = '今日はとてもいい天気ですねそれではみんなで一緒に近くの公園まで散歩でも行きましょうか';
  const srt = `1\n00:00:01,000 --> 00:00:06,000\n${text}`;
  const r = runThrough(srt);
  const cues = api.parseSrt(r.out);
  ok(r.fmt === 'srt', 'format detected as srt', r.fmt);
  ok(cues.length === 2, 'split into 2 cues', `got ${cues.length}`);
  ok(cues[0].start === 1000, 'first cue keeps original start (1.000)', cues[0]?.start);
  ok(cues[cues.length - 1].end === 6000, 'last cue keeps original end (6.000)', cues[cues.length - 1]?.end);
  for (let i = 1; i < cues.length; i++) {
    ok(cues[i].start === cues[i - 1].end, `cue ${i} starts where cue ${i - 1} ends`, `${cues[i - 1].end} -> ${cues[i].start}`);
  }
  for (const c of cues) {
    const lines = c.text.split('\n');
    ok(lines.length <= 2, `cue has <= 2 lines`, `got ${lines.length}`);
    for (const l of lines) ok([...l].length <= 20, `line <= 20 chars`, `"${l}" = ${[...l].length}`);
  }
}

console.log('\n[2] ASS: header preserved verbatim, inline tags removed, still ASS');
{
  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour',
    'Style: Default,Noto Sans JP,48,&H00FFFFFF',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,30,,{\\pos(960,540)}今日はいい天気ですね、散歩でも行きましょうか。',
  ].join('\n');
  const r = runThrough(ass);
  ok(r.fmt === 'ass', 'format detected as ass', r.fmt);
  const out = r.out;
  ok(out.startsWith('[Script Info]'), 'output starts with [Script Info]');
  for (const h of ['ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080',
                   'Style: Default,Noto Sans JP,48,&H00FFFFFF',
                   'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']) {
    ok(out.includes(h), `header line preserved: ${h.slice(0, 32)}...`);
  }
  ok(!/\\pos/.test(out), 'inline {\\pos} tag removed', out.match(/\{[^}]*\}/)?.[0]);
  ok(/^Dialogue: /m.test(out), 'output contains Dialogue rows');
  ok(/Dialogue: 0,0:00:01\.00,0:00:04\.00,Default,,0,0,30,/.test(out),
     'Layer/MarginV preserved on Dialogue row', out.split('\n').find((l) => l.startsWith('Dialogue:')));
  const cues = api.parseAss(out).cues;
  ok(cues.length >= 1, 'output re-parses as ASS', `got ${cues.length}`);
  eq(cues[0].start, 1000, 'start time preserved');
}

console.log('\n[3] VTT: WEBVTT header, dot milliseconds');
{
  const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n今日はいい天気ですね、散歩でも行きましょう。';
  const r = runThrough(vtt);
  ok(r.fmt === 'vtt', 'format detected as vtt', r.fmt);
  ok(r.out.startsWith('WEBVTT'), 'output starts with WEBVTT', r.out.slice(0, 20));
  ok(!/,\d{3}/.test(r.out), 'no comma milliseconds in VTT output');
  ok(/00:00:01\.000 --> /.test(r.out), 'time uses dots', r.out.split('\n').find((l) => l.includes('-->')));
}

console.log('\n[4] latin words / digits are not broken mid-token');
{
  const text = 'PlayStation 5 で 2026年 の新作を遊ぼうと思います、本当に楽しみですね';
  const r = runThrough(`1\n00:00:01,000 --> 00:00:08,000\n${text}`);
  const cues = api.parseSrt(r.out);
  const allLines = cues.flatMap((c) => c.text.split('\n'));
  ok(!allLines.some((l) => /PlayStation\s*$/.test(l)), 'does not cut right after "PlayStation"');
  // hard check: every token that appears in source appears intact in some line
  for (const tok of ['PlayStation 5', '2026年']) {
    const intact = allLines.some((l) => l.includes(tok));
    ok(intact, `token intact: ${tok}`, allLines.join(' | '));
  }
}

console.log('\n[5] punctuation-free long sentence: hard wrap at maxChars');
{
  const text = 'あ'.repeat(45);
  const r = runThrough(`1\n00:00:01,000 --> 00:00:09,000\n${text}`);
  const cues = api.parseSrt(r.out);
  ok(cues.length === 2, '2 cues for 45 chars (2 lines each)', `got ${cues.length}`);
  const lines = cues.flatMap((c) => c.text.split('\n'));
  eq(lines.map((l) => l.length), [20, 20, 5], 'line lengths 20/20/5');
}

console.log('\n[6] kinsoku: no forbidden char at line head');
{
  const samples = [
    'それはいい考えですね。でも、今日はちょっと難しいかもしれないです、また明日にしましょう。',
    '「ちょっと待ってください」と言われましたが、私はもう行かなければなりませんでした。',
    '値段は1,200円です！安いですね、買いましょうか？',
  ];
  for (const s of samples) {
    const r = runThrough(`1\n00:00:01,000 --> 00:00:09,000\n${s}`);
    const cues = api.parseSrt(r.out);
    const lines = cues.flatMap((c) => c.text.split('\n'));
    const bad = lines.find((l) => NG_HEAD.includes(l[0]));
    ok(!bad, `no forbidden head char in: ${s.slice(0, 12)}...`, bad && `line starts with "${bad[0]}"`);
  }
}

console.log('\n[7] plain text mode still works');
{
  // run an SRT first so a stale format would be visible
  runThrough('1\n00:00:01,000 --> 00:00:04,000\nテスト。');
  const r = runThrough('今日はいい天気ですね、散歩でも行きましょうか。');
  ok(r.fmt === 'text', 'detected as plain text (not stale from previous SRT)', r.fmt);
  ok(r.out.split('\n').filter(Boolean).length >= 1, 'produces output lines');
}

console.log('\n[8] empty input is handled');
{
  const r = runThrough('');
  ok(r.out === '', 'empty in -> empty out');
}

console.log('\n[9] processText: shared core returns counts used by UI and batch');
{
  const srt = [
    ['1', '00:00:01,000 --> 00:00:03,000', '短い字幕。'],
    ['2', '00:00:03,500 --> 00:00:09,000', 'これはとても長い字幕で、二行に収まらないので自動で分割されるはずです。しかも表示時間も按分されます。'],
    ['3', '00:00:10,000 --> 00:00:12,000', '最後の字幕。'],
  ].map(b => b.join('\n')).join('\n\n');
  const r = api.processText(srt, { maxChars: 20, maxLines: 2, mode: 'cue' });
  ok(r.parsed === true, 'parsed');
  eq(r.cueIn, 3, 'cueIn = 3');
  ok(r.cueOut > r.cueIn, 'cueOut > cueIn after splitting', String(r.cueOut));
  eq(r.fmt, 'srt', 'fmt');
  const again = api.processText(srt, { maxChars: 20, maxLines: 2, mode: 'keep' });
  eq(again.cueOut, 3, 'keep mode does not add cues');
  ok(again.warning.length > 0, 'keep mode warns');
  const empty = api.processText('   ', { maxChars: 20, maxLines: 2, mode: 'cue' });
  eq(empty.parsed, false, 'whitespace-only is not parsed as subtitles');
  eq(api.wrappedName('ep01.srt', 'srt'), 'ep01_wrapped.srt', 'output name keeps base');
  eq(api.wrappedName('ep02.ass', 'ass'), 'ep02_wrapped.ass', 'output name keeps ass base');
}

console.log('\n[10] buildZip: valid archive, exact contents');
{
  const entries = [
    { name: 'ep01_wrapped.srt', text: '1\n00:00:01,000 --> 00:00:02,000\nテスト\n' },
    { name: 'ep02_wrapped.ass', text: '[Script Info]\nScriptType: v4.00+\n' },
  ];
  const zip = api.buildZip(entries);
  ok(ArrayBuffer.isView(zip) && zip.byteLength === zip.length, 'returns a typed byte array (cross-realm safe check)');
  ok(zip.length > 100, 'non-trivial size', String(zip.length));
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  eq(dv.getUint32(0, true), 0x04034b50, 'starts with local file header signature');
  const eocdAt = zip.length - 22;
  eq(dv.getUint32(eocdAt, true), 0x06054b50, 'ends with EOCD signature');
  eq(dv.getUint16(eocdAt + 10, true), 2, 'EOCD says 2 entries');
  const utf8 = Buffer.from(zip).toString('utf8');
  ok(utf8.includes('ep01_wrapped.srt'), 'entry 1 name present');
  ok(utf8.includes('ep02_wrapped.ass'), 'entry 2 name present');
  ok(utf8.includes('テスト'), 'entry 1 text present');
  writeFileSync(join(here, 'out.zip'), Buffer.from(zip));
  console.log('        wrote test/out.zip for external extraction check');
}

console.log('\n[11] format conversion: SRT -> ASS and ASS -> SRT');
{
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nこんにちは、いい天気ですね。';
  const toAss = runThrough(srt, { outFmt: 'ass' });
  ok(toAss.out.startsWith('[Script Info]'), 'SRT -> ASS emits Script Info header');
  ok(/^Dialogue: /m.test(toAss.out), 'SRT -> ASS emits Dialogue rows');
  ok(toAss.out.includes('0:00:01.00'), 'ASS timecode is H:MM:SS.cc (hours not padded)', toAss.out.split('\n').find(l => l.startsWith('Dialogue:')));
  eq(toAss.fmt, 'ass', 'download ext follows output format');

  const ass = [
    '[Script Info]', 'ScriptType: v4.00+', '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,30,,こんにちは、いい天気ですね。',
  ].join('\n');
  const toSrt = runThrough(ass, { outFmt: 'srt' });
  ok(/^\d+\n\d\d:\d\d:\d\d,\d\d\d --> /m.test(toSrt.out), 'ASS -> SRT emits numbered cues with commas');
  ok(!/\[Script Info\]/.test(toSrt.out), 'ASS -> SRT drops the ASS header');
  eq(toSrt.fmt, 'srt', 'download ext follows SRT');

  const vttIn = runThrough('WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nこんにちは。', { outFmt: 'srt' });
  ok(/00:00:01,000 --> /.test(vttIn.out), 'VTT -> SRT uses comma timecodes');
}

console.log('\n[12] glossary: replacement, long-first ordering, comments');
{
  eq(api.parseGlossary('# コメント\nサーバー => サーバ\n\nヴ => v').length, 2, 'parses 2 rules, skips comments/blanks');
  const rules = api.parseGlossary('サーバ => X\nサーバー => Y');
  eq(api.applyGlossary('サーバーとサーバ', rules), 'YとX', 'longer source replaced first (no partial clash)');
  const r = runThrough('1\n00:00:01,000 --> 00:00:04,000\nサーバーを再起動してください。', { glossary: 'サーバー => サーバ' });
  ok(r.out.includes('サーバを再起動'), 'glossary applied to cue text', r.out.split('\n').pop());
  const arrow = runThrough('1\n00:00:01,000 --> 00:00:04,000\nコンピューター', { glossary: 'コンピューター → コンピュータ' });
  ok(arrow.out.includes('コンピュータ'), 'arrow form works');
}

console.log('\n[13] speaker label: separated to first line, not counted in width');
{
  const src = '1\n00:00:01,000 --> 00:00:06,000\n太郎：こんにちは、今日はいい天気ですね、散歩でも行きましょうか。';
  const on = runThrough(src, { keepSpeaker: true });
  const cues = api.parseSrt(on.out);
  const lines = cues[0].text.split('\n');
  eq(lines[0], '太郎', 'label becomes its own first line');
  for (const l of lines.slice(1)) ok(l.length <= 20, `body line <= 20 chars`, l);
  ok(!lines.slice(1).some(l => l.startsWith('太郎')), 'label not repeated on body lines');

  const off = runThrough(src, { keepSpeaker: false });
  ok(api.parseSrt(off.out)[0].text.split('\n')[0].startsWith('太郎：'),
     'without the option the label stays inline');
  const noColon = api.splitSpeaker('普通の文です', true);
  eq(noColon.speaker, '', 'text without a label is untouched');
  eq(api.splitSpeaker('01:00 に会議があります', true).speaker, '', 'time-like "01:00" is not treated as a name');
  eq(api.splitSpeaker('太郎：', true).speaker, '', 'label with empty body is left alone');
}

console.log('\n[14] QA report: speed, duration, line length, duplicate, kinsoku');
{
  const fast = [
    ['1', '00:00:01,000 --> 00:00:02,000', 'あ'.repeat(20)],          // 20 chars in 1s => 20 cps
    ['2', '00:00:05,000 --> 00:00:05,300', '短い。'],                   // 0.3s => too short
    ['3', '00:00:08,000 --> 00:00:20,000', '長い表示。'],                // 12s => too long
    ['4', '00:00:21,000 --> 00:00:23,000', '長い表示。'],                // duplicate of previous
  ].map(b => b.join('\n')).join('\n\n');
  const r = runThrough(fast, { maxChars: 20 });
  const types = (r.qaCount || '') + '';
  ok(r.qaVisible === 'block', 'QA box shown when issues exist', String(r.qaVisible));
  ok(/速い/.test(r.stats) === false, 'stats carry a count, not the type names');
  const issues = api.qaCheck(api.parseSrt(r.out).map(c => ({ ...c, lines: c.text.split('\n') })), 20);
  const kinds = new Set(issues.map(i => i.type));
  ok(kinds.has('速い'), 'flags fast cue (20 chars / 1s)', [...kinds].join(','));
  ok(kinds.has('表示時間が短い'), 'flags 0.3s cue', [...kinds].join(','));
  ok(kinds.has('表示時間が長い'), 'flags 12s cue', [...kinds].join(','));
  ok(kinds.has('重複'), 'flags duplicate cue', [...kinds].join(','));
  ok(r.qaRows > 0, 'QA rows rendered', String(r.qaRows));

  const clean = runThrough('1\n00:00:01,000 --> 00:00:04,000\nこんにちは。', { maxChars: 20 });
  ok(clean.qaVisible === 'none', 'no QA box for a clean file', String(clean.qaVisible));
  ok(/指摘なし/.test(clean.stats), 'stats say no issues for clean file');
}

console.log('\n[15] run(): options are read from the panel, stats reflect output format');
{
  const r = runThrough('1\n00:00:01,000 --> 00:00:04,000\nサーバーを確認。', { outFmt: 'vtt', glossary: 'サーバー => サーバ' });
  ok(r.out.startsWith('WEBVTT'), 'VTT requested from panel');
  ok(r.out.includes('サーバを確認'), 'glossary applied through run()');
  ok(/SRT → <b>VTT<\/b>/.test(r.stats), 'stats show the conversion', r.stats);
  eq(r.fmt, 'vtt', '__lastFmt is the output format');
}

console.log('\n[16] timecode: parse fractional seconds/centiseconds, format back');
{
  eq(api.toMs('00:00:01,000'), 1000, 'SRT comma milliseconds');
  eq(api.toMs('0:00:01.50'), 1500, 'ASS centiseconds scale to milliseconds');
  eq(api.toMs('1:02:03,004'), 3723004, 'hours are honoured');
  eq(api.toMs('01.5'), 1500, 'bare seconds with fraction');
  eq(api.toMs('01:00'), null, 'time without fraction is rejected');
  eq(api.toMs('abc'), null, 'garbage is rejected');
  eq(api.srtTime(3723004), '01:02:03,004', 'SRT time formatting');
  eq(api.srtTime(1000), '00:00:01,000', 'SRT pads milliseconds');
  eq(api.assTime(3723004), '1:02:03.00', 'ASS time formatting (hours unpadded)');
  eq(api.assTime(1500), '0:00:01.50', 'ASS keeps centiseconds');
  eq(api.assTime(929995), '0:15:30.00', 'centiseconds carry into the next second, not .100');
}

console.log('\n[17] detect + parsers: malformed/odd inputs');
{
  eq(api.detect('[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,テスト'), 'ass',
     'Dialogue-only input is ASS');
  eq(api.detect('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nテスト'), 'vtt', 'WEBVTT header');
  eq(api.detect('ただのテキスト --> です'), 'text', 'arrow without a timecode is plain text');

  const crlf = '1\r\n00:00:01,000 --> 00:00:04,000\r\n一行目\r\n二行目\r\n';
  const c1 = api.parseSrt(crlf);
  eq(c1.length, 1, 'CRLF SRT parses one cue');
  eq(c1[0].start, 1000, 'CRLF start');
  eq(c1[0].text, '一行目\n二行目', 'multi-line cue text preserved');

  const skip = api.parseSrt('番号だけ\n\n2\n00:00:01,000 --> 00:00:02,000\n本文');
  eq(skip.length, 1, 'blocks without a timecode are skipped');
  eq(skip[0].text, '本文', 'remaining cue survives');

  const vtt = 'WEBVTT\n\nNOTE メモ\n\ncue-1\n00:00:01.000 --> 00:00:04.000 align:start position:10%\n本文です';
  const pv = api.parseVtt(vtt);
  eq(pv.length, 1, 'NOTE and cue id are not cues');
  eq(pv[0].start, 1000, 'VTT start');
  eq(pv[0].end, 4000, 'VTT end ignores cue settings');
  eq(pv[0].text, '本文です', 'VTT text');

  const vttH = api.parseVtt('WEBVTT\n\n01:00:01.000 --> 01:00:04.500\n本文');
  eq(vttH[0].start, 3601000, 'VTT hour timestamps');
  eq(vttH[0].end, 3604500, 'VTT hour end');
}

console.log('\n[18] ASS: field order, commas in text, tags, \\N, extra sections');
{
  const ass = [
    '[Script Info]', 'Title: テスト', '',
    '[Events]',
    'Format: Start, End, Style, Text, Layer',
    'Dialogue: 0:00:01.00,0:00:03.50,Default,こんにちは,2',
    '[Fonts]', 'fontname: x',
  ].join('\n');
  const p = api.parseAss(ass);
  eq(p.cues.length, 1, 'custom Format order parses');
  eq(p.cues[0].start, 1000, 'start by field name');
  eq(p.cues[0].end, 3500, 'end by field name');
  eq(p.cues[0].style, 'Default', 'style by field name');
  eq(p.cues[0].layer, '2', 'layer by field name');
  ok(p.head.includes('[Fonts]'), 'sections after [Events] stay in head');

  const p2 = api.parseAss([
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,こんにちは,世界',
  ].join('\n'));
  eq(p2.cues[0].text, 'こんにちは,世界', 'commas inside Text are kept');

  const p3 = api.parseAss([
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}一行目\\N二行目',
  ].join('\n'));
  eq(p3.cues[0].text, '一行目\n二行目', 'style tags stripped, \\N becomes a newline');

  const toVtt = runThrough(ass, { outFmt: 'vtt' });
  ok(toVtt.out.startsWith('WEBVTT'), 'ASS -> VTT emits WEBVTT');
  ok(/00:00:01\.000 --> 00:00:03\.500/.test(toVtt.out), 'ASS -> VTT uses dot timecodes');
  eq(toVtt.fmt, 'vtt', 'ASS -> VTT download ext');
}

console.log('\n[19] wrapCue: whitespace, \\N, exact width, kinsoku tail');
{
  eq(api.wrapCue('  あ\u3000\tい  ', 20).lines, ['あ い'], 'whitespace collapsed and trimmed');
  eq(api.wrapCue('あ\\Nい', 20).lines, ['あい'], 'manual line break removed');
  eq(api.wrapCue('あ'.repeat(20), 20).lines.length, 1, 'exactly maxChars fits one line');
  eq(api.wrapCue('あ'.repeat(21), 20).lines.map(l => l.length), [20, 1], 'one char over spills');
  eq(api.wrapCue('', 20).lines, [], 'empty text yields no lines');

  const tail = api.wrapCue('あああああ（いいい）', 6);
  eq(tail.lines, ['あああああ', '（いいい）'], 'opening bracket is not left at line end');
  ok(!tail.lines.some(l => '（(「『【〔〈《［｛'.includes(l.slice(-1))), 'no NG_TAIL char at EOL');
  const noKin = api.wrapCue('あああああ（いいい）', 6, false);
  eq(noKin.lines[0], 'あああああ（', 'kinsoku=false allows bracket at line end');

  const num = api.wrapCue('あ'.repeat(10) + '2026年', 14);
  eq(num.lines, ['あ'.repeat(9), 'あ2026年'], 'hard cut moves back so 6 and 年 stay together');
  eq(num.lines.join(''), 'あ'.repeat(10) + '2026年', 'no characters lost around the unit');

  const hardPunct = api.wrapCue('あ'.repeat(20) + '…', 20);
  eq(hardPunct.lines, ['あ'.repeat(19), 'あ…'], 'hard cut backs off before a leading ellipsis');
  const smallKana = api.wrapCue('あ'.repeat(19) + 'ティー', 20);
  eq(smallKana.lines, ['あ'.repeat(19), 'ティー'], 'hard cut backs off before a small kana');
  const headQ = api.wrapCue('あ'.repeat(20) + '？', 20);
  eq(headQ.lines, ['あ'.repeat(19), 'あ？'], 'hard cut backs off before a leading question mark');

  const doubleParen = api.wrapCue('（獅郎）((そんなことはない))((ん…))', 20);
  ok(!doubleParen.lines.some(l => '（(「『【〔〈《［｛'.includes(l.slice(-1))),
     'consecutive opening brackets both leave the line end');
  eq(doubleParen.lines.join(''), '（獅郎）((そんなことはない))((ん…))', 'content kept around brackets');

  const headParen = api.wrapCue('((忙しいんだよ。１人で食ってくれば？))', 20);
  eq(headParen.lines, ['((忙しいんだよ。１人で食ってくれ', 'ば？))'],
     'full line pushes a char so closing brackets do not start the next line');

  const enumDot = api.wrapCue('２・２・３・４・５・６・７・８・９・１０。頑張れよ 坊や。 頑張れ。', 20);
  eq(enumDot.lines, ['２・２・３・４・５・６・７・８・９・', '１０。頑張れよ 坊や。 頑張れ。'],
     'enumerated digits split at the middle dot, keeping 10 intact and no leading punctuation');
  eq(enumDot.lines.join(''), '２・２・３・４・５・６・７・８・９・１０。頑張れよ 坊や。 頑張れ。',
     'enumerated digits keep every character');

  const ellipsisMid = api.wrapCue('（美佐子）佐伯くん！≪血圧低下！…ブドウ糖とインシュリン用意して！≫', 16);
  eq(ellipsisMid.lines, ['（美佐子）佐伯くん！≪血圧低', '下！…ブドウ糖とインシュリン用意', 'して！≫'],
     'a full line pushes chars down so a mid-cue ellipsis never starts a line');
  eq(ellipsisMid.lines.join(''), '（美佐子）佐伯くん！≪血圧低下！…ブドウ糖とインシュリン用意して！≫',
     'mid-cue ellipsis keeps every character');
}

console.log('\n[20] cue splitting: apportioned time, contiguous, totals preserved');
{
  const text = 'あ'.repeat(45);
  const r = runThrough(`1\n00:00:01,000 --> 00:00:07,000\n${text}`, { maxChars: 20, maxLines: 1 });
  const cues = api.parseSrt(r.out);
  eq(cues.length, 3, '45 chars at 20/line -> 3 cues');
  eq(cues[0].start, 1000, 'first cue keeps start');
  eq(cues[cues.length - 1].end, 7000, 'last cue keeps end');
  for (let i = 1; i < cues.length; i++) {
    ok(cues[i].start === cues[i - 1].end, `cue ${i} contiguous`, `${cues[i - 1].end} -> ${cues[i].start}`);
  }
  const first = cues[0].end - cues[0].start;
  const last = cues[2].end - cues[2].start;
  ok(first > last, 'longer group gets more time', `${first} vs ${last}`);
  const chars = cues.map(c => c.text.replace(/\n/g, '').length).reduce((a, b) => a + b, 0);
  eq(chars, 45, 'no characters lost while splitting');
}

console.log('\n[21] panel values are clamped, and the clamp is what run() uses');
{
  eq(api.clampChars('abc'), 20, 'non-numeric maxChars falls back to 20');
  eq(api.clampChars('100'), 60, 'maxChars capped at 60');
  eq(api.clampChars('2'), 6, 'maxChars floored at 6');
  eq(api.clampLines('1'), 1, 'maxLines 1 allowed');
  eq(api.clampLines('99'), 4, 'maxLines capped at 4');
  eq(api.clampLines('abc'), 2, 'non-numeric maxLines falls back to 2');

  els.get('maxChars').value = '1';
  els.get('maxLines').value = '9';
  const o = api.readOptions();
  eq(o.maxChars, 6, 'readOptions clamps maxChars');
  eq(o.maxLines, 4, 'readOptions clamps maxLines');

  const r = runThrough(`1\n00:00:01,000 --> 00:00:09,000\n${'あ'.repeat(70)}`, { maxChars: 1, maxLines: 9 });
  const cues = api.parseSrt(r.out);
  ok(cues.every(c => c.text.split('\n').length <= 4), 'each cue <= 4 lines after clamping');
  ok(cues.flatMap(c => c.text.split('\n')).every(l => l.length <= 6), 'each line <= 6 chars after clamping');
  eq(cues.length, 3, '70 chars at 6x4 -> 3 cues');
}

console.log('\n[22] plain text: blank lines kept, glossary/speaker applied, overflow warned');
{
  const src = '太郎：こんにちは\n\nサーバーを再起動';
  const r = api.processText(src, {
    maxChars: 20, maxLines: 2, keepSpeaker: true,
    glossary: api.parseGlossary('サーバー => サーバ'),
  });
  eq(r.fmt, 'text', 'plain text detected');
  eq(r.outFmt, 'text', 'plain text stays plain text');
  eq(r.parsed, true, 'non-empty text is parsed');
  eq(r.cueIn, 2, 'blank lines are not counted as rows');
  eq(r.out.split('\n'), ['太郎', 'こんにちは', '', 'サーバを再起動'], 'speaker/glossary/blank line output');
  eq(r.cueOut, 3, 'only non-empty output lines are counted');

  const over = api.processText('あ'.repeat(45), { maxChars: 20, maxLines: 2 });
  eq(over.overCount, 1, 'one row exceeds maxLines');
  ok(/2 行を超えています/.test(over.warning), 'overflow warning names maxLines', over.warning);
  eq(over.out.split('\n').length, 3, 'plain text is not truncated');
}

console.log('\n[23] glossary parsing variants');
{
  const g = api.parseGlossary(' サーバー\tサーバ \n演算 => 計算\n=> 空\nコメント行\n# hash\n');
  eq(g.length, 2, 'tab separator works; empty/no-separator/comment lines skipped');
  eq(g[0][0], 'サーバー', 'longer source sorted first');
  eq(api.applyGlossary('演算サーバー', g), '計算サーバ', 'non-overlapping sequential replacement');
  eq(api.applyGlossary('何もなし', []), '何もなし', 'empty rule list is a no-op');
  eq(api.applyGlossary('サーバー', api.parseGlossary('サーバー =>')), '', 'empty replacement deletes text');
  eq(api.applyGlossary('（笑）', api.parseGlossary('（笑） => (笑)')), '(笑)', 'regex metacharacters are literal');
}

console.log('\n[24] speaker label variants');
{
  const a = api.splitSpeaker('太郎: 本文', true);
  eq(a.speaker, '太郎', 'half-width colon');
  eq(a.body, '本文', 'space after colon is dropped');
  const b = api.splitSpeaker(' 太郎 ：本文です', true);
  eq(b.speaker, '太郎', 'surrounding spaces trimmed');
  eq(b.body, '本文です', 'full-width colon');
  eq(api.splitSpeaker('1234567890123：本文', true).speaker, '', '13-char name is not a label');
  eq(api.splitSpeaker('太郎：', true).speaker, '', 'empty body is left inline');
  const off = api.splitSpeaker('太郎：本文', false);
  eq(off.speaker, '', 'keep=false never splits');
  eq(off.body, '太郎：本文', 'keep=false body untouched');
}

console.log('\n[25] QA thresholds and issue types');
{
  const cue = (start, end, text, speaker = '') => ({ start, end, lines: speaker ? [speaker, text] : [text], speaker });
  const edge = api.qaCheck([
    cue(0, 800, 'あああ'),        // 0.8s, 3.75 cps
    cue(1000, 8000, 'いいい'),     // 7.0s exactly
    cue(9000, 10000, 'うううう'),  // 4.0 cps exactly
  ], 20);
  eq(edge.length, 0, '0.8s / 7s / 4cps are within limits');

  const fast = api.qaCheck([cue(0, 1000, 'あああああ')], 20);
  eq(fast.map(i => i.type), ['速い'], '5 chars in 1s is fast');

  const excl = api.qaCheck([cue(0, 1000, 'ああああ', 'とても長い名前です')], 20);
  eq(excl.length, 0, 'speaker label excluded from CPS');

  const long = api.qaCheck([cue(0, 7000, 'あ'.repeat(21))], 20);
  eq(long.map(i => i.type), ['行が長い'], 'line longer than maxChars');

  const head = api.qaCheck([cue(0, 1000, '。あ')], 20);
  eq(head.map(i => i.type), ['行頭禁則'], 'forbidden head char reported');

  const nonAdj = api.qaCheck([cue(0, 1000, '同じ'), cue(2000, 3000, '別'), cue(4000, 5000, '同じ')], 20);
  ok(!nonAdj.some(i => i.type === '重複'), 'repeats are only flagged when adjacent');
}

console.log('\n[26] ZIP: CRC32, UTF-8 flag, local header, EOCD offsets');
{
  const enc = new TextEncoder();
  eq(api.crc32(enc.encode('123456789')), 0xCBF43926, 'CRC32 known vector');
  eq(api.crc32(new Uint8Array(0)), 0, 'CRC32 of empty input');

  const z = api.buildZip([{ name: '第01話_wrapped.srt', text: 'テスト\n' }]);
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  eq(dv.getUint32(0, true), 0x04034b50, 'local header signature');
  eq(dv.getUint16(6, true), 0x0800, 'UTF-8 filename flag set');
  eq(dv.getUint16(8, true), 0, 'stored (no compression)');
  const nameLen = dv.getUint16(26, true);
  const extraLen = dv.getUint16(28, true);
  const compSize = dv.getUint32(18, true);
  const payload = z.slice(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize);
  eq(new TextDecoder().decode(z.slice(30, 30 + nameLen)), '第01話_wrapped.srt', 'UTF-8 filename round-trips');
  eq(new TextDecoder().decode(payload), 'テスト\n', 'payload round-trips');
  eq(dv.getUint32(14, true), api.crc32(payload), 'local header CRC matches payload');

  const eocd = z.length - 22;
  eq(dv.getUint32(eocd, true), 0x06054b50, 'EOCD signature');
  eq(dv.getUint16(eocd + 10, true), 1, 'EOCD entry count');
  eq(dv.getUint32(eocd + 16, true) + dv.getUint32(eocd + 12, true), eocd, 'central directory ends at EOCD');

  const zero = api.buildZip([]);
  eq(zero.length, 22, 'empty archive is just EOCD');
  eq(new DataView(zero.buffer).getUint32(0, true), 0x06054b50, 'empty archive signature');
}

console.log('\n[27] output file naming');
{
  eq(api.wrappedName('ep.01.srt', 'srt'), 'ep.01_wrapped.srt', 'dotted base kept');
  eq(api.wrappedName('noext', 'srt'), 'noext_wrapped.srt', 'name without extension');
  eq(api.wrappedName('SHOW.SRT', 'vtt'), 'SHOW_wrapped.vtt', 'old extension replaced');
  eq(api.wrappedName('メモ', 'text'), 'メモ_wrapped.txt', 'plain text uses .txt');
}

console.log('\n[28] batch: per-file status, summary, duplicate names in ZIP');
{
  els.get('maxChars').value = '20';
  els.get('maxLines').value = '2';
  els.get('split').value = 'cue';
  els.get('outFmt').value = 'auto';
  els.get('keepSpeaker').checked = false;
  els.get('glossary').value = '';

  const srt = '1\n00:00:01,000 --> 00:00:03,000\nこんにちは。';
  const fake = (name, text) => ({ name, text: async () => text });
  await api.handleFiles([
    fake('a.srt', srt),
    fake('b.srt', srt),
    fake('empty.srt', '   '),
    fake('garbage.srt', 'garbage --> 00:00:04,000'),
    { name: 'broken.srt', text: async () => { throw new Error('read'); } },
  ]);
  const b = api.getBatch();
  eq(b.length, 5, 'all files are listed');
  eq(b.filter(x => x.ok).length, 2, 'two files succeed');
  eq(b.find(x => x.name === 'empty.srt').err, '空ファイル', 'whitespace-only file rejected');
  eq(b.find(x => x.name === 'garbage.srt').err, '解析できません', 'unparsable file rejected');
  eq(b.find(x => x.name === 'broken.srt').err, '読み込み失敗', 'read failure reported');
  const summary = els.get('batchSummary').innerHTML;
  ok(/<span class="ng">3<\/span>/.test(summary), 'summary counts 3 failures', summary);
  eq(els.get('batchWrap').style.display, 'block', 'batch panel shown');
  eq(els.get('zipBtn').disabled, false, 'zip enabled when something succeeded');

  await api.handleFiles([fake('dup.srt', srt), fake('dup.srt', srt)]);
  createdEls.length = 0;
  createdBlobs.length = 0;
  api.downloadZip();
  const zipBlob = createdBlobs[createdBlobs.length - 1];
  ok(!!zipBlob, 'zip blob created');
  const zipText = Buffer.from(zipBlob.parts[0]).toString('utf8');
  ok(zipText.includes('dup_wrapped.srt'), 'first duplicate keeps plain name');
  ok(zipText.includes('dup_wrapped_2.srt'), 'second duplicate is suffixed');
  const anchor = createdEls.find(e => e.tag === 'a');
  eq(anchor.download, 'subwrap_wrapped.zip', 'zip download filename');

  els.get('clearBtn').onclick();
  eq(api.getBatch().length, 0, 'clear resets the batch');
  eq(els.get('batchSummary').textContent, '', 'clear empties the summary');
}

console.log('\n[29] copy / download buttons');
{
  els.get('out').value = 'テスト出力';
  await els.get('copy').onclick();
  eq(els.get('copy').textContent, 'コピーしました', 'copy success state');

  const originalWrite = sandbox.navigator.clipboard.writeText;
  sandbox.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  await els.get('copy').onclick();
  eq(els.get('copy').textContent, 'コピー失敗', 'copy failure state');
  sandbox.navigator.clipboard.writeText = originalWrite;

  runThrough('1\n00:00:01,000 --> 00:00:04,000\nテスト。', { outFmt: 'ass' });
  createdEls.length = 0;
  els.get('dl').onclick();
  const dlAnchor = createdEls.find(e => e.tag === 'a');
  eq(dlAnchor.download, 'wrapped.ass', 'download extension follows last output format');

  els.get('out').value = '';
  createdEls.length = 0;
  els.get('dl').onclick();
  eq(createdEls.length, 0, 'no download for empty output');
}

console.log('\n[30] wrapCue: pathological inputs terminate, keep every character, respect width');
{
  // These used to hang or overflow before the progress guarantee was added:
  // a lone opening bracket at the cut was removed by the line-end rule, leaving
  // an empty head -> the segment never shrank -> infinite loop.
  const nasty = [
    ['（あ' + '…'.repeat(20), 6, 'open bracket + long ellipsis run'],
    ['「i' + 'あ'.repeat(30), 8, 'open bracket exactly at a 1-char budget'],
    ['あ'.repeat(5) + '（' + '…'.repeat(20), 6, 'near-full line then bracket'],
    ['…'.repeat(40), 10, 'only line-head-forbidden characters'],
    ['「'.repeat(30), 6, 'only opening brackets'],
    ['あ（'.repeat(30), 7, 'alternating text and brackets'],
    // width must win over kinsoku: the forbidden run is longer than the line
    ['ああああ（（ぁ', 2, 'consecutive opening brackets at a 2-char budget'],
    ['あ' + 'ぁ'.repeat(30), 6, 'long run of small kana'],
  ];
  for (const [src, mc, label] of nasty) {
    const t0 = Date.now();
    const { lines } = api.wrapCue(src, mc);
    const ms = Date.now() - t0;
    ok(ms < 100, `terminates quickly: ${label}`, `${ms}ms`);
    eq(lines.join(''), src.replace(/\\N/gi, '').replace(/\r?\n/g, '').replace(/[ \t\u3000]+/g, ' ').trim(),
       `no characters lost: ${label}`);
    ok(lines.every((l) => l.length <= mc), `no line over ${mc} chars: ${label}`,
       lines.map((l) => l.length).join(','));
  }

  // post-pass: a line-head forbidden char is pulled up when the previous line has room
  const tail = api.wrapCue('あ'.repeat(9) + '。' + 'い', 10);
  eq(tail.lines, ['あ'.repeat(9) + '。', 'い'], 'dangling punctuation stays on the first line');
}

console.log('\n[31] wrapCue rare branches + error paths (push-out, dangling, no-parse, QA overflow, drop)');
{
  const width = (src, mc, label) => {
    const { lines } = api.wrapCue(src, mc);
    eq(lines.join(''), src.replace(/\\N/gi, '').replace(/\r?\n/g, '').replace(/[ \t\u3000]+/g, ' ').trim(),
       `contents preserved: ${label}`);
    ok(lines.every((l) => l.length <= mc), `every line <= ${mc}: ${label}`,
       lines.map((l) => l.length).join(','));
    return lines;
  };

  // cut <= 0: the current line is already full and the next chunk starts with a
  // forbidden head character -> characters are pushed down until the head is legal
  const pushOut = width('あ（あ、' + '…'.repeat(10), 4, 'full line push-out');
  eq(pushOut[0], 'あ', 'push-out empties the bracket off the line end');
  width('あ（あ、' + '…'.repeat(10), 6, 'full line push-out, wider');

  // i <= 0 with a non-empty line: dangling / push-out before cutting again
  eq(pushOut[1], '（あ、…', 'the chunk restarts on the next line after the bracket moved down');

  // bracket at a 1-char head inside a run of digits: widened to 2 chars, never alone
  const bracketRun = width('「' + '1'.repeat(13), 6, 'bracket before digit run');
  eq(bracketRun[0], '「1', 'a lone opening bracket takes one more character');

  // multiple opening brackets at the line end: strip them all, not just one
  const multiBracket = width('あ（（ああああ', 3, 'two opening brackets at line end');
  ok(!multiBracket.some((l) => l.endsWith('（')), 'no line ends with an opening bracket',
     JSON.stringify(multiBracket));

  // fill path: previous line is full, next chunk starts with a forbidden char
  const dangling = width('ああああ、' + '…あ', 6, 'dangling in the fill path');
  eq(dangling[0], 'ああああ、…', 'the forbidden character dangles onto the previous line');

  // fill path with a bracket before the dangling run
  const bracketDangling = width('あああ（あ、' + '…ああ', 6, 'bracket push-out in the fill path');
  eq(bracketDangling[0], 'あああ', 'the bracket is pushed off the line end');

  // no safe cut at all after a partly filled line: nothing dangles, the line is
  // closed and the same chunk is retried on the next line
  const digitRun = width('あ。' + '1'.repeat(10), 6, 'digit run after a filled line');
  eq(digitRun[0], 'あ。', 'the partly filled line is closed as-is');

  // the file picker button just forwards to the hidden <input type=file>
  let pickerClicked = false;
  els.get('files').click = () => { pickerClicked = true; };
  els.get('pick').onclick();
  ok(pickerClicked, 'the pick button opens the file input');

  // six-second fragments without a colon (SRT/VTT tolerate them)
  eq(api.toMs('01,500'), 1500, 'compact MM,SSS timecode');

  // ASS with fewer fields than its Format line declares
  const shortAss = [
    '[Script Info]', 'ScriptType: v4.00+', '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.00,Default,太郎',
  ].join('\n');
  const shortCues = api.parseAss(shortAss).cues;
  eq(shortCues.length, 1, 'short ASS dialogue still parses');
  eq(shortCues[0].name, '太郎', 'fields before the missing ones are kept');

  // run(): detected as a subtitle but nothing parses
  const bad = runThrough(' --> 00:00:02,000');
  ok(/解析できませんでした/.test(bad.stats), 'run() reports an unparsable subtitle file', bad.stats);
  eq(bad.qaVisible, 'none', 'no QA box for an unparsable file');

  // renderQA: more than 60 issues collapse into an ellipsis row
  const many = Array.from({ length: 80 }, (_, i) =>
    `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},500\n${'あ'.repeat(30)}`).join('\n\n');
  runThrough(many);
  eq(els.get('qaList').children.length, 61, 'QA list caps at 60 rows plus the ellipsis row');
  ok(/件/.test(els.get('qaCount').textContent), 'QA count is shown', els.get('qaCount').textContent);

  // drag & drop path
  const dropFn = els.get('drop').listeners.drop[0];
  let prevented = false;
  dropFn({ preventDefault: () => { prevented = true; },
           dataTransfer: { files: [{ name: 'dropped.srt', text: async () => '1\n00:00:01,000 --> 00:00:02,000\nテスト。' }] } });
  ok(prevented, 'drop handler prevents the browser default');
  await new Promise((r) => setImmediate(r));   // handleFiles is async
  ok(api.getBatch().length >= 1, 'dropped file enters the batch', String(api.getBatch().length));
}

console.log(`\n${'-'.repeat(52)}`);
console.log(`PASS ${passes}   FAIL ${failures}`);
if (failures) {
  console.log('RESULT: FAILED');
  process.exit(1);
}
console.log('RESULT: OK');
