// A run seals every row it prices, however many: a month of no-pay leave for a large workforce is more than one page of
// leave slots, and each is sealed, so no later run pays it again. Synthetic: the `ZZ` law; no figure is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect } from 'effect';
import { ENTITY, pack, packTerms, storedQuery, uuid, workspace } from '../kit.ts';

const PERIOD = '2026-12';
const NOW = '2027-01-05T02:00:00.000Z';
// the month's weekdays: 23 of them, two slots each
const WEEKDAYS: string[] = [];
for (
	let at = DateTime.makeUnsafe('2026-12-01');
	DateTime.formatIsoDate(at) <= '2026-12-31';
	at = DateTime.add(at, { days: 1 })
)
	if (![0, 6].includes(new Date(`${DateTime.formatIsoDate(at)}T00:00:00.000Z`).getUTCDay()))
		WEEKDAYS.push(DateTime.formatIsoDate(at));
// 220 people × 23 days × 2 slots: 10,120 slots, past one read's 10,000 rows
const PEOPLE = Array.from({ length: 220 }, (_, at) => 10_000 + at * 10);

const seed = (() => {
	const base = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3120), {}, [], []);
	const [user] = base.sys_user ?? [];
	const [profile] = base.employee_profile ?? [];
	const [stint] = base.employment ?? [];
	const [terms] = base.contract_terms ?? [];
	const [parameters] = base.statutory_parameters ?? [];
	const many = <R>(row: (n: number) => R) => PEOPLE.map(row);
	return {
		...base,
		sys_user: many((n) => ({ ...user, id: uuid(n), email: `p${n}@example.test` })),
		employee_profile: many((n) => ({ ...profile, id: uuid(n + 1), user_id: uuid(n) })),
		employee_balance: many((n) => ({ id: uuid(n + 2), employee_id: uuid(n + 1), account: {} })),
		employment: many((n) => ({
			...stint,
			id: uuid(n + 3),
			employee_id: uuid(n + 1),
			employee_number: `W${n}`
		})),
		contract_terms: many((n) => ({ ...terms, id: uuid(n + 4), employment_id: uuid(n + 3) })),
		statutory_parameters: many((n) => ({
			...parameters,
			id: uuid(n + 5),
			employment_id: uuid(n + 3)
		})),
		// each person's month of no-pay leave, every weekday in two slots
		leave_catalog_entry: many((n) => ({
			id: uuid(n + 6),
			entity_id: ENTITY,
			employment_id: uuid(n + 3),
			catalog_code: 'NPL'
		})),
		leave_catalog_entry_day: PEOPLE.flatMap((n, person) =>
			WEEKDAYS.flatMap((date, day) =>
				(['AM', 'PM'] as const).map((part, slot) => ({
					id: uuid(1_000_000 + person * 100 + day * 2 + slot),
					leave_entry_id: uuid(n + 6),
					incurred_on: date,
					part
				}))
			)
		)
	};
})();

describe('a run that prices more than one page of rows', () => {
	it.live('seals every one of them', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.create': [{ entity_id: ENTITY, period: PERIOD, kind: 'ON_CYCLE' }]
			});
			const { leave_catalog_entry_day: open } = yield* storedQuery(t, {
				leave_catalog_entry_day: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
			});
			assert.equal(PEOPLE.length * WEEKDAYS.length * 2, 10_120);
			assert.deepEqual(
				open.rows.map((row) => row.id),
				[],
				'a slot the run priced and left unsealed would be paid again'
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
