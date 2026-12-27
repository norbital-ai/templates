import { expect, it } from '@effect/vitest';
import { confirmedAt, feeds } from '../src/integration/kingdee/ledger.js';

const read = '2026-11-19T09:10:00.000Z';
const status = {
	observed: { [feeds.stock]: read },
	failing: { [feeds.stock]: '2026-11-19T09:20:00.000Z' }
};

it('uses the most recent completed poll, even after failure, never the failure time', () => {
	expect(confirmedAt({ state: 'connected', status }, feeds.stock)).toBe(read);
	expect(confirmedAt({ state: 'connected', status }, feeds.credit)).toBeNull();
	expect(confirmedAt({ state: 'connected', status: null }, feeds.stock)).toBeNull();
	expect(confirmedAt({ state: 'paused', status }, feeds.stock)).toBeNull();
});
