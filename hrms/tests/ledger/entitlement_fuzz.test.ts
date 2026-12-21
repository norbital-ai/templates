// Generated facts for one person under each synthetic rule set, through the pure path the sync takes: the stint on a
// day, the person a leave row reads, and that day's plans. Whatever the facts (none, odd, dated ahead), every row
// answers, with a figure that can be taken; a repeat moves nothing; the open window holds what the rule says that day;
// and an event's days do not move with the day they are synced on. It asserts no country's figure.
// A failure prints the smallest person found and a replay token (`{ arbitrary: { replay } }`); more people with HR_PEOPLE=<n>.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import {
	apply,
	diff,
	eventsOf,
	openedBy,
	periodKey,
	windowOf,
	type Accounts,
	type Movement
} from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { entitlementOf } from '../../src/data/model/employee_profile/employee_balance/service/entitlement.ts';
import { personOf } from '../../src/data/model/employee_profile/employee_balance/service/entry_postings.ts';
import { entitlementPlans } from '../../src/data/model/employee_profile/employee_balance/service/service.ts';
import { employmentOn, startsOf } from '../../src/data/model/employee_profile/service/person.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { addDays, type Json } from '../../src/lib/foundation.ts';
import { objectValue } from '../../src/lib/reads.ts';
import { isObject, ruleFixture, fixtureCodes } from '../kit.ts';

const PEOPLE = Number(process.env['HR_PEOPLE'] ?? 500);
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const span = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const date = (from: string, to: string) =>
	Arbitrary.map(between(0, span(from, to)), (days): string => addDays(from, days));
/** One of these or of `other`, each as likely; it shrinks towards the first. */
const pick = <T>(items: readonly T[], other: T) =>
	Arbitrary.map(between(0, items.length), (index) => items[index] ?? other);
/** `make`'s value at this chance, else `absent`; it shrinks towards the value. */
const maybe = <T, A>(chance: number, make: Arbitrary.Arbitrary<T>, absent: A) =>
	Arbitrary.flatMap(between(0, 99), (roll): Arbitrary.Arbitrary<T | A> =>
		roll < chance * 100 ? make : Arbitrary.Constant(absent)
	);
/** A value for some of the parameters a law declares, each of its declared kind. */
const declared = (schema: unknown) =>
	Arbitrary.map(
		Arbitrary.all(
			Object.entries(objectValue(isObject(schema) ? schema.properties : {})).map(([name, spec]) => {
				const value = (): Arbitrary.Arbitrary<Json> | undefined => {
					if (!isObject(spec)) return undefined;
					if (Array.isArray(spec.enum)) return pick<Json>(spec.enum, null);
					if (spec.type === 'boolean') return Arbitrary.schema(Schema.Boolean);
					if (spec.type === 'integer' || spec.type === 'number')
						return between(Number(spec.minimum ?? 0), Number(spec.maximum ?? 12));
					if (spec.type === 'string')
						return spec.format === 'date'
							? date('2024-01-01', '2028-12-31')
							: Arbitrary.Constant('x');
					return undefined;
				};
				const made = value();
				return Arbitrary.map(
					made === undefined ? Arbitrary.Constant(undefined) : maybe(0.35, made, undefined),
					(held) => [name, held] as const
				);
			})
		),
		(entries): JsonObject =>
			Object.fromEntries(
				entries.flatMap(([name, held]) => (held === undefined ? [] : [[name, held]]))
			)
	);

describe('whatever is recorded of a person, every leave row of each synthetic rule set answers', () => {
	for (const code of fixtureCodes()) {
		const laws = lawsOf(ruleFixture(code));
		const lawOn = (day: string) => {
			const law = laws(code, day);
			assert.ok(law !== undefined);
			return law;
		};
		const head = lawOn('2026-12-06');
		const kinds = [
			...new Set(
				head.rows.leave_catalog.flatMap((row) => Object.keys(openedBy(objectValue(row.lookup))))
			)
		];
		const regions = Object.keys(objectValue(head.settings.work_regions ?? {}));
		const facts = Arbitrary.flatMap(date('1992-01-01', '2026-11-30'), (started) =>
			Arbitrary.all({
				started: Arbitrary.Constant(started),
				service_started_on: maybe(0.25, date('1985-01-01', '2027-06-30'), null),
				events: Arbitrary.array(
					Arbitrary.flatMap(date(addDays(started, -200), '2028-06-30'), (on) =>
						Arbitrary.all({
							kind: pick(kinds, 'NO_SUCH_KIND'),
							on: Arbitrary.Constant(on),
							opened: maybe(0.3, between(0, 59), null),
							ended: maybe(0.2, between(0, 399), null)
						})
					),
					{ maxLength: 3 }
				),
				engagement: pick(['EMPLOYEE', 'PART_TIME', 'CONTRACTOR', 'INTERN'], 'EMPLOYEE'),
				normal_hours_per_week: maybe(0.8, pick([0, 8, 20, 30, 44, 48], 40), null),
				normal_hours_per_day: maybe(0.6, pick([0, 4, 7.5, 9], 8), null),
				normal_days_per_week: maybe(0.8, pick([0, 1, 3, 5.5, 6, 7], 5), null),
				statutory_work_category: maybe(
					0.3,
					pick(['ARDUOUS', 'ESPECIALLY_ARDUOUS'], 'MANUAL_LABOUR'),
					null
				),
				work_region: maybe(0.5, pick(regions, 'ELSEWHERE'), null),
				annual_leave_carry_limit_days: maybe(0.2, pick([0, 3], 10), null),
				parameters: declared(head.settings.employee_statutory_parameters),
				cumulative_service: Arbitrary.schema(Schema.Boolean),
				gender: maybe(0.9, pick(['MALE'], 'FEMALE'), null),
				date_of_birth: maybe(0.85, date('1958-01-01', '2010-12-31'), null),
				dependants: Arbitrary.array(
					Arbitrary.all({
						relation: pick(['CHILD', 'CHILD', 'SPOUSE', 'PARENT'], 'CHILD'),
						// with a date, without one, and dated ahead
						born_on: maybe(0.8, date('1990-01-01', '2028-06-30'), null),
						expected_on: maybe(0.3, date('2025-01-01', '2028-06-30'), null),
						disabled: maybe(0.2, Arbitrary.schema(Schema.Boolean), null)
					}),
					{ maxLength: 4 }
				),
				employer: declared(head.settings.entity_statutory_parameters),
				first: date(started > '2025-06-01' ? started : '2025-06-01', '2028-06-30'),
				gaps: Arbitrary.array(between(1, 420), { minLength: 3, maxLength: 3 })
			})
		);
		it.prop(
			`${code}: any person, four days each`,
			{ who: facts },
			({ who }) => {
				const { started, first, gaps } = who;
				const stint = {
					id: 'stint',
					employee_id: 'person',
					entity_id: 'company',
					effective_range: { from: started, to: null },
					service_started_on: who.service_started_on,
					events: who.events.map(({ kind, on, opened, ended }) => ({
						kind,
						on,
						...(opened === null ? {} : { opened_on: addDays(on, -opened) }),
						...(ended === null ? {} : { ended_on: addDays(on, ended) })
					}))
				};
				const parts = {
					stint,
					terms: [
						{
							id: 'terms',
							employment_id: 'stint',
							effective_from: started,
							engagement: who.engagement,
							normal_hours_per_week: who.normal_hours_per_week,
							normal_hours_per_day: who.normal_hours_per_day,
							normal_days_per_week: who.normal_days_per_week,
							statutory_work_category: who.statutory_work_category,
							work_region: who.work_region,
							annual_leave_carry_limit_days: who.annual_leave_carry_limit_days
						}
					],
					parameters: [
						{
							id: 'parameters',
							employment_id: 'stint',
							effective_from: started,
							parameters: who.parameters
						}
					],
					profile: {
						id: 'person',
						cumulative_service: who.cumulative_service,
						gender: who.gender,
						date_of_birth: who.date_of_birth
					},
					dependants: who.dependants.map((row) => ({ employee_id: 'person', ...row }))
				};
				const employer = {
					id: 'company',
					entity_id: 'company',
					statutory_parameters: who.employer
				};
				const starts = startsOf(
					stint,
					[stint],
					new Map([['company', code]]),
					parts.profile.cumulative_service
				);
				const context = `${code} person: ${JSON.stringify(parts)}`;
				const ruleOn = (row: string, on: string) => {
					const found = lawOn(on).rows.leave_catalog.find((item) => item.code === row);
					return found === undefined ? undefined : objectValue(found.lookup);
				};
				let accounts: Accounts = {};
				let ledger: readonly Movement[] = [];
				const opened = new Map<string, number>();
				const days = gaps.reduce(
					(walked, gap) => [...walked, addDays(walked.at(-1) ?? first, gap)],
					[first]
				);
				for (const day of days) {
					const contract = employmentOn(parts, day);
					const subject = {
						scope: code,
						started: starts.service_started_on,
						events: eventsOf(contract)
					};
					const person = personOf(contract, starts, employer);
					const rows = lawOn(day).rows.leave_catalog.map((row) => ({
						account: 'leave',
						code: String(row.code),
						lookup: objectValue(row.lookup)
					}));
					const planned = () =>
						entitlementPlans(
							rows,
							person,
							subject,
							'balance',
							accounts,
							day,
							undefined,
							{},
							ruleOn
						);
					const settle = () => {
						const moves = planned().flatMap((plan) =>
							diff(
								plan.source,
								plan.wanted,
								ledger.filter((row) => row.source === plan.source)
							)
						);
						accounts = apply(accounts, moves);
						ledger = [...ledger, ...moves];
						return moves;
					};
					for (const { wanted } of planned())
						for (const { code: row, period, measure, amount } of wanted) {
							const at = `${row} ${period} ${measure} on ${day}; ${context}`;
							assert.ok(Number.isFinite(amount) && amount >= 0, `${amount}: ${at}`);
							assert.ok(Number.isInteger(amount * 2), `${amount} is no half day: ${at}`);
							// an event's days are its own: the day they are synced on changes nothing
							if (period.includes('.E.'))
								assert.equal(opened.get(`${row}/${period}`) ?? amount, amount, at);
							if (period.includes('.E.')) opened.set(`${row}/${period}`, amount);
						}
					settle();
					assert.deepEqual(settle(), [], `a repeat moved the ledger on ${day}; ${context}`);
					for (const row of rows) {
						if (Object.keys(openedBy(row.lookup)).length > 0) continue;
						const rule = entitlementOf(row.lookup, person, day);
						if (rule === null) continue;
						const period = periodKey(code, windowOf(row.lookup), day, subject.started);
						assert.equal(
							accounts.leave?.[row.code]?.[period]?.entitled ?? 0,
							rule,
							`${row.code} holds another figure than its rule on ${day}; ${context}`
						);
					}
				}
			},
			{ arbitrary: { runs: PEOPLE } }
		);
	}
});
