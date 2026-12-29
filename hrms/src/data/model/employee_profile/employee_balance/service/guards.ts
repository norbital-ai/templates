import { Effect, Result } from 'effect';
import {
	Refusal,
	getErrorMessage,
	objectsOf,
	type JsonObject
} from '../../../../../service/foundation/+service.js';
import { idsOf, queryRows, type Reader } from '../../../../../service/reads/io.js';
import { objectValue } from '../../../../../service/foundation/+service.js';
import { accountsOf, leftIn, openedBy, unlimited, type Wanted } from './core.js';
import { employerOn } from '../../../entity/service/company.js';
import { chainOf, leaveDaysOf, startsOf } from '../../service/person.js';
import { lawsAt } from '../../../jurisdiction/service/law.js';
import { leaveOffDay } from '../../../roster_entry/service/attendance.js';
import { LEAVE, MANUAL, heldBy, uniqueIds } from './ledger_store.js';
import { entitlementOf } from './entitlement.js';
import { eventPeriods, grantsOf } from './posting_plans.js';
import { entryPlans, lawOf, rowOfCatalog, standingIn, type Known } from './entry_postings.js';

/** A check's verdict as the write's refusal: the check says why in its own words. */
const refuse = (problem: string | undefined) =>
	problem === undefined ? Effect.void : Effect.fail(new Refusal({ message: problem }));
const sourceOf = (row: JsonObject) => `${LEAVE}:${String(row.id)}`;
const personOf = (known: Known, row: JsonObject) =>
	String(known.parts.get(String(row.employment_id))?.stint.employee_id);
/**
 * The half-days of an entry, as `person/date/part`: a person's leave is one calendar across their stints. A stored
 * entry's slots are its captured children; an entry being written carries them on `days`.
 */
const slotsOf = (known: Known, row: JsonObject) => [
	...new Set(
		[...(known.captures.get(String(row.id)) ?? []), ...objectsOf(row.days)].map(
			(day) => `${personOf(known, row)}/${String(day.date ?? day.incurred_on)}/${String(day.part)}`
		)
	)
];
/** The half-days the people's stored leave already covers (`person/date/part`), but for the entries being `replaced`. */
export const leaveTaken = (known: Known, replaced: readonly JsonObject[] = []) => {
	const gone = new Set(replaced.map((row) => String(row.id)));
	return new Set(
		known.entries
			.filter((row) => row.encashment !== true && !gone.has(String(row.id)))
			.flatMap((row) => slotsOf(known, row))
	);
};
/** What a batch asks of one window of a leave row. */
interface Asked {
	readonly balance: string;
	/** The last of the batch's half-days in it. */
	row: Wanted;
	amount: number;
	/** The batch's first day in it: no day before it changes. */
	first: string;
	/** Posted days dated after today: taken out of the window's `used` and counted on their own dates. */
	later: number;
	/**
	 * Its half-days by date: the batch's own, those waiting for approval, less those it replaces, and the posted days
	 * dated after today.
	 */
	readonly days: { readonly on: string; readonly amount: number }[];
}
/**
 * Why a leave entry may not commit, if it may not: a half-day other leave covers, or a window it draws on without the
 * days. The balance does not show an entry held for approval, so a held one counts here. A day ahead is judged by what
 * its leave year holds by that day.
 */
const leaveShort = (
	known: Known,
	entries: readonly JsonObject[],
	today: string,
	replaced: readonly JsonObject[] = []
): string | undefined => {
	const taken = leaveTaken(known, replaced);
	for (const slot of entries.flatMap((row) =>
		row.encashment === true ? [] : slotsOf(known, row)
	)) {
		if (taken.has(slot)) return `Leave already covers ${slot.split('/')[1]}.`;
		taken.add(slot);
	}
	/** Each half-day these entries take, in its window. */
	const drawnBy = (rows: readonly JsonObject[]) =>
		entryPlans(known, 'leave', LEAVE, rows).flatMap(({ balance_id: balance, wanted }) =>
			wanted.map((row) => ({ key: `${balance}/${row.code}/${row.period}`, balance, row }))
		);
	const rowsOf = new Map(
		entries
			.flatMap((entry) => lawOf(known, entry)?.rows.leave_catalog ?? [])
			.map((row) => [String(row.code), objectValue(row.lookup)])
	);
	const asked = new Map<string, Asked>();
	const add = (held: Asked, on: string, amount: number) => {
		held.amount += amount;
		held.days.push({ on, amount });
	};
	for (const { key, balance, row } of drawnBy(entries)) {
		const lookup = rowsOf.get(row.code);
		if (lookup === undefined || unlimited(lookup)) continue;
		const on = row.effective_on;
		const held = asked.get(key) ?? { balance, row, amount: 0, first: on, later: 0, days: [] };
		asked.set(key, held);
		add(held, on, row.amount);
		held.row = row;
		if (on < held.first) held.first = on;
	}
	const people = new Set(entries.map((row) => personOf(known, row)));
	const sources = new Set(known.posted.map((row) => String(row.source)));
	const posted = (row: JsonObject) => sources.has(sourceOf(row));
	const editing = new Set(replaced.map(sourceOf));
	const open = known.entries.filter((row) => people.has(personOf(known, row)));
	const waiting = open.filter((row) => !posted(row) && !editing.has(sourceOf(row)));
	for (const [rows, sign] of [
		[waiting, 1],
		[replaced.filter(posted), -1]
	] as const)
		for (const { key, row } of drawnBy(rows)) {
			const held = asked.get(key);
			if (held !== undefined) add(held, row.effective_on, sign * row.amount);
		}
	for (const { key, row } of drawnBy(open.filter(posted))) {
		const held = asked.get(key);
		if (held === undefined || row.effective_on <= today) continue;
		held.later += row.amount;
		held.days.push({ on: row.effective_on, amount: row.amount });
	}
	const balances = [...known.balance.values()];
	/** What a leave row's rule gives the person of a balance on a day, from what the batch read; `undefined` where no row of that day's law has the code. */
	const ruleOn = (balance: string, code: string, on: string) =>
		Result.try({
			try: () => {
				const person = balances.find((row) => String(row.id) === balance)?.employee_id;
				const from = entries.find((entry) => personOf(known, entry) === person);
				const stand = known.stands.get(String(from?.employment_id))?.(on);
				const lookup = stand?.rowOf('leave', code)?.lookup;
				return stand && lookup && entitlementOf(lookup, stand.person, on);
			},
			catch: getErrorMessage
		});
	for (const { balance, row, amount, first, later, days } of asked.values()) {
		if (amount <= 0) continue;
		const { code, period } = row;
		const account = accountsOf(balances.find((held) => String(held.id) === balance)?.account);
		const measures = account.leave?.[code]?.[period];
		// leave a fact opens holds what its event gave; outside every event's days there is none
		if (Object.keys(openedBy(rowsOf.get(code) ?? {})).length > 0) {
			if (!period.includes('.E.') && measures === undefined)
				return `${code}: no recorded event covers ${row.effective_on}. This leave is taken from its event's day until the last day it may be used.`;
			if (leftIn(measures) - amount < -1e-8) return `${code}: insufficient balance.`;
			continue;
		}
		// Every other day is judged by what its leave year holds by that day, less what is taken of the year by then.
		// Today and before, the year holds what it holds now. A day ahead adds what the rule gives by then over what the
		// sync posted for today: nothing in a year it has not opened, whose carry is known only once it opens. A day
		// already booked later in the year is judged again, so an earlier one cannot leave it short.
		const start = period.slice(-10);
		const now = (measures?.entitled ?? 0) + (measures?.carried ?? 0) + (measures?.limit ?? 0);
		const posting =
			start <= today && (measures?.entitled !== undefined || measures?.carried !== undefined)
				? ruleOn(balance, code, today)
				: Result.succeed(0);
		const dated = days.toSorted((one, other) => one.on.localeCompare(other.on));
		let sum = (measures?.used ?? 0) - later;
		for (const [index, day] of dated.entries()) {
			sum += day.amount;
			if (dated[index + 1]?.on === day.on || day.on < first) continue;
			if (day.on <= today) {
				if (sum - now > 1e-8) return `${code}: insufficient balance.`;
				continue;
			}
			const due = ruleOn(balance, code, day.on);
			if (Result.isFailure(due))
				return `${code}: its rule could not be worked out for ${day.on}. ${due.failure}`;
			if (Result.isFailure(posting))
				return `${code}: its rule could not be worked out for ${today}. ${posting.failure}`;
			if (due.success == null) continue;
			const holds = now + due.success - (posting.success ?? 0);
			if (sum - holds > 1e-8)
				return `${code}: the leave year of ${day.on} holds ${holds} by that day, and ${sum} are asked of it.${start > today ? ' Days carried into it can be booked once it opens.' : ''}`;
		}
	}
	return undefined;
};
export const assertLeft = (...given: Parameters<typeof leaveShort>) =>
	Effect.suspend(() => refuse(leaveShort(...given)));

/** The leave row an entry draws on, of the law it answers to. */
const rowOf = (known: Known, entry: JsonObject) =>
	lawOf(known, entry)?.rows.leave_catalog.find((item) => item.code === entry.catalog_code);
/**
 * Why these leave days may not be taken, if they may not: leave is taken on days the person works, so a rest day or a
 * holiday of theirs is refused. A row counted in calendar days takes every day.
 */
const leaveOff = (known: Known, entries: readonly JsonObject[]): string | undefined => {
	for (const entry of entries) {
		const held = known.parts.get(String(entry.employment_id));
		if (
			held === undefined ||
			entry.encashment === true ||
			objectValue(rowOf(known, entry)?.lookup).unit === 'CALENDAR_DAY'
		)
			continue;
		const own = leaveDaysOf(held, known.plan);
		for (const day of objectsOf(entry.days)) {
			const date = String(day.date ?? day.incurred_on);
			const off = leaveOffDay(date, own);
			if (off !== undefined)
				return `${date} is a ${off === 'HOLIDAY' ? 'holiday' : 'rest day'}: no leave is taken on it.`;
		}
	}
	return undefined;
};
export const assertWorked = (...given: Parameters<typeof leaveOff>) =>
	Effect.suspend(() => refuse(leaveOff(...given)));
/** A cash-out pays its row's `payout`: a row that declares none has nothing a run could pay for the days drawn. */
export const assertCashable = (known: Known, entries: readonly JsonObject[]) =>
	Effect.suspend(() => {
		const bare = entries.find(
			(entry) =>
				entry.encashment === true && String(rowOf(known, entry)?.payout ?? '').trim() === ''
		);
		return refuse(
			bare &&
				`${String(rowOf(known, bare)?.code ?? 'This leave')} has no payout, so its days cannot be cashed out. Take them as leave, or give the row a payout.`
		);
	});

/**
 * The check before a person's facts change: a fact the write drops must not leave days taken under it with nothing
 * behind them. Each `employment` is a stint as the write leaves it (`employmentOn`), read under its company's law on
 * `on`.
 */
export const assertFactsHold = Effect.fn('ledger.assertFactsHold')(function* (
	read: Reader,
	facts: readonly { readonly employment: JsonObject; readonly on: string }[]
) {
	if (facts.length === 0) return;
	const views = facts.map(({ employment }) => employment);
	const people = idsOf('employee_profile', uniqueIds(views, 'employee_id'));
	const companies = idsOf('entity', uniqueIds(views, 'entity_id'));
	const found = yield* queryRows({
		employment: read.employment({
			name: 'chain',
			where: { employee_id: { in: people } },
			omit: ['employee_number', 'service_started_on', 'events', 'employee_id.employment'],
			limit: 10000
		}),
		employee_balance: read.employee_balance({
			name: 'row',
			where: { employee_id: { in: people } },
			limit: 10000
		}),
		ledger_entry: read.ledger_entry({
			name: 'default',
			where: { ...MANUAL, balance_id: { is: { employee_id: { in: people } } } },
			omit: ['note', 'balance_id.employee_id'],
			limit: 10000
		}),
		entity: read.entity({
			name: 'payroll',
			where: { id: { in: companies } },
			omit: ['true_as_of', 'time_zone'],
			limit: 50
		}),
		entity_change: read.entity_change({
			name: 'row',
			where: { entity_id: { in: companies } },
			limit: 10000
		})
	});
	const { chain, lineage } = chainOf(found.employment);
	for (const row of found.entity) lineage.set(row.id, row.settings_code);
	const laws = yield* lawsAt(
		read,
		found.entity.map((row) => row.settings_code)
	);
	const manual = heldBy(found.ledger_entry);
	const balance = new Map(found.employee_balance.map((row) => [String(row.employee_id), row]));
	for (const { employment, on } of facts) {
		const settled = lineage.get(String(employment.entity_id));
		const law = laws(settled, on);
		if (law === undefined) continue;
		// each reads its employer as it stands on the same day
		const entity = found.entity.find((row) => row.id === employment.entity_id);
		const changes = found.entity_change.filter((row) => row.entity_id === entity?.id);
		const { person, subject } = standingIn(
			law.code,
			employment,
			startsOf(employment, chain, lineage),
			entity && employerOn(entity, changes, on)
		);
		const own = balance.get(String(employment.employee_id));
		const leave = accountsOf(own?.account).leave ?? {};
		const added = manual.get(String(own?.id))?.leave ?? {};
		for (const row of law.rows.leave_catalog) {
			const { code, lookup } = rowOfCatalog(row);
			const grants = grantsOf(lookup, subject, person, (day) => {
				const then = laws(settled, day)?.rows.leave_catalog.find((item) => item.code === code);
				return then && rowOfCatalog(then).lookup;
			});
			for (const period of eventPeriods(leave[code], subject.scope)) {
				const used = leave[code]?.[period]?.used ?? 0;
				const grant = grants.get(period);
				const behind = (grant?.days ?? 0) + (added[code]?.[period]?.entitled ?? 0);
				if (used > 0 && (grant === undefined || (!unlimited(lookup) && used > behind)))
					return yield* refuse(
						`${code}: days taken stand on a fact this change removes or moves. Where only its date moved, give the old date as Leave from.`
					);
			}
		}
	}
});
