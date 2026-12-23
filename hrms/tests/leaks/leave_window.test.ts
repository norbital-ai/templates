// B4, for a leave window. A leave entry posts the days it took under the window its day fell in when it was written,
// and nothing posts them again. A change of law dated in the past that moves the row's window leaves those days under
// the old key, so the exit a closed month settled is never worked out on the window the law now gives it.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	endStint,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';
import { ownLines, pay, run } from '../pay_kit.ts';

// thirteen days of annual leave a calendar year, paid out at a twenty-sixth of the month's wage a day
const seed = pack('ZC', 'Asia/Kuala_Lumpur', packTerms(2600), {}, [], []);

it.live.fails(
	'B4: a law change dated in the past that moves a leave row’s window reaches the closed month that settled an exit',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* syncAll(t);
			yield* admin.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'ANNUAL_LEAVE',
						days: wholeDays('2025-12-15', '2025-12-16')
					})
				]
			});
			t.clock.set('2026-03-05T02:00:00.000Z');
			yield* endStint(t, '2026-03-31', 'Resignation');
			yield* syncAll(t);
			// the two days were taken in the year before: the last payslip pays out all thirteen of 2026
			yield* pay(t, '2026-03');
			assert.equal((yield* ownLines(t, '2026-03'))['ANNUAL_LEAVE/EMPLOYEE'], 1300);
			// the leave year ran from April all along: the two days are of the year the exit settled, and eleven
			// were left
			yield* admin.act({
				'jurisdiction_change.create': [
					{
						jurisdiction_code: 'ZC',
						effective_from: PlainDate.make('2025-04-01'),
						law: { leave_catalog: { ANNUAL_LEAVE: { lookup: { fiscal_year_start_month: 4 } } } }
					}
				]
			});
			yield* syncAll(t);
			yield* run(t, '2026-04');
			const { payslip } = yield* storedQuery(t, {
				payslip: { where: { period: { eq: '2026-04' } }, limit: 10 }
			});
			assert.deepEqual(
				payslip.rows
					.flatMap((row) => Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown).lines)
					.filter((line) => line.code === 'ANNUAL_LEAVE')
					.map((line) => [line.period, line.direction, line.amount]),
				[['2026-03', 'DEDUCT', 200]]
			);
		}).pipe(Effect.provide(workspace({ seed, now: '2025-12-10T02:00:00.000Z' })))
);
