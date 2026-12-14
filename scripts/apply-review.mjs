// 人の確認待ちの変更を src/data/subsidies.json に書き込む（プルリクエスト用。Mergeされるまで本番には出ない）
import { readFile, writeFile } from 'node:fs/promises';
const P = (p) => new URL(`../${p}`, import.meta.url);
const subs = JSON.parse(await readFile(P('src/data/subsidies.json'), 'utf8'));
const review = JSON.parse(await readFile(P('data/proposed/review.json'), 'utf8').catch(() => '[]'));
for (const r of review) {
  const i = subs.findIndex((s) => s.id === r.id);
  if (i >= 0) subs[i] = r; else subs.push(r);
}
await writeFile(P('src/data/subsidies.json'), JSON.stringify(subs, null, 2) + '\n');
console.log(`確認待ち ${review.length}件を反映`);
