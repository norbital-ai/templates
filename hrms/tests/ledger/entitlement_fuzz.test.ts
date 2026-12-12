// Random facts for one person under each synthetic rule set, through the pure path the sync takes: the stint on a day, the
// person a leave row reads, and that day's plans. Whatever the facts (none, odd, dated ahead), every row answers, with
// a figure that can be taken; a repeat moves nothing; the open window holds what the rule says that day; and an event's
// days do not move with the day they are synced on. It asserts no country's figure.
// Replay with HR_SEED=<n>, soak with HR_PEOPLE=<n>.
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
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
import { objectValue } from '../../src/lib/reads.ts';
import { isObject, ruleFixture, fixtureCodes } from '../kit.ts';

const SEED = Number(process.env['HR_SEED'] ?? 7);
const PEOPLE = Number(process.env['HR_PEOPLE'] ?? 60);
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const add = (day: string, days: number) => iso(Date.parse(day) + days * DAY);
/** mulberry32: the same draws for a seed everywhere. */
const dice = (seed: number) => {
	let state = seed;
	const next = () => {
		let t = (state += 0x6d2b79f5);
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	/** One of these or of `other`, each as likely. */
	const pick = <T>(items: readonly T[], other: T): T =>
		[...items, other][Math.floor(next() * (items.length + 1))] ?? other;
	const maybe = <T>(chance: number, make: () => T): T | null => (next() < chance ? make() : null);
	const date = (from: string, to: string) =>
		iso(Date.parse(from) + Math.floor(next() * (Date.parse(to) - Date.parse(from) + DAY)));
	return { next, pick, maybe, date };
};
type Dice = ReturnType<typeof dice>;
/** A value for some of the parameters a law declares, each of its declared kind. */
const declared = (roll: Dice, schema: unknown): JsonObject =>
	Object.fromEntries(
		Object.entries(objectValue(isObject(schema) ? schema.properties : {})).flatMap(
			([name, spec]): [string, JsonObject[string]][] => {
				if (!isObject(spec) || roll.next() > 0.35) return [];
				if (Array.isArray(spec.enum)) return [[name, roll.pick(spec.enum, null)]];
				if (spec.type === 'boolean') return [[name, roll.next() < 0.5]];
				if (spec.type === 'integer' || spec.type === 'number') {
					const low = Number(spec.minimum ?? 0);
					return [[name, low + Math.floor(roll.next() * (Number(spec.maximum ?? 12) - low + 1))]];
				}
				if (spec.type === 'string')
					return [[name, spec.format === 'date' ? roll.date('2024-01-01', '2028-12-31') : 'x']];
				return [];
			}
		)
	);

describe('whatever is recorded of a person, every leave row of each synthetic rule set answers', () => {
	for (const code of fixtureCodes())
		it(`${code}: ${PEOPLE} people, four days each`, () => {
			const laws = lawsOf(ruleFixture(code));
			const lawOn = (day: string) => {
				const law = laws(code, day);
				assert.ok(law !== undefined);
				return law;
			};
			const head = lawOn('2026-12-06');
			const roll = dice(SEED * 7919 + code.charCodeAt(0) * 131 + code.charCodeAt(1));
			const kinds = [
				...new Set(
					head.rows.leave_catalog.flatMap((row) => Object.keys(openedBy(objectValue(row.lookup))))
				)
			];
			const regions = Object.keys(objectValue(head.settings.work_regions ?? {}));
			for (let n = 0; n < PEOPLE; n++) {
				const started = roll.date('1992-01-01', '2026-11-30');
				const stint = {
					id: 'stint',
					employee_id: 'person',
					entity_id: 'company',
					effective_range: { from: started, to: null },
					service_started_on: roll.maybe(0.25, () => roll.date('1985-01-01', '2027-06-30')),
					events: Array.from({ length: Math.floor(roll.next() * 4) }, () => {
						const on = roll.date(add(started, -200), '2028-06-30');
						return {
							kind: roll.pick(kinds, 'NO_SUCH_KIND'),
							on,
							...(roll.next() < 0.3 ? { opened_on: add(on, -Math.floor(roll.next() * 60)) } : {}),
							...(roll.next() < 0.2 ? { ended_on: add(on, Math.floor(roll.next() * 400)) } : {})
						};
					})
				};
				const parts = {
					stint,
					terms: [
						{
							id: 'terms',
							employment_id: 'stint',
							effective_from: started,
							engagement: roll.pick(['EMPLOYEE', 'PART_TIME', 'CONTRACTOR', 'INTERN'], 'EMPLOYEE'),
							normal_hours_per_week: roll.maybe(0.8, () => roll.pick([0, 8, 20, 30, 44, 48], 40)),
							normal_hours_per_day: roll.maybe(0.6, () => roll.pick([0, 4, 7.5, 9], 8)),
							normal_days_per_week: roll.maybe(0.8, () => roll.pick([0, 1, 3, 5.5, 6, 7], 5)),
							statutory_work_category: roll.maybe(0.3, () =>
								roll.pick(['ARDUOUS', 'ESPECIALLY_ARDUOUS'], 'MANUAL_LABOUR')
							),
							work_region: roll.maybe(0.5, () => roll.pick(regions, 'ELSEWHERE')),
							annual_leave_carry_limit_days: roll.maybe(0.2, () => roll.pick([0, 3], 10))
						}
					],
					parameters: [
						{
							id: 'parameters',
							employment_id: 'stint',
							effective_from: started,
							parameters: declared(roll, head.settings.employee_statutory_parameters)
						}
					],
					profile: {
						id: 'person',
						cumulative_service: roll.next() < 0.3,
						gender: roll.maybe(0.9, () => roll.pick(['MALE'], 'FEMALE')),
						date_of_birth: roll.maybe(0.85, () => roll.date('1958-01-01', '2010-12-31'))
					},
					dependants: Array.from({ length: Math.floor(roll.next() * 5) }, () => ({
						employee_id: 'person',
						relation: roll.pick(['CHILD', 'CHILD', 'SPOUSE', 'PARENT'], 'CHILD'),
						// with a date, without one, and dated ahead
						born_on: roll.maybe(0.8, () => roll.date('1990-01-01', '2028-06-30')),
						expected_on: roll.maybe(0.3, () => roll.date('2025-01-01', '2028-06-30')),
						disabled: roll.maybe(0.2, () => roll.next() < 0.5)
					}))
				};
				const employer = {
					id: 'company',
					entity_id: 'company',
					statutory_parameters: declared(roll, head.settings.entity_statutory_parameters)
				};
				const starts = startsOf(
					stint,
					[stint],
					new Map([['company', code]]),
					parts.profile.cumulative_service
				);
				const context = `${code} seed ${SEED} person ${n}: ${JSON.stringify(parts)}`;
				const ruleOn = (row: string, on: string) => {
					const found = lawOn(on).rows.leave_catalog.find((item) => item.code === row);
					return found === undefined ? undefined : objectValue(found.lookup);
				};
				let accounts: Accounts = {};
				let ledger: readonly Movement[] = [];
				const opened = new Map<string, number>();
				let day = roll.date(started > '2025-06-01' ? started : '2025-06-01', '2028-06-30');
				for (let step = 0; step < 4; step++, day = add(day, 1 + Math.floor(roll.next() * 420))) {
					const contract = employmentOn(parts, day);
					const person = personOf(contract, starts, employer);
					const subject = {
						scope: code,
						started: starts.service_started_on,
						events: eventsOf(contract)
					};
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
			}
		});
});
