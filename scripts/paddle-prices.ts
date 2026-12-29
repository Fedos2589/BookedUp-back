// Prints the bodies of the six Paddle prices, made from docs/pricing.md: `npm run --silent paddle:prices`.
import { readFileSync } from 'node:fs';

import { paddlePrices } from '../src/billing/paddle-prices.js';

process.stdout.write(`${JSON.stringify(paddlePrices(readFileSync('docs/pricing.md', 'utf8')))}\n`);
