import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, entry, hire, law, lines, pay, peek, posted } from './kit.ts';

// L1 (B4). A yearly claim limit reaches a run through the ledger row the entitlement sync wrote on an earlier day. The
// sync posts the limit of the year that holds today and never one that has ended, so a limit corrected in the law after
// the year is over leaves that year's closed months as they were.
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

it.fails(
	'L1: a claim limit corrected in the law after its year has ended reaches that year’s closed months',
	() => {
		const life = claimed();
		pay(life, A, '2026-03');
		law(life, { claim_catalog: { MEDICAL_CLAIM: { lookup: { annual_limit: 1500 } } } });
		assert.deepEqual(lines(peek(life, A, '2027-01'), 'MEDICAL_CLAIM'), [
			'+400 MEDICAL_CLAIM [for 2026-03]'
		]);
	}
);
