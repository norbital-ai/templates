// A stint that was wholly a mistake and has been paid: its terms rows are deleted. With nothing agreed it pays nothing,
// the next run takes back what it was paid, and the stint stays for its payslips.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { RECOVERY } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { TERMS, current, refusal, workspace } from '../kit.ts';
import { EMPLOYMENT, pay, rosteredNeutral as rostered, run, slip } from '../pay_kit.ts';

describe('a stint keyed by mistake, already paid', () => {
	it.live('loses its terms: the next run takes back what it was paid, and the stint stays', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* pay(t, '2026-01');
			// the stint holds a payslip: it cannot be deleted
			yield* refusal(
				admin.delete.employment([{ target: yield* current(t.stored_query.employment, EMPLOYMENT) }])
			);
			yield* admin.delete.contract_terms([
				{ target: yield* current(t.stored_query.contract_terms, idOf('contract_terms', TERMS)) }
			]);
			yield* run(t, '2026-02');
			const { payslip, employment } = yield* Effect.all(
				{
					payslip: t.stored_query.payslip({ name: 'facts', limit: 10 }),
					employment: t.stored_query.employment({ name: 'row', limit: 10 })
				},
				{ concurrency: 'unbounded' }
			);
			const paid = Number(
				payslip.rows.find((row) => row.payroll_run_id?.period === '2026-01')?.net_pay
			);
			const february = yield* slip(t, '2026-02');
			assert.ok(paid > 0);
			assert.equal(february.net, 0);
			// all of it, owed on a payslip that has nothing to take it from
			assert.equal(february.breakdown.lines.find((line) => line.code === RECOVERY)?.amount, paid);
			assert.equal(employment.rows.length, 1);
		}).pipe(
			Effect.provide(
				workspace({ seed: rostered(['2026-01', '2026-02']), now: '2026-03-02T02:00:00.000Z' })
			)
		)
	);
});
