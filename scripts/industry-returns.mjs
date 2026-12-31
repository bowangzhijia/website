/**
 * 指数历年涨跌幅（自然年：年末收盘 ÷ 上年末收盘 − 1，最新年为今年以来）
 * 类目来自 exports/指数与规模最大ETF对照表.xlsx（用户最终去重版，61个指数）
 * 输出：src/data/etf-share/industry-returns.json + public 同名文件
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'data', 'etf-share', 'industry-returns.json');
const PUB = join(ROOT, 'public', 'data', 'etf-share', 'industry-returns.json');

const LIST = [
  ['上证指数', '000001', '上证指数ETF富国', '510210', '1.000001'],
  ['上证50指数', '000016', '上证50ETF华夏', '510050', '1.000016'],
  ['创业板指', '399006', '创业板ETF易方达', '159915', '0.399006'],
  ['创业板50指数', '399673', '创业板50ETF华安', '159949', '0.399673'],
  ['科创50', '000688', '科创50ETF华夏', '588000', '1.000688'],
  ['中证科创创业50指数', '931643', '科创创业ETF易方达', '159781', '2.931643'],
  ['沪深300', '000300', '沪深300ETF华泰柏瑞', '510300', '1.000300'],
  ['北证50', '899050', '无对应ETF', '', '0.899050'],
  ['恒生指数', 'HSI', '恒生ETF华夏', '159920', '100.HSI'],
  ['恒生科技指数', 'HSTECH', '恒生科技ETF华夏', '513180', '124.HSTECH'],
  ['纳斯达克/纳斯达克100指数', 'NDX', '纳指ETF广发', '159941', '100.NDX100'],
  ['标准普尔500指数', 'SPX', '标普500ETF博时', '513500', '100.SPX'],
  ['道琼斯工业平均指数', 'DJIA', '道琼斯ETF鹏华', '513400', '100.DJIA'],
  ['费城半导体指数', 'SOX', '无对应ETF', '', '100.SOX'],
  ['韩国KOSPI', 'KS11', '无对应ETF', '', '100.KS11'],
  ['日经225', 'N225', '日经225ETF华安', '513880', '100.N225'],
  ['中证医疗指数', '399989', '医疗ETF华宝', '512170', '0.399989'],
  ['中证沪港深创新药产业人民币指数', '931409', '创新药ETF东财', '159622', '2.931409'],
  ['中证创新药产业指数', '931152', '创新药ETF银华', '159992', '2.931152'],
  ['中证香港创新药港币指数', '931787', '港股创新药ETF广发', '513120', '2.931787'],
  ['恒生医疗保健指数', 'HSHCI', '恒生医疗ETF博时', '513060', '124.HSHCI'],
  ['中证全指医疗器械指数', 'H30217', '医疗器械ETF永赢', '159883', '2.H30217'],
  ['中证中药指数', '930641', '中药ETF汇添富', '560080', '2.930641'],
  ['纳斯达克生物科技指数', 'NBI', '纳指生物科技ETF汇添富', '513290', '251.NBI'],
  ['标普生物科技精选行业指数', 'SPSIBI', '标普生物科技ETF嘉实', '159502', '', '0.159502'],
  ['中证全指半导体产品与设备指数', 'H30184', '半导体ETF国联安', '512480', '2.H30184'],
  ['中证半导体材料设备主题指数', '931743', '半导体设备ETF国泰', '159516', '2.931743'],
  ['中证全指通信设备指数', '931160', '通信ETF国泰', '515880', '2.931160'],
  ['中证人工智能产业指数', '931071', '人工智能ETF华富', '515980', '2.931071'],
  ['中证信息技术应用创新产业指数', '931247', '信创ETF华夏', '562570', '2.931247'],
  ['国证消费电子主题指数', '980030', '消费电子ETF华夏', '159732', '0.980030'],
  ['国证机器人产业指数', '980022', '机器人ETF易方达', '159530', '0.980022'],
  ['中证软件服务指数', '930601', '软件ETF嘉实', '159852', '2.930601'],
  ['中证传媒指数', '399971', '传媒ETF广发', '512980', '0.399971'],
  ['中证动漫游戏指数', '930901', '游戏ETF华夏', '159869', '2.930901'],
  ['中证海外中国互联网50人民币指数', 'H30533', '中概互联网ETF易方达', '513050', '2.H30533'],
  ['中证军工指数', '399967', '军工ETF国泰', '512660', '0.399967'],
  ['国证商用卫星通信产业指数', '980018', '卫星ETF永赢', '159206', '0.980018'],
  ['中证电网设备主题指数', '931994', '电网设备ETF华夏', '159326', '2.931994'],
  ['中证全指电力公用事业指数', 'H30199', '电力ETF广发', '159611', '2.H30199'],
  ['中证新能源汽车产业指数', '930997', '新能源车ETF平安', '515700', '2.930997'],
  ['国证新能源车电池指数', '980032', '电池ETF广发', '159755', '0.980032'],
  ['中证光伏产业指数', '931151', '光伏ETF华泰柏瑞', '515790', '2.931151'],
  ['中证全指证券公司指数', '399975', '证券ETF国泰', '512880', '0.399975'],
  ['中证银行指数', '399986', '银行ETF华宝', '512800', '0.399986'],
  ['中证红利低波动指数', 'H30269', '红利低波ETF华泰柏瑞', '512890', '2.H30269'],
  ['中债-30年期国债财富(总值)指数', '', '30年国债ETF鹏扬', '511090', '', '1.511090'],
  ['中证可转债及可交换债券指数', '931078', '可转债ETF博时', '511380', '2.931078'],
  ['中证主要消费指数', '000932', '消费ETF汇添富', '159928', '1.000932'],
  ['中证酒指数', '399987', '酒ETF鹏华', '512690', '0.399987'],
  ['中证农业主题指数', '000122', '农业ETF富国', '159825', '1.000122'],
  ['国证粮食产业指数', '399365', '粮食ETF鹏华', '159698', '0.399365'],
  ['中证畜牧养殖指数', '931946', '养殖ETF国泰', '159865', '2.931946', '0.159865'],
  ['中证旅游主题指数', '930633', '旅游ETF富国', '159766', '2.930633'],
  ['黄金9999', 'AU9999', '黄金ETF华安', '518880', '', '1.518880'],
  ['中证有色金属指数', '000819', '有色金属ETF南方', '512400', '1.000819'],
  ['易盛郑商所能源化工指数A', '', '能源化工ETF建信', '159981', '', '0.159981'],
  ['中证细分化工产业主题指数', '000813', '化工ETF鹏华', '159870', '1.000813'],
  ['中证煤炭指数', '399998', '煤炭ETF国泰', '515220', '0.399998'],
  ['中证油气产业指数', 'H30198', '石油ETF国泰', '561360', '2.H30198'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function emSecid(code, name) {
  if (!code) return '';
  if (/^399|^980|^899/.test(code)) return '0.' + code;
  if (/^93|^H/.test(code)) return '2.' + code;
  if (/^\d{6}$/.test(code)) return '1.' + code;
  const m = {
    HSI: '100.HSI',
    HSTECH: '124.HSTECH',
    HSHCI: '124.HSHCI',
    HSCAUPG: '124.HSCAUPG',
    NDX: '100.NDX100',
    SPX: '100.SPX',
    DJIA: '100.DJIA',
    SOX: '251.SOX',
    KS11: '100.KS11',
    N225: '100.N225',
    NBI: '251.NBI',
    SPSIBI: '166.SPSIBI',
  };
  return m[code] || '';
}

async function fetchEM(secid) {
  if (!secid) return [];
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2&fields2=f51,f53&klt=101&fqt=0&beg=20130101&end=20500101&lmt=6000`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      const lines = j.data?.klines || [];
      if (lines.length) {
        return lines
          .map((x) => {
            const a = x.split(',');
            return [a[0], Number(a[1])];
          })
          .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && x[1] > 0);
      }
    } catch {}
    await sleep(300);
  }
  return [];
}

async function fetchYahoo(symbol) {
  if (!symbol) return [];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=1325376000&period2=1798761600&interval=1d`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      const res = j.chart?.result?.[0];
      const ts = res?.timestamp || [];
      const closes = res?.indicators?.quote?.[0]?.close || [];
      const pts = [];
      for (let i = 0; i < ts.length; i++) {
        const c = closes[i];
        if (!c || c <= 0) continue;
        const d = new Date(ts[i] * 1000).toISOString().slice(0, 10);
        pts.push([d, c]);
      }
      if (pts.length) return pts;
    } catch {}
    await sleep(400);
  }
  return [];
}

// 海外指数优先取指数本身（Yahoo），避免 ETF 未复权价格在拆分/除权年份出现巨额假跌幅
const YAHOO = {
  NDX: '^NDX',
  SPX: '^GSPC',
  DJIA: '^DJI',
  N225: '^N225',
  HSI: '^HSI',
  NBI: '^NBI',
  SOX: '^SOX',
  KS11: '^KS11',
};

async function fetchCSI(code, start = '20130101', end = '20261231') {
  const url = `https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=${code}&startDate=${start}&endDate=${end}`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.csindex.com.cn/' }, signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      const arr = j.data || [];
      const pts = arr
        .filter((x) => x && /^\d{8}$/.test(x.tradeDate || '') && Number(x.close) > 0)
        // 接口在 startDate 处会塞一条 close=1000 的占位行（无开高低）
        .filter((x) => !(x.tradeDate === '20130101' && x.open == null && Number(x.close) === 1000))
        .map((x) => [`${x.tradeDate.slice(0, 4)}-${x.tradeDate.slice(4, 6)}-${x.tradeDate.slice(6, 8)}`, Number(x.close)]);
      if (pts.length) return pts;
    } catch {}
    await sleep(400);
  }
  return [];
}

async function fetchSina(symbol) {
  if (!symbol) return [];
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=10000`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      const arr = JSON.parse(t);
      if (Array.isArray(arr) && arr.length) {
        return arr.map((x) => [x.day, Number(x.close)]).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && x[1] > 0);
      }
    } catch {}
    await sleep(400);
  }
  return [];
}

// 非中证官网覆盖的指数 / 用对应ETF前复权或行情近似
// 非中证官网覆盖的指数本身行情（新浪）
const INDEX_SINA = {
  '000001': 'sh000001',
  '000016': 'sh000016',
  '000300': 'sh000300',
  '399006': 'sz399006',
  '399673': 'sz399673',
  '000688': 'sh000688',
  '899050': 'bj899050',
  '980030': 'sz980030',
  '980022': 'sz980022',
  '980018': 'sz980018',
  '980032': 'sz980032',
};
// 港股/海外/商品/债券无指数行情时，用对应的规模最大ETF价格近似
const ETF_SINA = {
  HSI: 'sz159920',
  HSTECH: 'sh513180',
  HSHCI: 'sh513060',
  HSCAUPG: 'sh561380',
  NDX: 'sz159941',
  SPX: 'sh513500',
  DJIA: 'sh513400',
  N225: 'sh513880',
  SPSIBI: 'sz159502',
  NBI: 'sh513290',
  AU9999: 'sh518880',
};
const PROXY_BY_NAME = {
  '中债-30年期国债财富(总值)指数': 'sh511090',
  '黄金9999': 'sh518880',
  '易盛郑商所能源化工指数A': 'sz159981',
  '中证畜牧养殖指数': 'sz159865',
};

// 注意：不能用 sh + 000xxx 泛化兜底，sh000813 是早已停更的另一只上证指数，
// 会顶替中证细分化工(000813)导致只有 2013~2016 的旧数据
function sinaIndexSymbol(code) {
  if (!code) return '';
  if (/^399|^980/.test(code)) return 'sz' + code;
  if (/^899/.test(code)) return 'bj' + code;
  return '';
}

// 最后一条数据太旧视为抓取失败（兜底旧数据不覆盖）
const FRESH_CUTOFF = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
function isFresh(points) {
  return !!points.length && points[points.length - 1][0] >= FRESH_CUTOFF;
}

function yearEnds(points) {
  const m = new Map();
  for (const [d, v] of points) m.set(d.slice(0, 4), v);
  return m;
}

function mergePoints(parts) {
  const m = new Map();
  for (const p of parts) for (const [d, v] of p) if (!m.has(d)) m.set(d, v);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

const OLD_ITEMS = (() => {
  try {
    return JSON.parse(readFileSync(OUT, 'utf8')).items || [];
  } catch {
    return [];
  }
})();
const allYearSet = new Set();
const items = [];
let latestDate = '';
for (const [name, code, etf, etfCode] of LIST) {
  let proxy = false;
  const parts = [];
  const addPart = (p) => {
    if (p && p.length && isFresh(p)) parts.push(p);
  };
  // 1) 东方财富优先（覆盖广、速度快）
  const sec = emSecid(code, name);
  if (sec) addPart(await fetchEM(sec));
  // 2) 中证指数官网补历史：东财缺失，或东财数据起点晚于 2014 年初（缺早年）
  const isCsiCode = code && (/^\d{6}$/.test(code) || /^H\d+$/.test(code));
  if (isCsiCode) {
    const cur = mergePoints(parts);
    const firstDate = cur.length ? cur[0][0] : '';
    if (!cur.length || firstDate > '2014-01-10') addPart(await fetchCSI(code));
  }
  // 3) 新浪指数本身兜底（A股指数）
  if (!parts.length || mergePoints(parts)[0][0] > '2014-01-10') {
    const sym = INDEX_SINA[code] || (parts.length ? '' : sinaIndexSymbol(code));
    if (sym) addPart(await fetchSina(sym));
  }
  // 3.5) 海外指数用 Yahoo 行情兜底
  if (!parts.length && YAHOO[code]) {
    addPart(await fetchYahoo(YAHOO[code]));
  }
  // 4) 港股/海外/商品/债券等没有指数行情的，才回退到对应规模最大ETF近似
  if (!parts.length) {
    const sym = PROXY_BY_NAME[name] || ETF_SINA[code] || '';
    if (sym) {
      const p = await fetchSina(sym);
      if (isFresh(p)) {
        addPart(p);
        proxy = true;
      }
    }
  }
  let pts = mergePoints(parts);
  if (!pts.length) {
    console.error(`${name} 无数据`);
    const old = OLD_ITEMS.find((x) => x.code === code || x.name === name);
    if (old && Object.keys(old.returns || {}).length) {
      items.push({ ...old });
      for (const y of Object.keys(old.returns)) if (y >= '2014') allYearSet.add(y);
    } else {
      items.push({ name, code, etf, etfCode, ok: true, proxy: false, returns: {} });
    }
    await sleep(200);
    continue;
  }
  const ends = yearEnds(pts);
  const lastD = pts[pts.length - 1][0];
  const ys = [...ends.keys()].sort();
  const returns = {};
  for (let i = 1; i < ys.length; i++) {
    // 必须相邻年份，跳年不硬算
    if (Number(ys[i]) !== Number(ys[i - 1]) + 1) continue;
    const prev = ends.get(ys[i - 1]);
    const cur = ends.get(ys[i]);
    if (!prev || !cur) continue;
    returns[ys[i]] = +((cur / prev - 1) * 100).toFixed(2);
    allYearSet.add(ys[i]);
  }
  // 新数据起点变晚时，保留旧数据里更早的年份，避免抓取降级丢历史
  const oldSame = OLD_ITEMS.find((x) => x.code === code || x.name === name);
  if (oldSame && oldSame.returns) {
    const firstNew = Object.keys(returns).sort()[0];
    if (firstNew) {
      for (const y of Object.keys(oldSame.returns)) {
        if (y >= '2014' && y < firstNew && !(y in returns)) {
          returns[y] = oldSame.returns[y];
          allYearSet.add(y);
        }
      }
    }
  }
  const sortedReturns = {};
  for (const y of Object.keys(returns).sort()) sortedReturns[y] = returns[y];
  if (!Object.keys(sortedReturns).length) {
    console.error(`${name} 年份不足，按失败处理`);
    const old = OLD_ITEMS.find((x) => x.code === code || x.name === name);
    if (old && Object.keys(old.returns || {}).length) {
      items.push({ ...old });
      for (const y of Object.keys(old.returns)) if (y >= '2014') allYearSet.add(y);
      await sleep(200);
      continue;
    }
  }
  if (lastD > latestDate) latestDate = lastD;
  items.push({ name, code, etf, etfCode, ok: true, proxy, lastDate: lastD, returns: sortedReturns });
  await sleep(250);
}

const years = [...allYearSet].filter((y) => y >= '2014').sort();
const out = {
  updated: new Date().toISOString(),
  latestDate,
  years,
  items,
  note: '自然年涨跌幅 = 当年最后一个交易日收盘 ÷ 上一年最后一个交易日收盘 − 1（最新一年用最新收盘价 ÷ 上一年末收盘）；优先用指数行情，实在没有指数行情时才用对应规模最大ETF价格近似；价格指数，不含分红。',
};
const json = JSON.stringify(out);
for (const p of [OUT, PUB]) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, json);
}
console.log(`已写入 ${OUT}：${items.filter((x) => Object.keys(x.returns).length).length}/${LIST.length} 个指数有数据，年份 ${years[0]}~${years[years.length - 1]}，最新交易日 ${latestDate}`);
