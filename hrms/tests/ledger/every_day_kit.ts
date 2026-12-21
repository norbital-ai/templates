// The amount a person is owed is right at any moment: one person under a fixture law, a year and more through the real
// sync. Two files walk it, a newcomer's first year and a long-server's, so both run at once.
// The walk looks at every day its balance can move, and at a seeded few where nothing should: the days HR records a
// fact (a child, a gender, an event, terms or parameters dated ahead, a day of leave today or in a year not opened yet)
// and the day after each, the day what was dated ahead takes effect and the day before it, each turn of the year and
// of the hire's service year with the day before it, and a sample of quiet days. On each, what is due runs, and then a
// sync started by hand must find nothing to write: the balance already holds what it would say; after HR's record the
// same holds once its own sync has run. No leave year ever has more annual leave taken of it than it holds by that day.
// Nothing here states a country's figure: the sync is asked whether it agrees with itself. The breadth of what may be
// recorded of a person is `entitlement_fuzz.test.ts`'s, through the sync's pure path.
// Replay with HR_SEED=<n>; look at more days with HR_RECORDS=<n> (days HR records on) and HR_QUIET=<n>.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect } from 'effect';
import { openedBy } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { addDays } from '../../src/lib/foundation.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import {
	ENTITY,
	accountsIn,
	fixtureCodes,
	lawAt,
	leaveCreate,
	ledgerRows,
	pack,
	packTerms,
	recordEvents,
	storedQuery,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const SEED = Number(process.env['HR_SEED'] ?? 5);
const RECORDS = Number(process.env['HR_RECORDS'] ?? 4);
const QUIET = Number(process.env['HR_QUIET'] ?? 2);
/** The walk: from its first day, a year and more. */
const FIRST = '2026-02-03';
const DAYS = 400;
const LAST = addDays(FIRST, DAYS - 1);
const EMPLOYMENT = idOf('employment', uuid(6));
/** mulberry32: the same draws for a seed everywhere. */
const dice = (seed: number) => {
	let state = seed;
	const next = () => {
		let t = (state += 0x6d2b79f5);
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return { next, below: (count: number) => Math.floor(next() * count) };
};
type Seed = ReturnType<typeof pack>;
/** The pack's one person, hired on `from`: their first rows are dated with it. */
const hiredOn = (seed: Seed, from: string, gender: string): Seed => ({
	...seed,
	employment: (seed.employment ?? []).map((row) => ({
		...row,
		service_started_on: from,
		effective_range: { from, to: null }
	})),
	contract_terms: (seed.contract_terms ?? []).map((row) => ({ ...row, effective_from: from })),
	statutory_parameters: (seed.statutory_parameters ?? []).map((row) => ({
		...row,
		effective_from: from
	})),
	employee_profile: (seed.employee_profile ?? []).map((row) => ({ ...row, gender }))
});
/** An act HR may be refused (a rule, a balance, a rest day): that is an answer, and nothing was written. */
const tried = <A, E extends { readonly _tag: string }, R>(act: Effect.Effect<A, E, R>) =>
	act.pipe(
		Effect.asVoid,
		Effect.catchIf(
			(failure) => failure._tag === 'ActRefused',
			() => Effect.void
		)
	);

/** Each law's walk for one kind of person: hired within the last 200 days, or up to some years back. */
export const everyDay = (who: 'newcomer' | 'long-server') => {
	for (const code of fixtureCodes())
		it.live(
			`${code}: ${DAYS} days, on each day its balance can move, with what HR records along the way`,
			() => {
				const roll = dice(SEED * 7919 + code.charCodeAt(0) * 131 + code.charCodeAt(1) + who.length);
				// a first year, or a later band and its turn
				const hired = addDays(
					FIRST,
					-(who === 'newcomer' ? roll.below(200) : 400 + roll.below(2400))
				);
				const seed = hiredOn(
					pack(code, 'Asia/Kuala_Lumpur', packTerms(4000), {}, [], []),
					hired,
					roll.next() < 0.5 ? 'MALE' : 'FEMALE'
				);
				const kinds = [
					...new Set(
						lawAt(code, FIRST).rows.leave_catalog.flatMap((row) =>
							Object.keys(openedBy(objectValue(row.lookup)))
						)
					)
				];
				return Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const [person] = (yield* storedQuery(t, { employee_profile: { limit: 1 } }))
						.employee_profile.rows;
					assert.ok(person !== undefined);
					const events: { kind: string; on: string }[] = [];
					/** What is due runs; the sync itself never fails (the weekly research needs a model no test gives it). */
					const due = (day: string) =>
						t.run_due().pipe(
							Effect.map(({ failed }) =>
								assert.deepEqual(
									failed.filter((run) => run.automation === 'ledger'),
									[],
									`the sync failed on ${day}`
								)
							)
						);
					/** What a sync started this instant would write: nothing, if the balance is right. */
					const agrees = (when: string) =>
						Effect.gen(function* () {
							const before = (yield* ledgerRows(t)).length;
							yield* syncAll(t);
							const ledger = yield* ledgerRows(t);
							assert.deepEqual(
								ledger
									.slice(before)
									.map((row) => [row.code, row.period, row.measure, row.operation, row.amount]),
								[],
								`${code} seed ${SEED}, ${who} hired ${hired}: the balance was not what a sync says ${when}`
							);
							// and no leave year has had more annual leave taken of it by today than it holds today
							const today = t.clock.now().slice(0, 10);
							for (const [period, held] of Object.entries(
								(yield* accountsIn(t)).leave?.['ANNUAL_LEAVE'] ?? {}
							)) {
								const posted = ledger.filter(
									(row) => row.code === 'ANNUAL_LEAVE' && row.period === period
								);
								for (const measure of ['entitled', 'carried', 'used'] as const) {
									const expected = posted
										.filter((row) => row.measure === measure)
										.reduce(
											(sum, row) =>
												sum + (row.operation === 'DEDUCT' ? -1 : 1) * Number(row.amount),
											0
										);
									assert.ok(
										Math.abs((held[measure] ?? 0) - expected) < 1e-8,
										`${code} seed ${SEED}, ${period}, ${measure} after ${when}: ledger ${expected} differs from balance`
									);
								}
								const taken = ledger
									.filter(
										(row) =>
											row.code === 'ANNUAL_LEAVE' &&
											row.period === period &&
											row.measure === 'used' &&
											row.effective_on <= today
									)
									.reduce(
										(total, row) =>
											total + (row.operation === 'DEDUCT' ? -1 : 1) * Number(row.amount),
										0
									);
								assert.ok(
									taken <= (held['entitled'] ?? 0) + (held['carried'] ?? 0) + 1e-8,
									`${code} seed ${SEED}, ${who} hired ${hired}: ${taken} days of annual leave taken of ${period} ${when}, which holds ${JSON.stringify(held)}`
								);
							}
						});
					/** The days still to look at; a fact dated ahead adds its own and the day before it. */
					const ahead = new Set<string>();
					const watch = (on: string) => {
						for (const day of [addDays(on, -1), on])
							if (day > t.clock.now().slice(0, 10) && day <= LAST) ahead.add(day);
					};
					/** One fact HR records on a day; its own sync follows. */
					const records = (day: string) => {
						const nextMonth = `${addDays(`${day.slice(0, 8)}01`, 32).slice(0, 8)}01`;
						switch (roll.below(6)) {
							case 0:
								return admin.act({
									'dependant.create': [
										{
											employee_id: person.id,
											relation: 'CHILD',
											born_on: PlainDate.unsafe(addDays(day, -roll.below(1100)))
										}
									]
								});
							case 1:
								// the record as it stands now: an earlier change moved its revision
								return storedQuery(t, { employee_profile: { limit: 1 } }).pipe(
									Effect.flatMap(({ employee_profile }) => {
										const [target] = employee_profile.rows;
										assert.ok(target !== undefined);
										return admin.act({
											'employee_profile.update': [
												{ target, set: { gender: roll.next() < 0.5 ? 'MALE' : 'FEMALE' } }
											]
										});
									})
								);
							case 2: {
								const kind = kinds[roll.below(kinds.length)];
								if (kind === undefined) return Effect.void;
								const on = addDays(day, roll.below(120) - 60);
								events.push({ kind, on });
								watch(on);
								return recordEvents(t, events);
							}
							case 3:
								watch(nextMonth);
								return admin.act({
									'contract_terms.create': [
										{
											employment_id: EMPLOYMENT,
											effective_from: PlainDate.unsafe(nextMonth),
											annual_leave_carry_limit_days: roll.below(8)
										}
									]
								});
							case 4:
								watch(nextMonth);
								return admin.act({
									'statutory_parameters.create': [
										{
											employment_id: EMPLOYMENT,
											effective_from: PlainDate.unsafe(nextMonth),
											parameters: { marital_status: roll.next() < 0.5 ? 'MARRIED' : 'SINGLE' }
										}
									]
								});
							default: {
								// a day of annual leave: today's, or one up to a year ahead, in a leave year not opened yet
								const taken = roll.next() < 0.4 ? day : addDays(day, 1 + roll.below(400));
								watch(taken);
								return admin.act({
									'leave_catalog_entry.create': [
										leaveCreate({
											entity_id: ENTITY,
											employment_id: EMPLOYMENT,
											catalog_code: 'ANNUAL_LEAVE',
											days: wholeDays(taken)
										})
									]
								});
							}
						}
					};
					// the days HR records a fact, seeded, and the day after each
					const recorded = new Set<string>(
						Array.from({ length: RECORDS }, () => addDays(FIRST, 1 + roll.below(DAYS - 1)))
					);
					for (const day of [FIRST, ...recorded]) ahead.add(day).add(addDays(day, 1));
					// each turn of the year and of the hire's service year, and the day before it
					const turns = Array.from({ length: 12 }, (_, years) =>
						DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(hired), { years }))
					);
					for (const day of [...turns, '2027-01-01']) watch(day);
					// quiet days, where nothing should move
					for (let n = 0; n < QUIET; n++) ahead.add(addDays(FIRST, 1 + roll.below(DAYS - 1)));
					/** The next day to look at after this one. */
					const after = (day: string): string | undefined =>
						[...ahead].filter((next) => next > day).toSorted()[0];
					yield* syncAll(t);
					for (let day = after(addDays(FIRST, -1)); day !== undefined; day = after(day)) {
						// the first second of the day, as the workspace's own clock turns to it
						t.clock.set(`${day}T00:00:01.000Z`);
						yield* due(day);
						yield* agrees(`as ${day} begins`);
						if (recorded.has(day)) {
							yield* tried(records(day));
							yield* due(day);
							yield* agrees(`after HR's record of ${day}`);
						}
					}
				}).pipe(Effect.provide(workspace({ seed, now: `${FIRST}T00:00:01.000Z` })));
			}
		);
};
