import { automation, PlainDate } from '@norbital-ai/fuselage';
import { Effect, Predicate } from 'effect';
import {
	accountsOf,
	leftIn,
	unlimited
} from '../data/model/employee_profile/employee_balance/service/core.js';
import { LEAVE } from '../data/model/employee_profile/employee_balance/service/ledger_store.js';
import {
	assertLeft,
	assertWorked,
	leaveTaken
} from '../data/model/employee_profile/employee_balance/service/guards.js';
import {
	entriesUndone,
	entryPlans,
	entryPostings,
	entryRead
} from '../data/model/employee_profile/employee_balance/service/entry_postings.js';
import { leaveDaysOf } from '../data/model/employee_profile/service/person.js';
import { leaveOffDay } from '../data/model/roster_entry/service/attendance.js';
import { covers } from '../service/dated/+service.js';
import {
	daysIn,
	jsonObject,
	monthEndOf,
	type JsonObject,
	type Refusal
} from '../service/foundation/+service.js';
import { objectValue } from '../service/foundation/+service.js';

const PARTS = ['AM', 'PM'] as const;

/**
 * What the leave form asks before it saves: the leave a person may take with what is left of each, how each day of the
 * month shown stands, and whether the half days asked fit. The checks are the leave entry's own write's, on the same
 * reads, so the form and the save answer alike, for an employee as for HR.
 */
export default automation({
	description: 'automations.leave_days.description',
	mode: 'call',
	input: {
		employment: { kind: 'ref', to: 'employment' },
		/** The leave row asked of. */
		code: { kind: 'text', optional: true },
		/** The half days asked, as the form has them: all of the entry's, not only those it adds. */
		days: {
			kind: 'object',
			many: true,
			fields: { date: { kind: 'date' }, part: { kind: 'enum', values: PARTS } }
		},
		/** The filed entry these days replace. */
		entry: { kind: 'ref', to: 'leave_catalog_entry', optional: true },
		/** The first day of the month the form shows, when its days are asked about. */
		month: { kind: 'date', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			/** The leave rows the person has days of, by the law in force today; `left` is absent where a row has no limit. */
			types: {
				kind: 'object',
				many: true,
				fields: {
					code: { kind: 'text' },
					description: { kind: 'text', optional: true },
					left: { kind: 'number', optional: true }
				}
			},
			/** Each day of `month`: why no leave falls on it, whether a half day of `code` may, and the halves other leave covers. */
			month: {
				kind: 'object',
				many: true,
				fields: {
					date: { kind: 'date' },
					off: { kind: 'enum', values: ['REST', 'HOLIDAY'], optional: true },
					holiday: { kind: 'text', optional: true },
					blocked: { kind: 'bool' },
					taken: { kind: 'enum', values: PARTS, many: true }
				}
			},
			/** The days the request takes. */
			takes: { kind: 'number' },
			/** What is left of `code` today without this request, and with it: absent where the row has no limit. */
			before: { kind: 'number', optional: true },
			after: { kind: 'number', optional: true },
			/** Why the days asked may not be saved, in the write's own words; absent when they fit. */
			reason: { kind: 'text', optional: true }
		}
	},
	policies: ['payroll_execution'],
	starters: ['requester', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	run: function* ({ employment, code, days, entry, month }, ctx) {
		const { actor } = ctx.trigger;
		if (actor.kind !== 'member') return yield* ctx.refuse('errors.employee_own_leave_request');
		const dates = month == null ? [] : daysIn(month, monthEndOf(month.slice(0, 7)));
		const found = yield* Effect.all(
			{
				employment: ctx.query.employment({
					name: 'member',
					where: { id: { eq: employment } },
					limit: 1
				}),
				sys_team: ctx.query.sys_team({
					name: 'default',
					where: { id: { in: [...actor.teams] } },
					limit: 1000
				}),
				entity_hr_controller: ctx.query.entity_hr_controller({
					name: 'row',
					where: { user_id: { eq: actor.id } },
					limit: 10000
				}),
				// the filed entry of this stint, as stored
				leave_catalog_entry: ctx.query.leave_catalog_entry({
					name: 'filed',
					where: { id: { in: entry == null ? [] : [entry] }, employment_id: { eq: employment } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		// who may ask: the person themselves, or whoever reads the stint's company, as their policy reads companies:
		// all of them for HR's manager and for L1 oversight, the ordinary ones or those assigned for an HR controller
		const stint = found.employment.rows[0];
		const company = stint?.entity_id;
		const holds = new Set<string>(found.sys_team.rows.flatMap((team) => team.policies));
		if (
			company == null ||
			(stint?.employee_id?.user_id !== actor.id &&
				!actor.admin &&
				!holds.has('hr_manager') &&
				!holds.has('manager') &&
				!(holds.has('hr_controller') && company.confidential === false) &&
				!(
					holds.has('entity_hr_controller') &&
					found.entity_hr_controller.rows.some((row) => row.entity_id === company.id)
				))
		)
			return yield* ctx.refuse('errors.employee_own_leave_request');

		const filed = found.leave_catalog_entry.rows[0];
		const stored = filed === undefined ? undefined : jsonObject(filed);
		const filedSlots = (filed?.leave_catalog_entry_day ?? []).map(
			(slot) => `${slot.incurred_on}/${slot.part}`
		);
		/** The entry with these half days, as its write's checks read it. */
		const entryWith = (halves: typeof days) =>
			jsonObject({
				...(stored ?? { employment_id: employment }),
				...(code == null ? {} : { catalog_code: code }),
				days: halves,
				leave_catalog_entry_day: halves.map(({ date, part }) => ({ incurred_on: date, part }))
			});
		const proposed = entryWith(days);
		// the write's own checks in its own order: where the entry stands, the days it adds, the balance, the posting
		const asked =
			code == null || days.length === 0
				? Effect.succeed(undefined)
				: Effect.catchIf(
						Effect.gen(function* () {
							const known = yield* entryRead(
								ctx.query,
								LEAVE,
								[proposed],
								stored === undefined ? 'create' : 'update'
							);
							yield* assertWorked(known, [
								entryWith(days.filter((slot) => !filedSlots.includes(`${slot.date}/${slot.part}`)))
							]);
							yield* assertLeft(known, [proposed], ctx.today, stored === undefined ? [] : [stored]);
							yield* entryPostings(known, LEAVE, [proposed]);
							return undefined;
						}),
						(error): error is Refusal => Predicate.isTagged(error, 'Refusal'),
						(refusal) => Effect.succeed(refusal.message)
					);
		// the same read over the days shown (the month's, else those asked), and the names of the month's holidays
		const [view, reason, holidays] = yield* Effect.all(
			[
				entryRead(ctx.query, LEAVE, [
					jsonObject({
						...(stored === undefined ? {} : { id: stored.id }),
						employment_id: employment,
						days: dates.length === 0 ? days : [{ date: dates[0] }, { date: dates.at(-1) }]
					})
				]),
				asked,
				ctx.query.holiday({
					name: 'kiosk',
					where: {
						entity_id: { eq: company.id },
						published_at: { is_null: false },
						date: { in: dates.map((date) => PlainDate.unsafe(date)) }
					},
					limit: 1000
				})
			],
			{ concurrency: 'unbounded' }
		);
		const held = view.parts.get(employment);
		if (held === undefined) return yield* ctx.refuse('errors.employee_own_leave_request');
		const person = String(held.stint.employee_id);
		const lawOn = (day: string) => view.laws(view.lineage.get(String(held.stint.entity_id)), day);
		// the balance without the filed entry: what its delete would leave
		const accounts =
			(stored === undefined
				? undefined
				: entriesUndone(view, LEAVE, [stored]).employee_balance.update[0]?.set.account) ??
			accountsOf(view.balance.get(person)?.account);
		/** What is left of a leave row on a day, in days, in the window a day of it posts to; none where it has no limit. */
		const leftOf = (row: JsonObject, on: string) => {
			const slot = entryPlans(view, 'leave', LEAVE, [
				jsonObject({
					employment_id: employment,
					catalog_code: row.code,
					days: [{ date: on, part: 'AM' }]
				})
			])[0]?.wanted[0];
			const counted = lawOn(on)?.rows.leave_catalog.find((item) => item.code === slot?.code) ?? row;
			if (unlimited(objectValue(counted.lookup))) return undefined;
			// no balance row yet, nothing left
			if (slot === undefined) return 0;
			const left = leftIn(accounts.leave?.[slot.code]?.[slot.period]);
			// a row that counts in hours posts half the agreed normal day for a half day
			return slot.amount > 0 ? left / (slot.amount * 2) : left;
		};
		const offered = lawOn(ctx.today)?.rows.leave_catalog ?? [];
		// a filed entry keeps its own leave row, even one the law has since dropped: its row on the entry's first day
		const first = filedSlots.toSorted()[0]?.slice(0, 10);
		const dropped =
			stored === undefined || first === undefined
				? []
				: (lawOn(first)?.rows.leave_catalog ?? [])
						.filter(
							(row) =>
								row.code === stored.catalog_code && !offered.some((item) => item.code === row.code)
						)
						.map((row) => ({ row, left: leftOf(row, first) }));
		const rows = [...offered.map((row) => ({ row, left: leftOf(row, ctx.today) })), ...dropped];
		const chosen = rows.find(({ row }) => row.code === code);
		// a row counted in calendar days takes every day; any other falls only on a day the person works
		const calendar = chosen !== undefined && objectValue(chosen.row.lookup).unit === 'CALENDAR_DAY';
		const own = leaveDaysOf(held, view.plan);
		const others = leaveTaken(view, stored === undefined ? [] : [stored]);
		const named = new Map(holidays.rows.map((row) => [String(row.date), row.name]));
		const takes = days.length / 2;
		return {
			types: rows
				.filter(({ left }) => left === undefined || left > 0)
				.map(({ row, left }) => ({
					code: String(row.code),
					...(typeof row.description === 'string' ? { description: row.description } : {}),
					...(left === undefined ? {} : { left })
				}))
				.toSorted((one, other) => one.code.localeCompare(other.code)),
			month: dates.map((date) => {
				const off = leaveOffDay(date, own);
				const holiday = off === 'HOLIDAY' ? named.get(date) : undefined;
				return {
					date: PlainDate.unsafe(date),
					...(off === undefined ? {} : { off }),
					...(holiday == null ? {} : { holiday }),
					// a day outside the stint is refused, as is a day off for a row that counts working days
					blocked: !covers(held.stint.effective_range, date) || (!calendar && off !== undefined),
					taken: PARTS.filter((part) => others.has(`${person}/${date}/${part}`))
				};
			}),
			takes,
			...(chosen?.left === undefined ? {} : { before: chosen.left, after: chosen.left - takes }),
			...(reason === undefined ? {} : { reason })
		};
	}
});
