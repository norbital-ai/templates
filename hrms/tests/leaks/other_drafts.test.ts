// L15, and RFC 0013 8.1. A draft's figures count the months of every open run before it: another pay group's months
// start at that group's first draft, and its own at its earliest one while none is closed. Making or deleting such a
// draft is a change to what this one is worked out from, and nothing works it out again.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { HARD_LAW } from '../lives/world.ts';
import { PAY_GROUP, lawWith, pack, packTerms, uuid, workspace } from '../kit.ts';
import { dropped, ownLines, run, settled } from '../pay_kit.ts';

const NOW = '2026-03-05T02:00:00.000Z';
const OTHER_GROUP = uuid(9);
// a tax on the year so far: what a month takes depends on the months counted before it
const seed = lawWith(pack('ZX', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
	statutory_contribution_catalog: {
		TAX: { employee_amount: HARD_LAW.statutory_contribution_catalog.TAX.employee_amount }
	}
});
/** The same person, paid by another group of the company until the end of March. */
const moved = {
	...seed,
	pay_group: (seed.pay_group ?? []).flatMap((row) => [
		row,
		{ ...row, id: OTHER_GROUP, name: 'Other' }
	]),
	contract_terms: (seed.contract_terms ?? []).flatMap((row) => [
		{ ...row, pay_group_id: OTHER_GROUP },
		{
			id: uuid(16),
			employment_id: row.employment_id ?? null,
			effective_from: '2026-04-01',
			pay_group_id: PAY_GROUP
		}
	])
};
/** The draft's payslip is what a pass over it makes of it now. */
const upToDate = (t: Kit, draft: { readonly id: Id<'payroll_run'> }, period: string) =>
	Effect.gen(function* () {
		const stored = yield* ownLines(t, period);
		yield* (yield* t.as(t.admin)).run('payroll_calculation', { run: draft.id }, JobResult);
		yield* settled(t);
		assert.deepEqual(stored, yield* ownLines(t, period));
	});

it.live.fails(
	'L15: a draft follows another pay group’s draft made or deleted for the months before it',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const june = yield* run(t, '2026-06', PAY_GROUP);
			const other = yield* run(t, '2026-01', OTHER_GROUP);
			yield* upToDate(t, june, '2026-06');
			yield* dropped(t, other);
			yield* upToDate(t, june, '2026-06');
		}).pipe(Effect.provide(workspace({ seed: moved, now: NOW })))
);

it.live.fails(
	'8.1: a draft follows one made or deleted for an earlier month of its group, before the group has closed any',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const march = yield* run(t, '2026-03');
			const january = yield* run(t, '2026-01');
			yield* upToDate(t, march, '2026-03');
			yield* dropped(t, january);
			yield* upToDate(t, march, '2026-03');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
