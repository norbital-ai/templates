import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { CalculatedPayslip } from '../../src/data/model/payroll_run/service/run_loader.ts';
import { RESIGNED } from '../kit.ts';
import { real, world, type World } from '../lives/world.ts';
import {
	A,
	B,
	SISTER_GROUP,
	WORKER,
	byHand,
	carried,
	held,
	hire,
	law,
	lines,
	pay,
	peek,
	put,
	stint
} from '../leaks/kit.ts';

// The run whose salary period holds a stint's last day settles that stint's leave, whoever the payslip is paid on: a
// stint that ended in an exit is settled from its own window, at its own day on its last day, though the person came
// back, or came back and left again, within the month. The test law's leave year is a service year, and a day of it is
// worth a twenty-sixth of the month's wage. The row grants nothing of itself: every day here is one HR added.
const LEAVE = 'ANNUAL_LEAVE';
const begin = (window: string | null = 'SERVICE_YEAR') => {
	const life = world(real);
	law(life, {
		leave_catalog: { [LEAVE]: { lookup: { window, entitlement: 'return 0;', carry: null } } }
	});
	return life;
};
const granted = (life: World, on: string, amount: number) =>
	byHand(life, WORKER, {
		account: 'leave',
		code: LEAVE,
		period: `ZX.S.${on}`,
		measure: 'entitled',
		amount,
		effective_on: on
	});
/** Someone since 2025 on 2,600 a month whose stint ended on 10 January with eight days left. */
const left = (days = 8) => {
	const life = begin();
	const first = hire(life, WORKER, { to: '2026-01-10', rate: 2600 });
	granted(life, '2026-01-01', days);
	return { life, first };
};
const ending = (life: World, stintId: string, set: object) =>
	put(life, 'employment', { ...held(life, 'employment', stintId), ending: { ...set } });
const settled = (slips: readonly CalculatedPayslip[]) =>
	slips.flatMap(({ breakdown }) =>
		(breakdown.cash_out ?? []).map((row) => [row.period, row.amount, row.on])
	);
const FIRST = ['ZX.S.2026-01-01', 8, '2026-01-10'];

it('someone who left and did not come back is paid what is left', () => {
	const { life } = left();
	const slips = peek(life, A, '2026-01');
	assert.deepEqual(lines(slips, LEAVE), ['+800 ANNUAL_LEAVE']);
	assert.deepEqual(settled(slips), [FIRST]);
});

for (const [back, when] of [
	['2026-01-20', 'ten days later'],
	['2026-01-11', 'the next day']
] as const)
	it(`back ${when}, in the same month: the stint that ended is settled at its own day, the new one keeps its leave`, () => {
		const { life } = left();
		stint(life, WORKER, { from: back, rate: 5200 });
		granted(life, back, 5);
		const slips = pay(life, A, '2026-01');
		assert.equal(slips.length, 1);
		assert.deepEqual(lines(slips, LEAVE), ['+800 ANNUAL_LEAVE']);
		assert.deepEqual(settled(slips), [FIRST]);
		// closed, the next month has nothing to put right
		const next = peek(life, A, '2026-02');
		assert.deepEqual([carried(next), settled(next)], [[], []]);
	});

for (const [group, where] of [
	[B, 'another pay group'],
	[SISTER_GROUP, 'a sister company']
] as const)
	it(`back in ${where}, in the same month: the last payslip settles the stint it pays, not the new one’s leave`, () => {
		const { life } = left();
		stint(life, WORKER, { from: '2026-01-20', group });
		granted(life, '2026-01-20', 5);
		assert.deepEqual(settled(peek(life, A, '2026-01')), [FIRST]);
		assert.deepEqual(settled(peek(life, group, '2026-01')), []);
	});

it('what the first stint took beyond what it earned is taken back though the person came back', () => {
	const { life } = left(-1);
	stint(life, WORKER, { from: '2026-01-20', rate: 5200 });
	assert.deepEqual(lines(peek(life, A, '2026-01'), LEAVE), ['-100 ANNUAL_LEAVE']);
});

/** Back on the 12th at twice the pay, and gone again on the 25th. */
const again = (life: World) =>
	stint(life, WORKER, { from: '2026-01-12', to: '2026-01-25', rate: 5200 });

it('two exits in one month: each settles its own window at its own day', () => {
	const { life } = left();
	again(life);
	granted(life, '2026-01-12', 1);
	const slips = pay(life, A, '2026-01');
	assert.equal(slips.length, 1);
	assert.deepEqual(lines(slips, LEAVE), ['+800 ANNUAL_LEAVE', '+200 ANNUAL_LEAVE']);
	assert.deepEqual(settled(slips), [FIRST, ['ZX.S.2026-01-12', 1, '2026-01-25']]);
	assert.deepEqual(peek(life, A, '2026-02'), []);
});

for (const [set, why] of [
	[{ encash_leave: false }, 'switched off by HR'],
	[{ ground: 'MISCONDUCT_DISMISSAL' }, 'refused by a dismissal for misconduct']
] as const) {
	it(`the first exit’s pay-out ${why}: only the second exit is paid`, () => {
		const { life, first } = left();
		ending(life, first, { ...RESIGNED, ...set });
		again(life);
		granted(life, '2026-01-12', 1);
		assert.deepEqual(settled(peek(life, A, '2026-01')), [['ZX.S.2026-01-12', 1, '2026-01-25']]);
	});
	it(`the first exit’s pay-out ${why}: a second stint with no leave of its own is not paid the first’s`, () => {
		const { life, first } = left();
		ending(life, first, { ...RESIGNED, ...set });
		again(life);
		assert.deepEqual(settled(peek(life, A, '2026-01')), []);
	});
}

it('back in a month already closed: the pay-out of the stint that ended is not taken back', () => {
	const { life } = left();
	assert.deepEqual(settled(pay(life, A, '2026-01')), [FIRST]);
	stint(life, WORKER, { from: '2026-01-20', rate: 5200 });
	const next = peek(life, A, '2026-02');
	assert.deepEqual([lines(next, LEAVE), settled(next)], [[], []]);
});

it('the pay-out switched on after the month is closed is carried by the next run, for the stint that ended', () => {
	const { life, first } = left();
	ending(life, first, { ...RESIGNED, encash_leave: false });
	stint(life, WORKER, { from: '2026-01-20', rate: 5200 });
	assert.deepEqual(settled(pay(life, A, '2026-01')), []);
	ending(life, first, RESIGNED);
	const next = peek(life, A, '2026-02');
	assert.deepEqual(lines(next, LEAVE), ['+800 ANNUAL_LEAVE [for 2026-01]']);
	assert.deepEqual(settled(next), [FIRST]);
});

it('a transfer in the month settles nothing', () => {
	const { life, first } = left();
	const next = stint(life, WORKER, { from: '2026-01-11', rate: 5200 });
	ending(life, first, { kind: 'transfer', to: next });
	assert.deepEqual(settled(peek(life, A, '2026-01')), []);
});

it('a leave year that holds both stints: each exit settles what its own was granted', () => {
	const life = begin(null);
	hire(life, WORKER, { to: '2026-01-10', rate: 2600 });
	granted(life, '2026-01-01', 8);
	const first = ['ZX.Y.2026-01-01', 8, '2026-01-10'];
	assert.deepEqual(settled(peek(life, A, '2026-01')), [first]);
	again(life);
	granted(life, '2026-01-12', 1);
	assert.deepEqual(settled(peek(life, A, '2026-01')), [
		first,
		['ZX.Y.2026-01-01', 1, '2026-01-25']
	]);
});

it('service credited to someone hired again brings none of a declined pay-out with it', () => {
	const life = begin();
	const first = hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
	ending(life, first, { ...RESIGNED, encash_leave: false });
	granted(life, '2026-01-01', 8);
	// credited from December 2019: the second stint's own leave year opened before the first's
	const second = stint(life, WORKER, { from: '2026-05-01', to: '2026-06-30', rate: 5200 });
	put(life, 'employment', {
		...held(life, 'employment', second),
		service_started_on: '2019-12-01'
	});
	granted(life, '2026-05-01', 2);
	assert.deepEqual(settled(peek(life, A, '2026-06')), [['ZX.S.2025-12-01', 2, '2026-06-30']]);
});

it('an exit after a transfer is paid what the whole employment left', () => {
	const life = begin();
	const first = hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
	const second = stint(life, WORKER, { from: '2026-04-01', to: '2026-06-30', rate: 5200 });
	ending(life, first, { kind: 'transfer', to: second });
	granted(life, '2026-01-01', 8);
	assert.deepEqual(settled(peek(life, A, '2026-06')), [['ZX.S.2026-01-01', 8, '2026-06-30']]);
});

for (const [set, why] of [
	[{ encash_leave: false }, 'switched off by HR'],
	[{ ground: 'MISCONDUCT_DISMISSAL' }, 'refused by a dismissal for misconduct']
] as const)
	for (const [own, what] of [
		[2, 'only what the second stint earned'],
		[0, 'nothing where the second stint earned nothing']
	] as const)
		it(`a pay-out ${why} in March, back in May and gone in June: June pays ${what}`, () => {
			const life = begin();
			const first = hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
			ending(life, first, { ...RESIGNED, ...set });
			granted(life, '2026-01-01', 8);
			assert.deepEqual(settled(pay(life, A, '2026-03')), []);
			stint(life, WORKER, { from: '2026-05-01', to: '2026-06-30', rate: 5200 });
			if (own > 0) granted(life, '2026-05-01', own);
			for (const month of ['2026-04', '2026-05']) pay(life, A, month);
			const june = pay(life, A, '2026-06');
			assert.deepEqual(lines(june, LEAVE), own === 0 ? [] : ['+400 ANNUAL_LEAVE']);
			assert.deepEqual(settled(june), own === 0 ? [] : [['ZX.S.2026-05-01', own, '2026-06-30']]);
			assert.deepEqual(settled(peek(life, A, '2026-07')), []);
		});
