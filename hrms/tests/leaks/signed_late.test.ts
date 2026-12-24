import assert from 'node:assert/strict';
import { it } from 'vitest';
import { apply, real, world } from '../lives/world.ts';
import {
	A,
	WORKER,
	agree,
	clocked,
	entry,
	held,
	hire,
	lines,
	pay,
	put,
	rostered,
	stint
} from './kit.ts';

// A month whose terms were signed after its pay date pays nothing of its own: the month they are signed in owes all of
// it as back pay. Its days and entries are that month's all the same, and no later one's.
const back = () => {
	const life = world(real);
	hire(life, WORKER, { to: '2026-01-31' });
	pay(life, A, '2026-01');
	const own = stint(life, WORKER, { from: '2026-02-01' });
	const terms = life.rows.contract_terms?.find((row) => row.employment_id === own);
	put(life, 'contract_terms', {
		...held(life, 'contract_terms', String(terms?.id)),
		signed_on: '2026-03-05'
	});
	rostered(life, own, '2026-02-01', '2026-03-31');
	return { life, own };
};

it('a claim of a month signed for later is paid once, with its back pay', () => {
	const { life, own } = back();
	entry(life, 'claim_catalog_entry', own, 'MEDICAL_CLAIM', 100, '2026-02-10');
	assert.deepEqual(lines(pay(life, A, '2026-02')), []);
	assert.deepEqual(lines(pay(life, A, '2026-03'), 'MEDICAL_CLAIM'), ['+100 MEDICAL_CLAIM']);
});

// A stint that has ended has no later month to pay it back in: the month it ended in counts what is signed since, and the
// next run carries the difference, whether the person is back or not.
it('a month signed for after its stint ended is paid by the next run, its claim with it, and no more once they are back', () => {
	const life = world(real);
	const own = hire(life, WORKER, { from: '2026-01-12', to: '2026-01-20' });
	const terms = held(
		life,
		'contract_terms',
		String(life.rows.contract_terms?.find((row) => row.employment_id === own)?.id)
	);
	apply(life, {
		act: 'edit',
		what: 'not signed yet',
		edits: [{ model: 'contract_terms', remove: String(terms.id) }]
	});
	entry(life, 'claim_catalog_entry', own, 'MEDICAL_CLAIM', 100, '2026-01-14');
	const rehired = stint(life, WORKER, { from: '2026-03-01' });
	rostered(life, rehired, '2026-03-01', '2026-03-31');
	assert.deepEqual(lines(pay(life, A, '2026-01')), []);
	put(life, 'contract_terms', { ...terms, signed_on: '2026-02-11' });
	assert.deepEqual(lines(pay(life, A, '2026-02'), 'MEDICAL_CLAIM'), [
		'+100 MEDICAL_CLAIM [for 2026-01]'
	]);
	assert.deepEqual(lines(pay(life, A, '2026-03'), 'MEDICAL_CLAIM'), []);
});

it('a raise signed after someone left reaches every month of theirs, once', () => {
	const life = world(real);
	const own = hire(life, WORKER, { to: '2026-02-28' });
	rostered(life, own, '2026-01-01', '2026-02-28');
	pay(life, A, '2026-01');
	pay(life, A, '2026-02');
	agree(life, own, '2026-01-01', {
		signed_on: '2026-03-10',
		rate: { amount: 4000, unit: 'MONTHLY' }
	});
	// February, their last month, owes its own raise and January's as back pay
	const raised = pay(life, A, '2026-03')
		.flatMap((slip) => slip.breakdown.lines)
		.filter((line) => line.code === 'BASIC')
		.map(({ amount, period, back_pay_period }) => [amount, period, back_pay_period]);
	assert.deepEqual(raised, [
		[1000, '2026-02', undefined],
		[1000, '2026-02', '2026-01']
	]);
	assert.deepEqual(lines(pay(life, A, '2026-04')), []);
});

it('overtime of a month signed for later is paid once to someone employed before', () => {
	const { life, own } = back();
	clocked(life, own, '2026-02-11', 10, 2);
	assert.deepEqual(lines(pay(life, A, '2026-02')), []);
	assert.deepEqual(lines(pay(life, A, '2026-03'), 'OVERTIME'), ['+51.94 OVERTIME']);
});
