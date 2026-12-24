import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, byHand, entry, hire, law, lines, pay, peek } from './kit.ts';

// L1 (B4). A run takes a yearly claim limit from the law of each month, and reads no row the entitlement sync posted.
const claimed = () => {
	const life = world(real);
	entry(life, 'claim_catalog_entry', hire(life), 'MEDICAL_CLAIM', 1400, '2026-03-10');
	return life;
};

it('a claim over the yearly limit is paid up to the limit', () => {
	assert.deepEqual(lines(pay(claimed(), A, '2026-03'), 'MEDICAL_CLAIM'), ['+1000 MEDICAL_CLAIM']);
});

it('what HR added to a limit by hand is paid beside the law’s', () => {
	const life = claimed();
	byHand(life, WORKER, {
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
