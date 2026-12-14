// 週1回、補助金の公式ページを確認し、変更を3段階で処理する。
//   1. 内容が変わっていない   → 確認日だけ自動で更新（人の作業なし）
//   2. 変わったが裏づけが取れる → 自動で反映し、お知らせだけ出す
//      条件：AIに2回読ませて結果が一致し、新しい金額と日付がすべて公式ページの本文にそのまま書かれている
//   3. 裏づけが取れない（PDF、初めての市町、読み取りが割れた等） → 反映済みの差分を「プルリクエスト」にする。
//      人は公式ページと見比べて「Merge」を押すだけ
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('..', import.meta.url);
const P = (p) => new URL(p, root);
const readJSON = async (p, fallback) => readFile(P(p), 'utf8').then(JSON.parse).catch(() => { if (fallback !== undefined) return fallback; throw new Error(`読めません: ${p}`); });
const writeJSON = (p, v) => writeFile(P(p), JSON.stringify(v, null, 2) + '\n');

const subsidies = await readJSON('src/data/subsidies.json');
const national = await readJSON('src/data/national.json');
const watch = await readJSON('data/watchlist.json');
const hashes = await readJSON('data/snapshots/hashes.json', {});

// 混雑（503）や回数制限（429）のときは待って再試行し、だめなら軽いモデルに切り替える
const MODELS = (process.env.GEMINI_MODEL || 'gemini-flash-latest,gemini-flash-lite-latest').split(',');
const KEY = process.env.GEMINI_API_KEY;
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 取得 ----------
const toText = (html) => html
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function fetchPage(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; subsidy-checker; weekly)' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (type.includes('pdf') || url.toLowerCase().endsWith('.pdf')) return { kind: 'pdf', buf, hash: createHash('sha256').update(buf).digest('hex') };
  const text = toText(buf.toString('utf8'));
  return { kind: 'html', text, hash: createHash('sha256').update(text).digest('hex') };
}

// ---------- AIで読み取り ----------
const PROMPT = `あなたは自治体の補助金ページを読み取る係です。個人の住宅向けの設備補助（給湯器・太陽光・蓄電池・V2H・エネファーム・太陽熱・断熱窓）だけを対象に、次の形のJSONだけを返してください。書かれていないことは推測せず null にすること。事業者向けの制度は含めないこと。金額は円の整数、日付は YYYY-MM-DD。
{"programs":[{"program":"制度名","fiscalYear":2026,"period":{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"},"items":[{"equipment":"ecocute|hybrid|enefarm|solar|battery|v2h|solarThermal|window","amount":{"type":"fixed|perUnit|rate|variable","value":null,"rate":null,"cap":null}}],"combineWithNational":"yes|no|unknown","closed":false}]}`;

async function callGemini(model, parts) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
  });
  if (!res.ok) { const e = new Error(`Gemini(${model}) HTTP ${res.status}`); e.status = res.status; throw e; }
  const json = await res.json();
  return JSON.parse(json.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
}

async function extractOnce(page) {
  const parts = page.kind === 'pdf'
    ? [{ inline_data: { mime_type: 'application/pdf', data: page.buf.toString('base64') } }, { text: PROMPT }]
    : [{ text: `${PROMPT}\n\n--- ページ本文 ---\n${page.text.slice(0, 60000)}` }];
  let last;
  for (const model of MODELS) {
    for (const wait of [0, 20000, 60000]) {
      if (wait) await sleep(wait);
      try { return normalize(await callGemini(model, parts)); }
      catch (e) { last = e; if (![429, 500, 503].includes(e.status)) break; }
    }
  }
  throw last;
}

function normalize(x) {
  const progs = (x.programs || []).map((p) => ({
    program: p.program || '',
    fiscalYear: p.fiscalYear ?? null,
    period: { start: p.period?.start ?? null, end: p.period?.end ?? null },
    items: (p.items || []).map((i) => {
      const a = i.amount || {}; const amount = { type: a.type };
      for (const k of ['value', 'rate', 'cap']) if (a[k] != null) amount[k] = a[k];
      return { equipment: i.equipment, amount };
    }).sort((a, b) => a.equipment.localeCompare(b.equipment)),
    combineWithNational: p.combineWithNational || 'unknown',
    closed: !!p.closed,
  }));
  return { programs: progs };
}

// 2回読ませて一致したら採用（AIの読み違いを減らす）
async function extract(page) {
  const a = await extractOnce(page); await sleep(4000);
  const b = await extractOnce(page); await sleep(4000);
  return { result: a, agreed: JSON.stringify(a) === JSON.stringify(b) };
}

// ---------- 裏づけ：数字と日付が本文にそのまま書かれているか ----------
const zen2han = (s) => s.replace(/[０-９，．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s/g, '');
function numberInText(n, text) {
  const t = zen2han(text);
  const c = [n.toLocaleString('en-US'), String(n)];
  if (n % 10000 === 0) c.push(`${n / 10000}万円`, `${n / 10000}万`);
  else if (n % 1000 === 0 && n > 10000) c.push(`${n / 10000}万円`);
  return c.some((s) => t.includes(s));
}
function dateInText(d, text) {
  if (!d) return true;
  const t = zen2han(text); const [y, m, day] = d.split('-').map(Number);
  const md = [`${m}月${day}日`, `${m}/${day}`];
  return md.some((s) => t.includes(s)) && [String(y), `令和${y - 2018}年`, `R${y - 2018}`].some((s) => t.includes(s));
}
function evidenced(prog, text) {
  const nums = prog.items.flatMap((i) => [i.amount.value, i.amount.cap].filter((v) => typeof v === 'number' && v >= 1000));
  return nums.every((n) => numberInText(n, text)) && dateInText(prog.period.start, text) && dateInText(prog.period.end, text);
}

// ---------- 比較 ----------
const core = (s) => JSON.stringify({ period: { start: s.period?.start ?? null, end: s.period?.end ?? null }, items: normalize({ programs: [s] }).programs[0].items, combine: s.combineWithNational });
function pickProgram(extracted, current) {
  const ps = extracted.programs.filter((p) => p.items.length);
  if (!current) return ps;
  if (ps.length === 1) return ps;
  const hit = ps.filter((p) => p.program && (current.program.includes(p.program) || p.program.includes(current.program)));
  return hit.length ? hit : ps;
}

// ---------- 本体 ----------
const auto = [], review = [], unchanged = [], failed = [];
const nextSubsidies = structuredClone(subsidies);   // 自動反映分（mainに直接入る）
const reviewSubsidies = [];                          // 人の確認待ち（プルリクエストに入る）

const targets = [
  ...subsidies.map((s) => ({ kind: 'city', id: s.id, url: s.sourceUrl, current: s })),
  ...national.map((n) => ({ kind: 'national', id: n.id, url: n.sourceUrl, current: n })),
  ...watch.pages.map((p, i) => ({ kind: 'watch', id: `watch-${p.city}-${i}`, url: p.url, city: p.city })),
];

for (const t of targets) {
  let page;
  try { page = await fetchPage(t.url); } catch (e) { failed.push({ ...t, error: String(e.message || e) }); continue; }
  await sleep(2000); // 自治体サーバーに負担をかけない
  const before = hashes[t.url];
  hashes[t.url] = page.hash;
  const touch = () => { const s = nextSubsidies.find((x) => x.id === t.id); if (s) s.checkedAt = today; };

  if (before === page.hash) { unchanged.push(t); touch(); continue; }
  if (t.kind === 'national' && !before) { unchanged.push(t); continue; } // 初回は記録だけ
  if (!KEY || t.kind === 'national') { review.push({ ...t, reason: !KEY ? 'AIキー未設定のため本文の変化だけ検知' : '国の制度は影響が大きいので人が確認' }); continue; }

  let ex;
  try { ex = await extract(page); } catch (e) {
    if (before) hashes[t.url] = before; else delete hashes[t.url]; // 来週もう一度読む
    review.push({ ...t, reason: `AIの読み取りに失敗（来週再試行）：${e.message}` }); continue;
  }
  const progs = pickProgram(ex.result, t.current);
  if (!progs.length) { review.push({ ...t, reason: '住宅向けの補助が読み取れなかった（終了・ページ移転の可能性）' }); continue; }

  if (t.kind === 'city') {
    const p = progs[0];
    const same = core(p) === core(t.current);
    if (same) { unchanged.push(t); touch(); continue; }               // 見た目だけ変わった
    const updated = { ...t.current, period: { ...t.current.period, ...p.period }, items: p.items.map((i) => ({ ...i, note: t.current.items.find((c) => c.equipment === i.equipment)?.note ?? '' })), combineWithNational: p.combineWithNational === 'unknown' ? t.current.combineWithNational : p.combineWithNational, checkedAt: today };
    if (page.kind === 'html' && ex.agreed && progs.length === 1 && evidenced(p, page.text)) {
      Object.assign(nextSubsidies.find((x) => x.id === t.id), updated, { autoUpdated: today });
      auto.push({ ...t, before: core(t.current), after: core(updated) });
    } else {
      reviewSubsidies.push(updated);
      review.push({ ...t, reason: page.kind === 'pdf' ? 'PDFのため本文での裏づけができない' : !ex.agreed ? 'AIの2回の読み取り結果が食い違った' : '新しい金額・日付が本文で確認できない', before: core(t.current), after: core(updated) });
    }
  } else { // 新しい市町：初回は必ず人が確認
    for (const p of progs) {
      const s = { id: `${t.city}-${createHash('md5').update(p.program).digest('hex').slice(0, 6)}-${p.fiscalYear || ''}`, city: t.city, program: p.program, fiscalYear: p.fiscalYear, period: p.period, periodNote: '', items: p.items.map((i) => ({ ...i, note: '' })), conditions: [], combineWithNational: p.combineWithNational, sourceUrl: t.url, checkedAt: today, verified: true };
      reviewSubsidies.push(s);
    }
    review.push({ ...t, reason: `新しい市町の制度 ${progs.length}件（初回は人が確認）` });
  }
}

await mkdir(P('data/proposed/'), { recursive: true });
await writeJSON('data/snapshots/hashes.json', hashes);
await writeJSON('src/data/subsidies.json', nextSubsidies);
await writeJSON('data/proposed/review.json', reviewSubsidies);

const link = (t) => `[${t.id}](${t.url})`;
let md = `# 補助金ページの週次チェック（${today}）\n\n変更なし ${unchanged.length}件 / 自動反映 ${auto.length}件 / 要確認 ${review.length}件 / 取得失敗 ${failed.length}件\n\n`;
if (auto.length) { md += `## 自動で反映したもの（本文の数字と一致を確認済み）\n\n`; for (const a of auto) md += `- ${link(a)}\n  - 前：\`${a.before}\`\n  - 後：\`${a.after}\`\n`; }
if (review.length) { md += `\n## 確認してほしいもの\n\nリンク先の公式ページで金額と期限を見比べ、正しければこのプルリクエストの「Merge」を押してください。おかしければClaudeに伝えてください。\n\n`; for (const r of review) md += `- ${link(r)}：${r.reason}${r.after ? `\n  - 前：\`${r.before}\`\n  - 後：\`${r.after}\`` : ''}\n`; }
if (failed.length) { md += `\n## 取得できなかったページ（URLが変わった可能性）\n\n`; for (const f of failed) md += `- ${link(f)}：${f.error}\n`; }
await writeFile(P('data/proposed/SUMMARY.md'), md);
console.log(md);
if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `auto=${auto.length}\nreview=${review.length + failed.length}\n`, { flag: 'a' });
