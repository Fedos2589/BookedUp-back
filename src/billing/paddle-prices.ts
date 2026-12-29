// docs/pricing.md → the bodies of the six Paddle prices. The sandbox, the live catalog and every new country take the
// amounts from that table, so that none is typed by hand.

const PRICE_KEYS = [
  'STARTER_MONTH',
  'STARTER_YEAR',
  'PRO_MONTH',
  'PRO_YEAR',
  'ADVANCED_MONTH',
  'ADVANCED_YEAR',
] as const;

type PriceKey = (typeof PRICE_KEYS)[number];

interface Money {
  amount: string;
  currency_code: string;
}

export interface PaddlePrice {
  unit_price: Money;
  unit_price_overrides: { country_codes: string[]; unit_price: Money }[];
  tax_mode: 'internal';
  trial_period: null;
}

interface Row {
  line: string;
  /** `null` in the row of the base price: the US and every country without a row of its own. */
  countries: string[] | null;
  /** In the order of PRICE_KEYS. */
  prices: Money[];
}

const NO_MINOR_UNIT = new Set(['CLP', 'JPY', 'KRW', 'VND']);
const AMOUNT = /^(\d{1,3}(?:,\d{3})*)(?:\.(\d{2}))?$/;

function toMoney(text: string, currency: string, line: string): Money {
  const [, whole, cents] = AMOUNT.exec(text) ?? [];
  const noMinor = NO_MINOR_UNIT.has(currency);
  if (!whole || (noMinor && cents)) throw new Error(`bad amount «${text}» in the row ${line}`);
  const units = whole.replaceAll(',', '') + (noMinor ? '' : (cents ?? '00'));
  return { amount: units, currency_code: currency };
}

function parseCountries(cell: string, line: string): string[] | null {
  if (cell.startsWith('US ')) return null;
  const codes = cell.split(/[\s,]+/);
  const bad = codes.find((code) => !/^[A-Z]{2}$/.test(code));
  if (bad !== undefined) throw new Error(`bad country «${bad}» in the row ${line}`);
  return codes;
}

/**
 * A table row with a «month / year» pair is a row of prices, and a typo in it stops the script; any other line gives
 * nothing. Picked by the pair, not by the currency: a mistyped one would drop the row in silence.
 */
function parseRow(line: string): Row | null {
  const [, currency = '', countries = '', ...plans] = line.split('|').map((cell) => cell.trim());
  if (!line.startsWith('|') || !/\d\s*\/\s*\d/.test(line)) return null;
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`bad currency «${currency}» in the row ${line}`);
  const amounts = plans.slice(0, 3).flatMap((cell) => {
    const [month = '', year = ''] = cell.split('/').map((part) => part.trim());
    return [month, year];
  });
  return {
    line,
    countries: parseCountries(countries, line),
    prices: amounts.map((amount) => toMoney(amount, currency, line)),
  };
}

function refuseRepeatedCountries(rows: Row[]) {
  const seen = new Set<string>();
  for (const { line, countries } of rows) {
    for (const country of countries ?? []) {
      if (seen.has(country)) throw new Error(`${country} is in two rows: ${line}`);
      seen.add(country);
    }
  }
}

export function paddlePrices(markdown: string): Record<PriceKey, PaddlePrice> {
  const rows = markdown.split('\n').flatMap((line) => parseRow(line.trim()) ?? []);
  refuseRepeatedCountries(rows);
  const base = rows.find((row) => row.countries === null);
  if (!base) throw new Error('no base row (US) in the table');

  const priceAt = (index: number): PaddlePrice => ({
    unit_price: base.prices[index]!,
    unit_price_overrides: rows.flatMap((row) =>
      row.countries ? [{ country_codes: row.countries, unit_price: row.prices[index]! }] : [],
    ),
    tax_mode: 'internal',
    trial_period: null,
  });
  return Object.fromEntries(PRICE_KEYS.map((key, index) => [key, priceAt(index)])) as Record<PriceKey, PaddlePrice>;
}
