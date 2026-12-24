import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world, type World } from '../lives/world.ts';
import {
	A,
	B,
	SISTER_GROUP,
	WORKER,
	agree,
	clocked,
	hire,
	id,
	lines,
	pay,
	put,
	rostered,
	stint
} from './kit.ts';

// L2 (B3). Group A attends the salary month; group B, on a cutoff of 21, attends from the 21st to the 20th. Someone
// moved from one to the other on 1 June has days late in May that both groups' months take for their own, or neither
// does. Each day belongs to one month of one group: whichever it is, the months together pay it once.
const moved = (from: string, to: string) => {
	const life = world(real);
	const own = hire(life, WORKER, { group: from });
	agree(life, own, '2026-06-01', { pay_group_id: to });
	rostered(life, own, '2026-04-01', '2026-07-31');
	return { life, own };
};
const paid = (life: World, from: string, to: string, code: string) =>
	lines(
		[...pay(life, from, '2026-05'), ...pay(life, to, '2026-06'), ...pay(life, to, '2026-07')],
		code
	);

it('overtime late in May is paid once to someone who stays in their pay group', () => {
	const { life, own } = moved(A, A);
	clocked(life, own, '2026-05-27', 10, 2);
	assert.deepEqual(paid(life, A, A, 'OVERTIME'), ['+51.94 OVERTIME']);
});

for (const [from, to, way] of [
	[A, B, 'to a later cutoff'],
	[B, A, 'to an earlier cutoff']
] as const) {
	it(`L2: overtime worked before a move ${way} is paid once`, () => {
		const { life, own } = moved(from, to);
		clocked(life, own, '2026-05-27', 10, 2);
		assert.deepEqual(paid(life, from, to, 'OVERTIME'), ['+51.94 OVERTIME']);
	});
	it(`L2: a day missed before a move ${way} is docked once`, () => {
		const { life, own } = moved(from, to);
		clocked(life, own, '2026-05-27', 0);
		assert.deepEqual(paid(life, from, to, 'PRORATED'), ['-96.77 PRORATED']);
	});
	it(`L2: a loan instalment dated before a move ${way} is taken once`, () => {
		const { life, own } = moved(from, to);
		const loan = id();
		put(life, 'loan_catalog_entry', {
			id: loan,
			employment_id: own,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 300,
			repayment_period: { from: '2026-05-25', to: '2026-05-25' }
		});
		put(life, 'loan_catalog_entry_repayment', {
			id: id(),
			employment_id: own,
			loan_id: loan,
			paid_on: '2026-05-25',
			amount: 300
		});
		assert.deepEqual(paid(life, from, to, 'LOAN_RECOVERY_FESTIVE_ADVANCE'), [
			'-300 LOAN_RECOVERY_FESTIVE_ADVANCE'
		]);
	});
}

// a stint that ended is the month's of its own pay group, and the days of the next one are its own group's
for (const [group, where] of [
	[B, 'another pay group'],
	[SISTER_GROUP, 'the sister company']
] as const)
	it(`overtime after a last day is paid once to someone taken on by ${where} in the same month`, () => {
		const life = world(real);
		hire(life, WORKER, { to: '2026-05-08' });
		const next = stint(life, WORKER, { from: '2026-05-11', group });
		rostered(life, next, '2026-05-11', '2026-06-30');
		clocked(life, next, '2026-05-13', 10, 2);
		clocked(life, next, '2026-05-27', 10, 2);
		const paid = [A, group].flatMap((by) => pay(life, by, '2026-05'));
		assert.deepEqual(
			[lines(paid, 'OVERTIME').length, lines(pay(life, group, '2026-06'), 'OVERTIME').length],
			group === B ? [1, 1] : [1, 0]
		);
	});
