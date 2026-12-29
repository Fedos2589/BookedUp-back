import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { paddlePrices } from './paddle-prices.js';

const markdown = readFileSync(resolve(import.meta.dirname, '../../docs/pricing.md'), 'utf8');

describe('paddlePrices, on docs/pricing.md', () => {
  const prices = paddlePrices(markdown);
  const amountIn = (key: keyof typeof prices, country: string) =>
    prices[key].unit_price_overrides.find((override) => override.country_codes.includes(country))?.unit_price;

  it('gives six prices, each with every row of the table', () => {
    expect(Object.keys(prices)).toEqual([
      'STARTER_MONTH',
      'STARTER_YEAR',
      'PRO_MONTH',
      'PRO_YEAR',
      'ADVANCED_MONTH',
      'ADVANCED_YEAR',
    ]);
    for (const price of Object.values(prices)) {
      const countries = price.unit_price_overrides.flatMap((override) => override.country_codes);
      expect(price.unit_price_overrides).toHaveLength(34);
      expect(countries).toHaveLength(109);
      expect(new Set(countries).size).toBe(109);
      expect(price).toMatchObject({ tax_mode: 'internal', trial_period: null });
    }
  });

  it('takes the base from the row of the US, not as an override', () => {
    expect(prices.STARTER_MONTH.unit_price).toEqual({ amount: '1299', currency_code: 'USD' });
    expect(amountIn('STARTER_MONTH', 'US')).toBeUndefined();
  });

  it('counts in the smallest unit of the currency', () => {
    expect(amountIn('STARTER_MONTH', 'JP')).toEqual({ amount: '2199', currency_code: 'JPY' });
    expect(amountIn('STARTER_MONTH', 'HU')).toEqual({ amount: '359900', currency_code: 'HUF' });
    expect(amountIn('STARTER_MONTH', 'GE')).toEqual({ amount: '999', currency_code: 'USD' });
    expect(amountIn('ADVANCED_YEAR', 'VN')).toEqual({ amount: '16329999', currency_code: 'VND' });
    expect(amountIn('ADVANCED_YEAR', 'CO')).toEqual({ amount: '214999900', currency_code: 'COP' });
    expect(amountIn('PRO_YEAR', 'PL')).toEqual({ amount: '149900', currency_code: 'PLN' });
  });
});

describe('paddlePrices, on a broken table', () => {
  const base = '| USD | US и все страны без своей строки | 1.99 / 19.99 | 2.99 / 29.99 | 3.99 / 39.99 |';
  const table = (row: string) => `${base}\n${row}`;

  it('refuses a country in two rows, naming the row', () => {
    const rows = '| EUR | DE | 1 / 2 | 3 / 4 | 5 / 6 |\n| CHF | CH DE | 1 / 2 | 3 / 4 | 5 / 6 |';
    expect(() => paddlePrices(table(rows))).toThrow(/DE is in two rows: \| CHF \| CH DE/);
  });

  it.each(['abc / 2', '1.5 / 2', '12,99 / 2', '1'])('refuses the amounts «%s», naming the row', (cell) => {
    expect(() => paddlePrices(table(`| EUR | DE | ${cell} | 3 / 4 | 5 / 6 |`))).toThrow(/bad amount.*\| EUR \| DE/);
  });

  it('refuses cents in a currency that has none', () => {
    expect(() => paddlePrices(table('| JPY | JP | 1.99 / 2 | 3 / 4 | 5 / 6 |'))).toThrow(/bad amount.*\| JPY/);
  });

  // «ЕUR» and «СН» are typed with Cyrillic look-alikes
  it.each(['Eur', 'ЕUR', ''])('refuses the currency «%s», not dropping the row', (currency) => {
    expect(() => paddlePrices(table(`| ${currency} | DE | 1 / 2 | 3 / 4 | 5 / 6 |`))).toThrow(/bad currency/);
  });

  it.each(['Germany', 'СН', 'DE;AT', ''])('refuses the countries «%s», naming the row', (countries) => {
    expect(() => paddlePrices(table(`| EUR | ${countries} | 1 / 2 | 3 / 4 | 5 / 6 |`))).toThrow(/bad country.*\| EUR/);
  });

  it('refuses a table without the base row', () => {
    expect(() => paddlePrices('| EUR | DE | 1 / 2 | 3 / 4 | 5 / 6 |')).toThrow(/no base row/);
  });
});
