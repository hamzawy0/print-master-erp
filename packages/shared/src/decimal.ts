import { Decimal } from 'decimal.js';

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
});

export const MONEY_SCALE = 10_000; // 4 decimal places in DB BIGINT
export const QTY_SCALE = 1_000_000; // 6 decimal places for quantities & paper weights
export const PCT_SCALE = 10_000; // 4 decimal places for percentages (14% = 140000)

export type DecimalInput = string | number | Decimal;

export function d(value: DecimalInput | bigint | null | undefined): Decimal {
  if (value === null || value === undefined || value === '') {
    return new Decimal(0);
  }
  if (typeof value === 'bigint') {
    return new Decimal(value.toString());
  }
  return new Decimal(value);
}

export function toMinor(value: DecimalInput): number {
  const scaled = d(value).mul(MONEY_SCALE).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return scaled.toNumber();
}

export function fromMinor(minor: number | bigint | null | undefined): Decimal {
  if (minor === null || minor === undefined) return new Decimal(0);
  return d(minor).div(MONEY_SCALE);
}

export function toScaledQty(value: DecimalInput): number {
  const scaled = d(value).mul(QTY_SCALE).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return scaled.toNumber();
}

export function fromScaledQty(scaled: number | bigint | null | undefined): Decimal {
  if (scaled === null || scaled === undefined) return new Decimal(0);
  return d(scaled).div(QTY_SCALE);
}

export function toScaledPct(pct: DecimalInput): number {
  const scaled = d(pct).mul(PCT_SCALE).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return scaled.toNumber();
}

export function fromScaledPct(scaled: number | bigint | null | undefined): Decimal {
  if (scaled === null || scaled === undefined) return new Decimal(0);
  return d(scaled).div(PCT_SCALE);
}

export function roundMoneyMinor(minorDecimal: Decimal): number {
  return minorDecimal.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export function calcLineAmountMinor(qtyScaled: number, unitPriceMinor: number): number {
  const qty = fromScaledQty(qtyScaled);
  const price = fromMinor(unitPriceMinor);
  return toMinor(qty.mul(price));
}

export function calcPercentOfMinor(baseMinor: number, pctScaled: number): number {
  const base = fromMinor(baseMinor);
  const pct = fromScaledPct(pctScaled).div(100);
  return toMinor(base.mul(pct));
}

/**
 * Distributes an exact total minor amount across weighted items so the sum
 * matches totalMinor with ZERO rounding drift.
 */
export function allocateMinorProportionally(totalMinor: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const totalWeight = weights.reduce((acc, w) => acc.plus(d(w)), new Decimal(0));
  if (totalWeight.isZero()) {
    return weights.map((_, idx) => (idx === 0 ? totalMinor : 0));
  }
  const allocations: number[] = [];
  let running = 0;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      allocations.push(totalMinor - running);
    } else {
      const share = d(totalMinor)
        .mul(d(weights[i]))
        .div(totalWeight)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      allocations.push(share);
      running += share;
    }
  }
  return allocations;
}

export interface NumberFormatOptions {
  thousandsSeparator?: string;
  decimalSeparator?: string;
  decimals?: number;
}

export function formatDecimalValue(
  value: DecimalInput,
  options: NumberFormatOptions = {}
): string {
  const {
    thousandsSeparator = ',',
    decimalSeparator = '.',
    decimals = 2,
  } = options;
  const num = d(value);
  const isNeg = num.isNegative();
  const absFixed = num.abs().toFixed(decimals, Decimal.ROUND_HALF_UP);
  const [intPart, fracPart] = absFixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSeparator);
  const sign = isNeg && !num.isZero() ? '-' : '';
  return decimals > 0 && fracPart !== undefined
    ? `${sign}${formattedInt}${decimalSeparator}${fracPart}`
    : `${sign}${formattedInt}`;
}

export function formatMoney(
  minor: number | bigint | null | undefined,
  options: NumberFormatOptions & { currencySymbol?: string } = {}
): string {
  const { currencySymbol = 'ج.م', decimals = 2, ...rest } = options;
  const formatted = formatDecimalValue(fromMinor(minor), { decimals, ...rest });
  return currencySymbol ? `${formatted} ${currencySymbol}` : formatted;
}

export function formatQty(
  scaled: number | bigint | null | undefined,
  decimals = 2,
  options: NumberFormatOptions = {}
): string {
  return formatDecimalValue(fromScaledQty(scaled), { decimals, ...options });
}

export function formatPct(
  scaled: number | bigint | null | undefined,
  decimals = 2,
  options: NumberFormatOptions = {}
): string {
  return `${formatDecimalValue(fromScaledPct(scaled), { decimals, ...options })}%`;
}

/**
 * Converts a monetary amount in minor units (scale 10^4) into Arabic accounting words (التفقيط).
 */
export function amountToArabicWords(minor: number | bigint | null | undefined, currencyName = 'جنيهًا مصريًا'): string {
  const val = fromMinor(minor).abs();
  const whole = val.floor().toNumber();
  const piastres = val.minus(whole).mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

  const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
  const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
  const hundreds = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

  const convertUnder1000 = (n: number): string => {
    if (n === 0) return '';
    const parts: string[] = [];
    const h = Math.floor(n / 100);
    const rem = n % 100;
    if (h > 0) parts.push(hundreds[h]);
    if (rem > 0) {
      if (rem < 20) {
        parts.push(ones[rem]);
      } else {
        const u = rem % 10;
        const t = Math.floor(rem / 10);
        if (u > 0) parts.push(`${ones[u]} و${tens[t]}`);
        else parts.push(tens[t]);
      }
    }
    return parts.join(' و');
  };

  const convertInteger = (n: number): string => {
    if (n === 0) return 'صفر';
    const chunks: Array<{ val: number; singular: string; dual: string; plural: string }> = [
      { val: Math.floor(n / 1_000_000_000), singular: 'مليار', dual: 'ملياران', plural: 'مليارات' },
      { val: Math.floor((n % 1_000_000_000) / 1_000_000), singular: 'مليون', dual: 'مليونان', plural: 'ملايين' },
      { val: Math.floor((n % 1_000_000) / 1000), singular: 'ألف', dual: 'ألفان', plural: 'آلاف' },
    ];
    const parts: string[] = [];
    for (const c of chunks) {
      if (c.val === 0) continue;
      if (c.val === 1) parts.push(c.singular);
      else if (c.val === 2) parts.push(c.dual);
      else if (c.val <= 10) parts.push(`${convertUnder1000(c.val)} ${c.plural}`);
      else parts.push(`${convertUnder1000(c.val)} ${c.singular}`);
    }
    const rest = n % 1000;
    if (rest > 0) parts.push(convertUnder1000(rest));
    return parts.join(' و');
  };

  const mainText = `${convertInteger(whole)} ${currencyName}`;
  const subText = piastres > 0 ? ` و${convertInteger(piastres)} قرشًا` : '';
  return `فقط ${mainText}${subText} لا غير`;
}

export { Decimal };
