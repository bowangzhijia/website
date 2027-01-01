/**
 * 海外 QDII ETF 判断（净值 T+1 才出）。
 *
 * 这类品种当天净值本来就没有，抓了也是空，retry 还会每小时白跑一遍。
 * 港股通/恒生类跟踪港股，净值当晚能出，不算在内。
 */
const QDII_RE = /标普|纳指|纳斯达克|道琼斯|美国\d|美国的?|美股|沙特|亚太|日经|日本|德国|法国|东南亚|越南|印度|巴西|原油|油气|中概|海外|全球/;

export function isQdiiName(name) {
  return QDII_RE.test(name || '');
}
