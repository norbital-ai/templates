import { expect, it } from '@effect/vitest';
import { paidCoverage } from '../../src/lib/ui/payroll/paid_period.svelte.ts';

const jan = { entity_id: { id: 'a' }, salary_coverage: { from: '2029-01-01', to: '2029-01-31' } };
const feb = { entity_id: 'b', salary_coverage: { from: '2029-02-01', to: '2029-02-28' } };
const mar = { entity_id: 'b', salary_coverage: { from: '2029-03-01', to: '2029-03-31' } };

it('a moved date names both paid periods once, regardless of reference shape or order', () => {
	const before = { day: '2029-01-31', entity: 'a' };
	const after = { day: '2029-02-01', entity: { id: 'b' } };
	for (const changes of [
		[before, after, before],
		[after, before]
	]) {
		expect(paidCoverage(changes, [feb, jan], true)).toEqual({
			kind: 'paid',
			periods: ['2029-01-01 – 2029-01-31', '2029-02-01 – 2029-02-28']
		});
	}
});

it('a fact that holds from a day reaches every closed month since, and none that ended before it', () => {
	const since = (day: string) =>
		paidCoverage([{ day, entity: 'b', onwards: true }], [mar, feb, jan], true);
	expect(since('2029-01-10')).toEqual({
		kind: 'paid',
		periods: ['2029-02-01 – 2029-02-28', '2029-03-01 – 2029-03-31']
	});
	expect(since('2029-03-31')).toEqual({ kind: 'paid', periods: ['2029-03-01 – 2029-03-31'] });
	expect(since('2029-04-01')).toEqual({ kind: 'unpaid' });
});

it('a partial page, a known link and an unrelated company give distinct warnings', () => {
	const changes = [{ day: '2029-02-12', entity: 'a' }];
	expect(paidCoverage(changes, [feb], true)).toEqual({ kind: 'unpaid' });
	expect(paidCoverage(changes, [feb], false)).toEqual({
		kind: 'incomplete',
		dates: ['2029-02-12']
	});
	expect(paidCoverage([{ day: null }], [], false)).toEqual({ kind: 'unpaid' });
});
