// 補助額の計算と受付状況の判定。ブラウザとビルドの両方で使う
export function calcAmount(amount, { cost = 0, capacity = 0 } = {}) {
  if (!amount) return null;
  switch (amount.type) {
    case 'fixed':
      return amount.value;
    case 'perUnit': {
      if (!capacity) return null; // 容量が入っていないと計算できない
      const v = Math.floor(amount.value * capacity);
      return amount.cap ? Math.min(v, amount.cap) : v;
    }
    case 'rate': {
      if (!cost) return null;
      const v = Math.floor((cost * amount.rate) / 1000) * 1000; // 千円未満切り捨て
      return amount.cap ? Math.min(v, amount.cap) : v;
    }
    default:
      return null; // variable など、工事内容で変わるもの
  }
}

export function amountLabel(amount, unit) {
  const yen = (n) => `${n.toLocaleString('ja-JP')}円`;
  switch (amount.type) {
    case 'fixed': return yen(amount.value);
    case 'perUnit': return `${unit ? `1${unit}あたり` : ''}${yen(amount.value)}${amount.cap ? `（上限${yen(amount.cap)}）` : ''}`;
    case 'rate': return `費用の${Math.round(amount.rate * 100)}%${amount.cap ? `（上限${yen(amount.cap)}）` : ''}`;
    case 'variable': return `工事内容で変わる${amount.max ? `（上限${yen(amount.max)}）` : ''}`;
    default: return '要確認';
  }
}

// today は 'YYYY-MM-DD'
export function periodStatus(period, today) {
  if (!period) return 'unknown';
  if (period.start && today < period.start) return 'upcoming';
  if (period.end && today > period.end) return 'closed';
  return 'open';
}

export const statusText = {
  open: '受付期間中（予算終了の可能性あり）',
  upcoming: '受付前',
  closed: '受付終了',
  unknown: '要確認',
};
