import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world, type World } from '../lives/world.ts';
import { RESIGNED } from '../kit.ts';
import { A, OTHER, WORKER, agree, held, hire, law, lines, pay, put } from './kit.ts';

// A tax on the year's pay as it is handed over, assessed in the month paid. Its formula read the wages of the month paid
// but the year's totals by the month earned, so pay carried from an earlier month was taxed when it was paid and again
// by the next month that added the year up; and it could not tell carried pay from the month's own.
const TAX = 'PAID_TAX';
const hired = (tax: string) => {
	const life = world(real);
	const row = { kind: 'CONTRIBUTION', subtotal: 'NET', employer_cost_subtotal: 'NET', lookup: {} };
	law(life, {
		statutory_contribution_catalog: {
			SAVED: {
				...row,
				depends_on: [],
				employee_amount: 'return ctx.subtotals.ORDINARY_WAGES * 0.05;',
				employer_amount: 'return 0;'
			},
			[TAX]: {
				...row,
				depends_on: ['SAVED'],
				assessed: 'PAID',
				employee_amount: `const year = { ...ctx.balances.ytd, ...ctx.balances.statutory_contribution };\nconst held = (code) => (Object.hasOwn(year, code) ? year[code] : 0);\n${tax}`,
				employer_amount: 'return 0;'
			}
		}
	});
	hire(life);
	return { life, own: String(life.rows.employment?.[0]?.id) };
};
const raised = (life: World, own: string, month: string, rate: number, after: string) => {
	agree(life, own, `${month}-01`, { rate: { amount: rate, unit: 'MONTHLY' } });
	agree(life, own, `${after}-01`, { rate: { amount: 3000, unit: 'MONTHLY' } });
};
const taxes = (life: World, ...months: readonly string[]) =>
	months.map((month) => lines(pay(life, A, month), TAX));

it('pay carried from an earlier month is taxed once, in the month and the tax year that pay it', () => {
	const { life, own } = hired(
		"return Math.max(0, held('ORDINARY_WAGES') + ctx.subtotals.ORDINARY_WAGES - 3000) * 0.1 - held('PAID_TAX.employee');"
	);
	taxes(life, '2026-10');
	assert.deepEqual(taxes(life, '2026-11'), [['-300 PAID_TAX']]);
	raised(life, own, '2026-11', 4000, '2026-12');
	assert.deepEqual(taxes(life, '2026-12'), [['-400 PAID_TAX']]);
	raised(life, own, '2026-12', 5000, '2027-01');
	// 3,000 of January and 2,000 for December: the new year's first 3,000 are free, and nothing is charged for December
	assert.deepEqual(taxes(life, '2027-01', '2027-02'), [['-200 PAID_TAX'], ['-300 PAID_TAX']]);
});

it('its formula tells carried pay from the month’s own, and sees what the other schemes took in the month', () => {
	const { life, own } = hired(
		"const back = (code) => (Object.hasOwn(ctx.back_pay, code) ? ctx.back_pay[code] : 0);\nreturn back('ORDINARY_WAGES') + back('SAVED.employee') + ctx.statutory.SAVED.employee / 1000;"
	);
	assert.deepEqual(taxes(life, '2026-01'), [['-0.15 PAID_TAX']]);
	raised(life, own, '2026-01', 5000, '2026-02');
	// 2,000 for January and the 100 saved of it, beside the 250 saved in February
	assert.deepEqual(taxes(life, '2026-02', '2026-03'), [['-2100.25 PAID_TAX'], ['-0.15 PAID_TAX']]);
});

it('pay carried for someone who has left is taxed too, and the next run leaves it as it is', () => {
	const { life, own } = hired(
		"return Math.max(0, held('ORDINARY_WAGES') + ctx.subtotals.ORDINARY_WAGES - 3000) * 0.1 - held('PAID_TAX.employee');"
	);
	// someone else keeps the group's runs going
	hire(life, OTHER);
	const stood = held(life, 'employment', own);
	taxes(life, '2026-01');
	put(life, 'employment', {
		...stood,
		effective_range: { from: '2025-01-01', to: '2026-02-28' },
		ending: { ...RESIGNED, encash_leave: false }
	});
	taxes(life, '2026-02');
	agree(life, own, '2026-02-01', { rate: { amount: 5000, unit: 'MONTHLY' } });
	const theirs = (slips: ReturnType<typeof pay>) =>
		lines(
			slips.filter((slip) => slip.employee_id === WORKER),
			'BASIC',
			TAX
		);
	assert.deepEqual(theirs(pay(life, A, '2026-03')), ['-200 PAID_TAX', '+2000 BASIC [for 2026-02]']);
	assert.deepEqual(theirs(pay(life, A, '2026-04')), []);
});
