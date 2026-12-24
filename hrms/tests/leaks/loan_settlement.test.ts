// L7 and L8 (B6). A leaver's loan is settled by the stint's own write, whoever makes it, and the settlement follows the
// last day: no sheet plans it. What is settled is the principal less what closed months took, as the records now stand:
// a mark says which run reached an instalment, not what the closed months have taken.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, current, endStint, pack, packTerms, uuid, workspace } from '../kit.ts';
import { ownLines, paidInAll, pay, run, settled } from '../pay_kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const TAKEN = 'LOAN_RECOVERY_FESTIVE_ADVANCE/EMPLOYEE';
const LOAN = uuid(300);
const FEBRUARY = idOf('loan_catalog_entry_repayment', uuid(301));
/** A loan of 900, repaid 300 on the 25th of February, March and April. */
const seed = {
	...pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []),
	loan_catalog_entry: [
		{
			id: LOAN,
			entity_id: ENTITY,
			employment_id: uuid(6),
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 900,
			repayment_period: { from: '2026-02-01', to: '2026-05-31' }
		}
	],
	loan_catalog_entry_repayment: ['02', '03', '04'].map((month, index) => ({
		id: uuid(301 + index),
		entity_id: ENTITY,
		employment_id: uuid(6),
		loan_id: LOAN,
		amount: 300,
		paid_on: `2026-${month}-25`
	}))
};

it.live(
	'B6: a leaver’s loan is settled whole on the last payslip, and follows the last day when it is moved',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* endStint(t, '2026-04-15', 'Resignation');
			// moved on the contract tab: a plain write of the stint
			yield* endStint(t, '2026-03-15');
			yield* settled(t);
			yield* run(t, '2026-03');
			assert.equal((yield* ownLines(t, '2026-03'))[TAKEN], -900);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'L7: a leaver’s loan is settled by what closed months took, not by the instalments a run has marked',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			// February's instalment moved to May: the next run gives it back, and the mark of the run that took it
			// stays
			yield* (yield* t.as(t.admin)).act({
				'loan_catalog_entry_repayment.update': [
					{
						target: yield* current(t, 'loan_catalog_entry_repayment', FEBRUARY),
						set: { paid_on: PlainDate.make('2026-05-25') }
					}
				]
			});
			yield* endStint(t, '2026-03-10', 'Resignation');
			yield* settled(t);
			yield* run(t, '2026-03');
			assert.equal((yield* paidInAll(t, '2026-02', '2026-03'))[TAKEN], -900);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
