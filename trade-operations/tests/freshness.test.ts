import { expect, it } from '@effect/vitest';
import { confirmedAt, feeds } from '../src/integration/kingdee/connection-status.js';

const read = '2026-11-19T09:10:00.000Z';
const since = '2026-11-19T09:20:00.000Z';
const status = { state: 'connected', databaseVerified: true };
const ledger = {
	active: true,
	status: { ...status, observed: { [feeds.stock]: read }, failing: { [feeds.stock]: since } }
};

it('uses the most recent completed poll, even after failure, never the failure time', () => {
	expect(confirmedAt(ledger, feeds.stock)).toBe(read);
	expect(confirmedAt(ledger, feeds.credit)).toBeNull();
	expect(confirmedAt({ active: true, status }, feeds.stock)).toBeNull();
	expect(
		confirmedAt(
			{ active: true, status: { ...status, observed: { [feeds.stock]: 'bad' } } },
			feeds.stock
		)
	).toBeNull();
	expect(confirmedAt({ ...ledger, active: false }, feeds.stock)).toBeNull();
	expect(confirmedAt({ active: true, status: null }, feeds.stock)).toBeNull();
});
