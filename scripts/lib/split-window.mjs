/**
 * 份额折算（拆分/合并）检测，全项目共用一份。
 *
 * 判据：份额比值 × 净值(或价格)比值 ≈ 1 —— 拆分后份额变多少、净值反向变多少，市值守恒。
 * 真实申赎会让市值实实在在变大，乘出来明显偏离 1。
 * 份额变化日与净值跳变日可能差 1~3 个交易日，所以跨日窗口匹配。
 *
 * 返回被判定为折算日的日期集合（Set<date>）。
 */
export function splitWindow(pxMap, sharesOfCode, dates) {
  const bad = new Set();
  const pxDates = dates.filter((d) => pxMap.get(d));
  const jumps = [];
  for (let j = 1; j < pxDates.length; j++) {
    const p0 = pxMap.get(pxDates[j - 1]);
    const p1 = pxMap.get(pxDates[j]);
    const r = p1 / p0;
    if (Math.abs(r - 1) > 0.04) jumps.push({ d: pxDates[j], r });
  }
  if (!jumps.length) return bad;
  for (let i = 1; i < dates.length; i++) {
    const s0 = sharesOfCode.get(dates[i - 1]);
    const s1 = sharesOfCode.get(dates[i]);
    if (!s0 || !s1) continue;
    const sRatio = s1 / s0;
    if (Math.abs(sRatio - 1) < 0.08) continue;
    const end = dates[Math.min(dates.length - 1, i + 3)];
    let hit = false;
    for (const jp of jumps) {
      if (jp.d < dates[i] || jp.d > end) continue;
      if (Math.abs(sRatio * jp.r - 1) < 0.05) {
        hit = true;
        break;
      }
    }
    if (hit) bad.add(dates[i]);
  }
  return bad;
}
