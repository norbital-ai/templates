import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, entry, hire, id, law, lines, pay, peek, posted, put } from './kit.ts';

// L1 (B4). A run takes a yearly claim limit from the law of each month, never from the ledger row the entitlement sync
// wrote on an earlier day. The sync posts the limit of the year that holds today and never one that has ended, so its
// row would keep a year's closed months as they were when the limit is corrected in the law after the year is over.
const claimed = () => {
	const life = world(real);
	entry(life, 'claim_catalog_entry', hire(life), 'MEDICAL_CLAIM', 1400, '2026-03-10');
	// the limit as the sync posted it while 2026 was the year
	posted(life, WORKER, {
		account: 'claim',
		code: 'MEDICAL_CLAIM',
		period: 'ZX.Y.2026-01-01',
		measure: 'limit',
		amount: 1000
	});
	return life;
};

it('a claim over the yearly limit is paid up to the limit', () => {
	assert.deepEqual(lines(pay(claimed(), A, '2026-03'), 'MEDICAL_CLAIM'), ['+1000 MEDICAL_CLAIM']);
});

it('what HR added to a limit by hand is paid beside the law’s', () => {
	const life = claimed();
	const own = id();
	put(life, 'ledger_entry', {
		id: own,
		balance_id: { employee_id: WORKER },
		source: `manual:${own}`,
		operation: 'ADD',
		account: 'claim',
		code: 'MEDICAL_CLAIM',
		period: 'ZX.Y.2026-01-01',
		measure: 'limit',
		amount: 200,
		effective_on: '2026-02-01'
	});
	assert.deepEqual(lines(pay(life, A, '2026-03'), 'MEDICAL_CLAIM'), ['+1200 MEDICAL_CLAIM']);
});

it('L1: a claim limit corrected in the law after its year has ended reaches that year’s closed months', () => {
	const life = claimed();
	pay(life, A, '2026-03');
	law(life, { claim_catalog: { MEDICAL_CLAIM: { lookup: { annual_limit: 1500 } } } });
	assert.deepEqual(lines(peek(life, A, '2027-01'), 'MEDICAL_CLAIM'), [
		'+400 MEDICAL_CLAIM [for 2026-03]'
	]);
});
