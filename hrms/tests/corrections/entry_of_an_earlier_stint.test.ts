import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, agree, entry, hire, id, law, lines, peek, put, stint } from '../leaks/kit.ts';

// A dated entry is judged on the stint in force on its date, never on the one the month's payslip is paid on: someone who
// left and came back within one month is still paid what the first stint was owed. The rows read the employment's range
// as a law's own do: the entry's date lies from its first day to its last.
const WITHIN =
	"const range = ctx.subject.employment.effective_range;\nif (!(ctx.entry.incurred_on >= range.from)) return false;\nif (get(range, 'to', null) != null && !(ctx.entry.incurred_on <= range.to)) return false;\nreturn true;";
const row = {
	lookup: {},
	eligibility: WITHIN,
	conversion: 'return ctx.entry.quantity;',
	description: 'Paid while the employment stands.'
};

for (const [back, when] of [
	['2026-01-20', 'ten days later'],
	['2026-01-11', 'the next day']
] as const)
	it(`an entry of a stint that ended is paid though the person came back ${when}, in the same month`, () => {
		const life = world(real);
		law(life, {
			adhoc_catalog: {
				IN_SERVICE: { ...row, subtotal: 'ADDITIONAL_WAGES', direction: 'ADD', party: 'EMPLOYEE' }
			},
			claim_catalog: { IN_SERVICE_CLAIM: { ...row, subtotal: 'NET' } }
		});
		const first = hire(life, WORKER, { to: '2026-01-10' });
		stint(life, WORKER, { from: back });
		entry(life, 'adhoc_catalog_entry', first, 'IN_SERVICE', 100, '2026-01-05');
		entry(life, 'claim_catalog_entry', first, 'IN_SERVICE_CLAIM', 40, '2026-01-05');
		assert.deepEqual(lines(peek(life, A, '2026-01'), 'IN_SERVICE', 'IN_SERVICE_CLAIM'), [
			'+100 IN_SERVICE',
			'+40 IN_SERVICE_CLAIM'
		]);
	});

it('an entry dated in no stint is judged on the stint the payslip is paid on', () => {
	const life = world(real);
	law(life, {
		adhoc_catalog: {
			IN_SERVICE: { ...row, subtotal: 'ADDITIONAL_WAGES', direction: 'ADD', party: 'EMPLOYEE' }
		}
	});
	const first = hire(life, WORKER, { to: '2026-01-10' });
	stint(life, WORKER, { from: '2026-01-20' });
	entry(life, 'adhoc_catalog_entry', first, 'IN_SERVICE', 100, '2026-01-15');
	assert.deepEqual(lines(peek(life, A, '2026-01'), 'IN_SERVICE'), []);
});

/** A leave row that pays by the terms and the service of the stint its day falls in, and one such day on 5 January. */
const dayOff = (life: ReturnType<typeof world>, employment: string, paid_share: string) => {
	law(life, { leave_catalog: { BY_STINT: { subtotal: 'NET', paid_share, lookup: {} } } });
	put(life, 'leave_catalog_entry', {
		id: id(),
		employment_id: employment,
		catalog_code: 'BY_STINT',
		encashment: false,
		leave_catalog_entry_day: ['AM', 'PM'].map((part) => ({
			id: id(),
			incurred_on: '2026-01-05',
			part
		}))
	});
	return lines(peek(life, A, '2026-01'), 'BY_STINT');
};

it('a leave day pays its share by the terms in force on it, not by those of the end of the month', () => {
	const life = world(real);
	const own = hire(life, WORKER);
	agree(life, own, '2026-01-20', { statutory_work_category: 'NON_MANUAL' });
	assert.deepEqual(
		dayOff(
			life,
			own,
			"return ctx.subject.employment.terms.statutory_work_category === 'MANUAL_LABOUR' ? 1 : 0;"
		),
		[]
	);
});

it('a leave day of a stint that ended pays its share by that stint’s service, though the person came back', () => {
	const life = world(real);
	const first = hire(life, WORKER, { to: '2026-01-10' });
	stint(life, WORKER, { from: '2026-01-20' });
	assert.deepEqual(
		dayOff(
			life,
			first,
			'return calendar_completed_months(ctx.subject.employment.service_started_on, ctx.as_of) >= 12 ? 1 : 0;'
		),
		[]
	);
});

it('an entry dated before a change of terms in the month someone leaves still reads their last day', () => {
	const life = world(real);
	law(life, {
		adhoc_catalog: {
			ON_LEAVING: {
				...row,
				eligibility: "return get(ctx.subject.employment, 'effective_range.to', null) !== null;",
				subtotal: 'ADDITIONAL_WAGES',
				direction: 'ADD',
				party: 'EMPLOYEE'
			}
		}
	});
	const own = hire(life, WORKER, { to: '2026-01-25' });
	agree(life, own, '2026-01-20', { statutory_work_category: 'NON_MANUAL' });
	entry(life, 'adhoc_catalog_entry', own, 'ON_LEAVING', 100, '2026-01-05');
	assert.deepEqual(lines(peek(life, A, '2026-01'), 'ON_LEAVING'), ['+100 ON_LEAVING']);
});

/** Rows priced on the wage: two months of it, as severance is, and a day of it, as pay in place of notice is. */
const onTheWage = (life: ReturnType<typeof world>) =>
	law(life, {
		adhoc_catalog: Object.fromEntries(
			[
				['SEVERANCE', 'return ctx.month_wage * 2;'],
				['DAY_OF_NOTICE', 'return ctx.day_rate * ctx.entry.quantity;']
			].map(([code, conversion]) => [
				code,
				{
					lookup: {},
					conversion,
					description: 'Priced on the wage.',
					subtotal: 'ADDITIONAL_WAGES',
					direction: 'ADD',
					party: 'EMPLOYEE'
				}
			])
		)
	});
const owedOn = (life: ReturnType<typeof world>, employment: string, on: string) => {
	entry(life, 'adhoc_catalog_entry', employment, 'SEVERANCE', 1, on);
	entry(life, 'adhoc_catalog_entry', employment, 'DAY_OF_NOTICE', 1, on);
	return lines(peek(life, A, '2026-01'), 'SEVERANCE', 'DAY_OF_NOTICE');
};
/** What the same entries come to for someone on a wage all month. */
const allMonthOn = (rate: number) => {
	const life = world(real);
	onTheWage(life);
	return owedOn(life, hire(life, WORKER, { rate }), '2026-01-10');
};

it('severance and a day in place of notice are priced on the wage of the stint they end, though the person came back on more', () => {
	const life = world(real);
	onTheWage(life);
	const first = hire(life, WORKER, { to: '2026-01-10', rate: 2600 });
	stint(life, WORKER, { from: '2026-01-20', rate: 5200 });
	const owed = owedOn(life, first, '2026-01-10');
	assert.equal(owed[0], '+5200 SEVERANCE');
	assert.deepEqual(owed, allMonthOn(2600));
});

for (const [on, rate, when] of [
	['2026-01-10', 2600, 'before a raise takes the old wage'],
	['2026-01-20', 5200, 'from the raise on takes the new one']
] as const)
	it(`an entry dated ${when}`, () => {
		const life = world(real);
		onTheWage(life);
		const own = hire(life, WORKER, { rate: 2600 });
		agree(life, own, '2026-01-16', { rate: { amount: 5200, unit: 'MONTHLY' } });
		assert.deepEqual(owedOn(life, own, on), allMonthOn(rate));
	});
