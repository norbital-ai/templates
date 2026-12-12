import { expect, it } from '@effect/vitest';
import { paidCoverage } from '../../src/lib/ui/payroll/paid_period.svelte.ts';

const jan = { entity_id: { id: 'a' }, salary_coverage: { from: '2029-01-01', to: '2029-01-31' } };
const feb = { entity_id: 'b', salary_coverage: { from: '2029-02-01', to: '2029-02-28' } };

it('a moved date names both paid periods once, regardless of reference shape or order', () => {
	const before = { day: '2029-01-31', entity: 'a' };
	const after = { day: '2029-02-01', entity: { id: 'b' } };
	for (const changes of [
		[before, after, before],
		[after, before]
	]) {
		expect(paidCoverage(changes, [feb, jan], true, false)).toEqual({
			kind: 'paid',
			periods: ['2029-01-01 – 2029-01-31', '2029-02-01 – 2029-02-28']
		});
	}
});

it('a partial page, a known link and an unrelated company give distinct warnings', () => {
	const changes = [{ day: '2029-02-12', entity: 'a' }];
	expect(paidCoverage(changes, [feb], true, false)).toEqual({ kind: 'unpaid' });
	expect(paidCoverage(changes, [feb], false, false)).toEqual({
		kind: 'incomplete',
		dates: ['2029-02-12']
	});
	expect(paidCoverage(changes, [], true, true)).toEqual({ kind: 'linked', dates: ['2029-02-12'] });
	expect(paidCoverage([{ day: null }], [], false, false)).toEqual({ kind: 'unpaid' });
});
