import {
	addDays,
	addMonths,
	objectValue,
	objectsOf,
	type JsonObject
} from '../../../../../service/foundation/+service.js';
import {
	eventsOf,
	measureOf,
	isPeriodKey,
	periodOf,
	periodOn,
	leftIn,
	openedBy,
	opensOn,
	periodKey,
	windowOf,
	windowStart,
	unlimited,
	useBy,
	type Accounts,
	type Measure,
	type PeriodKey,
	type Subject,
	type Wanted
} from './core.js';
import {
	carriedOf,
	entitlementOf,
	expressed,
	fits,
	qualifying,
	type LeavePerson,
	type LeaveRow
} from './entitlement.js';
import type { Starts } from '../../service/person.js';
import type { Plan } from './ledger_store.js';

/** A leave or claim row and the person it counts for, as they stand on a day. */
export interface RowDay {
	readonly lookup: JsonObject;
	/** What an exit pays for a day that is left of a leave row; blank where it pays none. */
	readonly payout?: string;
	readonly person: LeavePerson;
	readonly subject: Subject;
	/** The first day of the unbroken employment that holds the day. */
	readonly employed: string;
	/** The employment before that one, where they had one: its last day, and whether it paid out the leave that was left. */
	readonly previous?: Starts['previous'];
}
export type Family = 'leave' | 'claim';
/** A row on a day; none on a day no employment covers, or whose law holds no such row. */
export type RowOn = (family: Family, code: string, day: string) => RowDay | undefined;

/**
 * What half a day of leave takes, in the window its day falls in under the law and the terms of that day. A row that
 * counts in hours (`unit: 'HOUR'`) takes half the contract's normal day.
 */
export const leaveWanted = (on: RowOn, code: string, date: string): readonly Wanted[] => {
	const own = on('leave', code, date);
	if (own === undefined) return [];
	const target = objectsOf(own.lookup.accounts)[0]?.code;
	const drawn = typeof target === 'string' ? target : code;
	const { lookup, person, subject } = on('leave', drawn, date) ?? own;
	const hours = lookup.unit === 'HOUR';
	return [
		{
			account: 'leave',
			code: drawn,
			period: periodOn(lookup, subject, date),
			measure: 'used',
			amount: hours ? Number(person.terms?.normal_hours_per_day ?? 0) / 2 : 0.5,
			unit: hours ? 'HOUR' : 'DAY',
			effective_on: date
		}
	];
};

/** What HR moved by hand, in the window its day falls in; where no row holds that day, in the one it was written in. */
export const manualWanted = (on: RowOn, row: Wanted): Wanted => {
	const { account, code, effective_on: day } = row;
	const held = account === 'leave' || account === 'claim' ? on(account, code, day) : undefined;
	return {
		...row,
		...(held === undefined ? {} : { period: periodOn(held.lookup, held.subject, day) })
	};
};

/** Claim balance code that owns this row's annual limit (`lookup.limit_code` lets direct and reimbursed rows share one pool). */
const claimLimitCode = (row: Pick<LeaveRow, 'code' | 'lookup'>): string =>
	typeof row.lookup.limit_code === 'string' && row.lookup.limit_code.trim() !== ''
		? row.lookup.limit_code
		: row.code;

/** What a claim should have posted: its whole amount, in the window it was incurred in. Payroll pays it up to the limit. */
export const claimWanted = (entry: JsonObject, row: LeaveRow, subject: Subject): Wanted => {
	const date = String(entry.incurred_on);
	return {
		account: 'claim',
		code: claimLimitCode(row),
		period: periodKey(subject.scope, windowOf(row.lookup), date, subject.started),
		measure: 'used',
		amount: Number(entry.quantity ?? 0),
		unit: 'MONEY',
		effective_on: date
	};
};

/** An adhoc row posts only what it declares, in its tax year or month. */
export const adhocWanted = (
	entry: JsonObject,
	row: LeaveRow,
	totals: { readonly scope: string; readonly taxYearStart: number }
): readonly Wanted[] => {
	const date = String(entry.incurred_on);
	return objectsOf(row.lookup.accounts).map((target) => ({
		account: String(target.account),
		code: String(target.code),
		period: periodKey(
			totals.scope,
			target.period === 'MONTH'
				? { kind: 'MONTH' }
				: { kind: 'YEAR', start_month: totals.taxYearStart },
			date,
			// calendar windows, which no service start moves
			date
		),
		measure: measureOf(target.measure),
		amount: (target.operation === 'DEDUCT' ? -1 : 1) * Number(entry.quantity ?? 0),
		unit: 'MONEY',
		effective_on: date
	}));
};

/** What a payslip posts to leave: overtime taken as time off, and the leave an exit settled. */
export const payslipLeave = (breakdown: JsonObject): readonly Wanted[] => [
	// overtime taken as time off is owed by the hour, in the window of the day it was worked
	...objectsOf(breakdown.time_off).map((row): Wanted => ({
		account: 'leave',
		code: String(row.code),
		period: periodOf(row.period),
		measure: 'entitled',
		amount: Number(row.hours),
		unit: 'HOUR',
		effective_on: String(row.on)
	})),
	// leave an exit settled on its last payslip leaves the balance as days used: paid out, or taken back
	...objectsOf(breakdown.cash_out).map((row): Wanted => ({
		account: 'leave',
		code: String(row.code),
		period: periodOf(row.period),
		measure: 'used',
		amount: Number(row.amount),
		unit: row.unit === 'HOUR' ? 'HOUR' : 'DAY',
		effective_on: String(row.on)
	}))
];

/** What a payslip adds to a person's totals: its checkpoints and statutory rows, for the year and where the row's balance window says the month. */
export const payslipTotals = (
	breakdown: JsonObject,
	payDate: string,
	window: {
		readonly scope: string;
		readonly taxYearStart: number;
		readonly byMonth: readonly unknown[];
	}
): readonly Wanted[] => {
	const year = periodKey(
		window.scope,
		{ kind: 'YEAR', start_month: window.taxYearStart },
		payDate,
		// calendar windows, which no service start moves
		payDate
	);
	const month = periodKey(window.scope, { kind: 'MONTH' }, payDate, payDate);
	const held = (account: string, code: string, measure: Measure, amount: number): Wanted[] =>
		[year, ...(window.byMonth.includes(code) ? [month] : [])].map((period) => ({
			account,
			code,
			period,
			measure,
			amount,
			unit: 'MONEY',
			effective_on: payDate
		}));
	return [
		...objectsOf(breakdown.checkpoints).flatMap((row) =>
			Number(row.value) > 0 ? held('pay', String(row.code), 'total', Number(row.value)) : []
		),
		...objectsOf(breakdown.statutory).flatMap((row) => [
			...(Number(row.employee) !== 0
				? held('statutory', `${String(row.code)}.employee`, 'paid', Number(row.employee))
				: []),
			...(Number(row.employer) !== 0
				? held('statutory', `${String(row.code)}.employer`, 'paid', Number(row.employer))
				: [])
		])
	];
};

/**
 * What a person's facts open of a row: each event's period and the days it gives, under the row as its law stood on the
 * event's date (`then`), so a later change of law leaves an earlier event as it was. An event older than the row, or
 * than its place among the events that open the row, reads the row as it stands. `until` is the last day the days may
 * be taken (`useBy`).
 */
export const grantsOf = (
	lookup: JsonObject,
	subject: Subject,
	person: LeavePerson,
	then: (day: string) => JsonObject | undefined = () => lookup
) => {
	const grants = new Map<PeriodKey, { from: string; days: number; until: string }>();
	for (const event of subject.events) {
		if (!Object.hasOwn(openedBy(lookup), event.kind)) continue;
		const held = then(event.on);
		const rule = held !== undefined && Object.hasOwn(openedBy(held), event.kind) ? held : lookup;
		const days =
			typeof rule.entitlement === 'string'
				? (expressed(rule, person, event.on, event) ?? 0)
				: Number(objectValue(openedBy(rule)[event.kind]).days ?? rule.grant_days ?? 0);
		const from = opensOn(event);
		const period = periodKey(subject.scope, { kind: 'EVENT', on: from }, from, subject.started);
		const before = grants.get(period);
		const until = useBy(rule, event);
		grants.set(period, {
			from,
			days: (before?.days ?? 0) + days,
			// events sharing a period run out together, on the last of their days
			until: before === undefined || before.until < until ? until : before.until
		});
	}
	return grants;
};
/**
 * Why a leave row gives a person nothing on a day, by what HR would record to change it: a fact of the person the row
 * asks for, an event that opens it, the service it waits for, HR's own adjustment, or its own rule. `undefined` where
 * it gives something or has no limit.
 */
export type Withheld =
	| {
			readonly _tag: 'Fact';
			readonly fact: 'gender' | 'marital_status' | 'engagement' | 'employer';
			readonly needs: string;
			readonly recorded: boolean;
	  }
	| { readonly _tag: 'Event'; readonly kinds: readonly string[] }
	| { readonly _tag: 'Lapsed'; readonly after: string }
	| { readonly _tag: 'Service'; readonly from: string }
	| { readonly _tag: 'Adjustment' }
	| { readonly _tag: 'Rule' };
export const withheld = (
	lookup: JsonObject,
	person: LeavePerson,
	subject: Subject,
	on: string,
	then?: (day: string) => JsonObject | undefined
): Withheld | undefined => {
	if (unlimited(lookup)) return undefined;
	const asks = objectValue(lookup.eligibility ?? {});
	if (asks.gender != null && asks.gender !== person.gender)
		return {
			_tag: 'Fact',
			fact: 'gender',
			needs: String(asks.gender),
			recorded: person.gender !== null
		};
	if (asks.marital_status != null && asks.marital_status !== person.maritalStatus)
		return {
			_tag: 'Fact',
			fact: 'marital_status',
			needs: String(asks.marital_status),
			recorded: person.maritalStatus !== null
		};
	if (!fits(lookup, person))
		return asks.engagement === 'PART_TIME' || asks.engagement === 'FULL_TIME'
			? { _tag: 'Fact', fact: 'engagement', needs: asks.engagement, recorded: true }
			: { _tag: 'Fact', fact: 'employer', needs: 'STATE_OWNED', recorded: true };
	const kinds = Object.keys(openedBy(lookup));
	if (kinds.length > 0) {
		const grants = [...grantsOf(lookup, subject, person, then).values()];
		if (grants.length === 0) return { _tag: 'Event', kinds };
		const given = grants.filter((grant) => grant.days > 0);
		if (given.some((grant) => on <= grant.until)) return undefined;
		const last = given
			.map((grant) => grant.until)
			.toSorted()
			.at(-1);
		return last === undefined ? { _tag: 'Rule' } : { _tag: 'Lapsed', after: last };
	}
	const days = entitlementOf(lookup, person, on);
	if (days === null || days > 0) return undefined;
	// a row that grants nothing of itself holds only what HR adds by hand
	if (lookup.grant_days === 0 && typeof lookup.entitlement !== 'string')
		return { _tag: 'Adjustment' };
	const from = addMonths(person.started, qualifying(lookup));
	return from > on ? { _tag: 'Service', from } : { _tag: 'Rule' };
};
/** A person's leave as its windows read it, worked out from the law and the records: nothing here is read as posted. */
export interface Kept {
	/**
	 * The day their leave is counted from here (`employee_balance.kept_from`): the rule gives nothing in a window that ended
	 * before it, which carries what was recorded in it.
	 */
	readonly from: string | undefined;
	readonly on: RowOn;
	/** The days taken, what HR moved by hand, and what payslips gave as time off or settled, each in its window. */
	readonly moved: readonly Wanted[];
}
/** What moved a row's leave in a window. */
const movedIn = ({ moved }: Kept, code: string, period: PeriodKey) =>
	moved.filter((row) => row.account === 'leave' && row.code === code && row.period === period);
const sumOf = (rows: readonly Wanted[], measure: Measure) =>
	rows.reduce((total, row) => total + (row.measure === measure ? row.amount : 0), 0);
/** What was taken of the leave a half-day draws on, in its window and before it. */
export const usedBefore = (
	kept: Kept,
	code: string,
	{ date, part }: { readonly date: string; readonly part: string }
): number => {
	const [own] = leaveWanted(kept.on, code, date);
	if (own === undefined) return 0;
	const moved = movedIn(kept, own.code, own.period);
	const used = (when: (day: string) => boolean) =>
		sumOf(
			moved.filter((row) => when(row.effective_on)),
			'used'
		);
	// an afternoon comes after its own morning
	return used((day) => day < date) + (part === 'PM' ? used((day) => day === date) - own.amount : 0);
};
/** What a window of a leave row holds by a day. */
export interface Held {
	readonly period: PeriodKey;
	/** Its first day. */
	readonly from: string;
	/** What it was given: by its rule, and by the window before it. */
	readonly given: { readonly entitled: number; readonly carried: number };
	/** What it holds by the day, with what was taken and moved by hand. */
	readonly measures: Readonly<Record<string, number>>;
	/** The days HR gave by hand in the employment that holds the day, and those that stayed from the one before it. */
	readonly by_hand: number;
	/** The window before it, on its last day, where one employment and one law hold both. */
	readonly before?: Held;
}
/**
 * What the window of a leave row that holds a day holds by then: what the rule of that day gives, what the window before
 * it left as its own last day saw it, and what was taken and moved by hand. Someone employed again in a leave year has
 * the year's new grant whole: what was taken and moved by the last day of the employment before it was that one's. Of
 * what that one's exit left unsettled, only the days HR gave by hand stay with them.
 * `undefined` where the row has no figure for the person. `counted` says whether the rule gives anything in it: not in a
 * window that ended before their leave is counted here, whose records alone say what it left, and which nothing carried
 * into.
 */
export const heldOn = (kept: Kept, code: string, day: string, counted = true): Held | undefined => {
	const now = kept.on('leave', code, day);
	if (now === undefined) return undefined;
	const { lookup, person, subject, employed, previous } = now;
	const period = periodOn(lookup, subject, day);
	const moved = movedIn(kept, code, period).filter((row) => row.effective_on <= day);
	const window = (from: string, given: Held['given'], by_hand: number, before?: Held): Held => ({
		period,
		from,
		given,
		measures: {
			entitled: given.entitled + sumOf(moved, 'entitled'),
			carried: given.carried,
			used: sumOf(moved, 'used')
		},
		by_hand,
		...(before === undefined ? {} : { before })
	});
	if (Object.keys(openedBy(lookup)).length > 0) {
		const grant = grantsOf(lookup, subject, person, (at) => kept.on('leave', code, at)?.lookup).get(
			period
		);
		return grant === undefined
			? undefined
			: window(
					grant.from,
					{ entitled: grantedBy(grant, day, sumOf(moved, 'used')), carried: 0 },
					sumOf(moved, 'entitled')
				);
	}
	const granted = counted ? entitlementOf(lookup, person, day) : 0;
	if (granted === null) return undefined;
	const from = windowStart(windowOf(lookup), day, subject.started);
	const eve = addDays(from, -1);
	// a window is carried into within one employment and one law
	const earlier =
		!counted || eve < employed || eve >= day
			? undefined
			: heldOn(kept, code, eve, kept.from !== undefined && eve >= kept.from);
	const before = earlier?.period.startsWith(`${subject.scope}.`) === true ? earlier : undefined;
	const past = moved.filter((row) => row.effective_on <= (previous?.ended_on ?? ''));
	const settled =
		previous?.paid_out === true &&
		(kept.on('leave', code, previous.ended_on)?.payout ?? '').trim() !== '';
	const left =
		previous == null || settled ? undefined : heldOn(kept, code, previous.ended_on, counted);
	const stayed =
		left?.period === period ? Math.max(0, Math.min(left.by_hand, leftIn(left.measures))) : 0;
	return window(
		from,
		{
			entitled: granted + sumOf(past, 'used') - sumOf(past, 'entitled') + stayed,
			carried:
				before === undefined
					? 0
					: carriedOf(lookup, person, leftIn(before.measures), before.measures.entitled ?? 0)
		},
		sumOf(moved, 'entitled') - sumOf(past, 'entitled') + stayed,
		before
	);
};
/** What an event's window was given by a day: once its last day is past, what was not taken lapses. */
const grantedBy = (
	{ days, until }: { readonly days: number; readonly until: string },
	day: string,
	used: number
) => (day > until ? Math.min(days, used) : days);
export const eventPeriods = (
	periods: Accounts[string][string] | undefined,
	scope: string
): PeriodKey[] =>
	Object.keys(periods ?? {})
		.filter(isPeriodKey)
		.filter((period) => period.startsWith(`${scope}.E.`));

/**
 * What sync should have posted of one row for a person, by window: each leave year since their leave is counted here,
 * each event's days, and a claim's limit for the year of the latest day. `days` are today and the last day of each stint
 * that ended, the latest first: a window two of them reach stands as the later one sees it. An earlier stint counts
 * where the leave year of its last day had not ended when their leave began to be counted here. A window the row had and
 * has no more stands at nothing. New law, a new fact and a new window all come to the same call.
 */
export const entitlementPlans = (
	family: Family,
	code: string,
	kept: Kept,
	days: readonly string[],
	balance_id: string,
	accounts: Accounts
): readonly Plan[] => {
	const plans = new Map<string, Plan>();
	const plan = (period: PeriodKey, measures: Readonly<Record<string, number>>, from: string) => {
		if (plans.has(period)) return;
		plans.set(period, {
			source: `entitlement:${balance_id}:${code}:${period}`,
			balance_id,
			wanted: Object.entries(measures).map(([measure, amount]) => ({
				account: family,
				code,
				period,
				measure: measureOf(measure),
				amount,
				unit: family === 'leave' ? ('DAY' as const) : ('MONEY' as const),
				effective_on: from
			}))
		});
	};
	const held = Object.keys(accounts[family]?.[code] ?? {}).filter(isPeriodKey);
	const gone = new Set<PeriodKey>();
	for (const day of days) {
		const now = kept.on(family, code, day);
		if (now === undefined) continue;
		const { lookup, person, subject } = now;
		if (day !== days[0] && windowStart(windowOf(lookup), kept.from ?? day, subject.started) > day)
			continue;
		if (family === 'claim') {
			// a year before holds the limit it was given: the latest employment says it, and no earlier one
			if (
				day === days[0] &&
				lookup.annual_limit != null &&
				claimLimitCode({ code, lookup }) === code
			)
				plan(
					periodKey(subject.scope, windowOf(lookup), day, subject.started),
					{ limit: Number(lookup.annual_limit) },
					windowStart(windowOf(lookup), day, subject.started)
				);
			continue;
		}
		if (Object.keys(openedBy(lookup)).length > 0) {
			if (!fits(lookup, person)) continue;
			const grants = grantsOf(lookup, subject, person, (at) => kept.on(family, code, at)?.lookup);
			for (const [period, grant] of grants) {
				const used = sumOf(movedIn(kept, code, period), 'used');
				plan(period, { entitled: grantedBy(grant, day, used) }, grant.from);
			}
			// a fact no longer held
			for (const period of eventPeriods(accounts[family]?.[code], subject.scope)) gone.add(period);
			continue;
		}
		const latest = heldOn(kept, code, day);
		for (let window = latest; window !== undefined; window = window.before)
			plan(window.period, window.given, window.from);
		// a window the law, or the day their service began, has moved since
		if (latest !== undefined)
			for (const period of held)
				if (
					period.startsWith(`${subject.scope}.`) &&
					!period.includes('.E.') &&
					period.slice(-10) <= day
				)
					gone.add(period);
	}
	for (const period of gone) plan(period, {}, '');
	return [...plans.values()];
};

/**
 * A leave or claim row's person on a day: `starts.service_started_on` is service across stints; unbroken tenure is
 * `employment_started_on`.
 */
export const personOf = (
	contract: JsonObject,
	starts: Starts,
	employer?: JsonObject,
	workEvents: readonly JsonObject[] = []
): LeavePerson => {
	const payroll = objectValue(contract.payroll);
	const extension = objectValue(contract.statutory_parameters);
	const facts = Object.fromEntries(
		Object.entries(extension).filter(([key]) => key !== 'statutory')
	);
	const employerExtension = objectValue(employer?.statutory_parameters ?? {});
	return {
		started: starts.service_started_on,
		partTime: contract.engagement === 'PART_TIME',
		gender: typeof payroll.gender === 'string' ? payroll.gender : null,
		maritalStatus: typeof payroll.marital_status === 'string' ? payroll.marital_status : null,
		terms: objectValue(contract.terms),
		facts,
		stateOwned: employerExtension.state_owned === true,
		workEvents,
		employment: { ...contract, ...starts },
		...(employer === undefined ? {} : { employer })
	};
};

/** An employment as it stands on a day (`employmentOn`), with the starts of its service, as a row of a law reads it. */
export const standingIn = (
	scope: string,
	contract: JsonObject,
	starts: Starts,
	...facts: [employer?: JsonObject, workEvents?: readonly JsonObject[]]
): Omit<RowDay, 'lookup' | 'payout'> => ({
	person: personOf(contract, starts, ...facts),
	subject: { scope, started: starts.service_started_on, events: eventsOf(contract) },
	employed: starts.employment_started_on,
	previous: starts.previous
});
