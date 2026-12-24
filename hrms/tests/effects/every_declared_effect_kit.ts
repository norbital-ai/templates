// Shared helpers for sweeping every declared effect across every jurisdiction pack.
import type { Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import {
	periodKey,
	windowOf
} from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { lawAt, pack, packTerms, uuid } from '../kit.ts';

export const NOW = '2026-11-06T02:00:00.000Z';
export const EMPLOYMENT = idOf('employment', uuid(6));
export const ON = '2026-11-02';
export const EXAMPLES = [
	['ZZ', 'Asia/Kuala_Lumpur'],
	['ZC', 'Europe/London'],
	['ZM', 'Asia/Tokyo']
] as const;
export type Seed = ReturnType<typeof pack>;

export const seedOf = (code: string, zone: string): Seed => {
	const seed = pack(code, zone, packTerms(5000), {}, [], []);
	// every row has days in the window the entries below fall in
	const leave = Object.fromEntries(
		lawAt(code, ON).rows.leave_catalog.map((row) => [
			row.code,
			{
				[periodKey(code, windowOf(objectValue(row.lookup ?? {})), String(ON), '2025-01-01')]: {
					entitled: 100
				}
			}
		])
	);
	return {
		...seed,
		employee_balance: (seed.employee_balance ?? []).map((row) => ({
			...row,
			account: { leave: { ...leave } }
		}))
	};
};
/** A rule may refuse a bare entry. What must never fail is an effect's own expression. */
export const attempt = (
	t: Kit,
	code: unknown,
	write: Effect.Effect<unknown, unknown>,
	failed: string[]
) =>
	write.pipe(
		Effect.andThen(
			t.run_due().pipe(
				Effect.catchTag('RunsFailed', ({ runs }) =>
					Effect.sync(() => {
						for (const run of runs) failed.push(`${String(code)}: ${run.automation}: ${run.error}`);
					})
				)
			)
		),
		Effect.catch((error) =>
			Effect.sync(() => {
				if (/\.effects|\.condition|Missing or unavailable|crossings/.test(String(error)))
					failed.push(`${String(code)}: ${String(error).slice(0, 200)}`);
			})
		)
	);
