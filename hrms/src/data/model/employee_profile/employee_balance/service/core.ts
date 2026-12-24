import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { settingsConstants } from '../../../../../lib/contracts.js';
import { Array as Arr, BigDecimal } from 'effect';
import {
	addDays,
	addMonths,
	completedMonths,
	isJsonObject,
	objectsOf,
	Refusal,
	type JsonObject
} from '../../../../../lib/foundation.js';

/**
 * The ledger's pure core. A value lives at `account / code / period / measure`, and a source says what it should have
 * posted there: `diff` compares that with what the source has posted, so a repeat posts nothing.
 */
export const UNITS = ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'] as const;
export type Unit = (typeof UNITS)[number];
const MEASURES = ['total', 'used', 'entitled', 'carried', 'limit', 'paid'] as const;
export type Measure = (typeof MEASURES)[number];
type PeriodLetter = 'Y' | 'M' | 'D' | 'S' | 'B' | 'L' | 'E';
/** `<scope>.<window letter>.<window start>`: the only shape a balance period may take. */
export type PeriodKey = `${string}.${PeriodLetter}.${string}`;
type Key = {
	readonly account: string;
	readonly code: string;
	readonly period: PeriodKey;
	readonly measure: Measure;
};
/** What stands at one key, or should: `amount` is signed. A ledger row holds it as an operation and a plain amount. */
export type Wanted = Key & {
	readonly amount: number;
	readonly unit?: Unit | undefined;
	readonly effective_on: string;
};
/** What a source moves at one key. */
export type Movement = Wanted & { readonly source: string };
export type Accounts = Record<string, Record<string, Record<string, Record<string, number>>>>;

const MEASURE_SET: ReadonlySet<string> = new Set(MEASURES);
export const isMeasure = (value: unknown): value is Measure =>
	typeof value === 'string' && MEASURE_SET.has(value);
export const measureOf = (value: unknown): Measure => {
	if (isMeasure(value)) return value;
	throw new Refusal({ message: `${String(value)}: unknown balance measure.` });
};
const PERIOD = /^[^.]+(?:\.[^.]+)?\.[YMDLSBE]\.\d{4}-\d{2}-\d{2}$/;
export const isPeriodKey = (value: unknown): value is PeriodKey =>
	typeof value === 'string' && PERIOD.test(value);
export const periodOf = (value: unknown): PeriodKey => {
	if (isPeriodKey(value)) return value;
	throw new Refusal({ message: `${String(value)}: malformed balance period.` });
};
export const pathOf = ({ account, code, period, measure }: Key) =>
	[account, code, period, measure].join('/');
/** To so many decimal places. The ledger holds eight: dust from a sum of floats is neither a shortfall nor a movement. */
const exact = (value: number, scale: number) =>
	BigDecimal.toNumberUnsafe(
		BigDecimal.scale(BigDecimal.round(BigDecimal.fromNumberUnsafe(value), { scale }), scale)
	);

/**
 * What takes the rows `held` to the rows `due`, a key at a time: the amount left, and the key's rows, the due ones where
 * there are any. A key that comes to nothing is left out.
 */
export const difference = <Row>(
	due: readonly Row[],
	held: readonly Row[],
	keyOf: (row: Row) => string,
	amountOf: (row: Row) => number,
	scale = 8
) => {
	const [wanted, stands] = [Arr.groupBy(due, keyOf), Arr.groupBy(held, keyOf)];
	const sum = (rows: readonly Row[] = []) => rows.reduce((total, row) => total + amountOf(row), 0);
	return Object.entries({ ...wanted, ...stands, ...wanted }).flatMap(([key, rows]) => {
		const amount = exact(sum(wanted[key]) - sum(stands[key]), scale);
		return amount === 0 ? [] : [{ rows, amount }];
	});
};

/** The movements that take what `posted` holds to what `wanted` says, for one source: the last row of a key dates it. */
export const diff = (
	source: string,
	wanted: readonly Wanted[],
	posted: readonly Wanted[]
): readonly Movement[] =>
	difference(wanted, posted, pathOf, (row) => row.amount).map(({ rows, amount }) => ({
		...Arr.lastNonEmpty(rows),
		amount,
		source
	}));

/** Adds these rows to the balance, in place. */
export const post = (accounts: Accounts, rows: readonly Wanted[]): Accounts => {
	for (const { account, code, period, measure, amount } of rows) {
		const measures = (((accounts[account] ??= {})[code] ??= {})[period] ??= {});
		measures[measure] = exact((measures[measure] ?? 0) + amount, 8);
	}
	return accounts;
};
/** The balance after these movements. A balance only ever holds what its ledger says. */
export const apply = (accounts: Accounts, rows: readonly Wanted[]): Accounts =>
	post(structuredClone(accounts), rows);
/** The balance without these windows, where nothing stands in them any more: the ledger keeps what emptied them. */
export const without = (accounts: Accounts, windows: readonly Key[]): Accounts => {
	const empty = (held: object) => Object.keys(held).length === 0;
	for (const { account, code, period } of windows) {
		const { [account]: codes = {} } = accounts;
		const { [code]: periods = {} } = codes;
		if (Object.values(periods[period] ?? {}).some((amount) => amount !== 0)) continue;
		delete periods[period];
		if (empty(periods)) delete codes[code];
		if (empty(codes)) delete accounts[account];
	}
	return accounts;
};

export const accountsOf = (value: unknown): Accounts => {
	const accounts: Accounts = {};
	for (const [family, codes] of Object.entries(isJsonObject(value) ? value : {}))
		for (const [code, periods] of Object.entries(isJsonObject(codes) ? codes : {}))
			for (const [period, measures] of Object.entries(isJsonObject(periods) ? periods : {}))
				for (const [measure, amount] of Object.entries(isJsonObject(measures) ? measures : {}))
					(((accounts[family] ??= {})[code] ??= {})[period] ??= {})[measure] = Number(amount);
	return accounts;
};

/** What a window of an entitlement has left: never stored, so it can never disagree. */
export const leftIn = (measures: Readonly<Record<string, number>> | undefined): number =>
	(measures?.entitled ?? 0) +
	(measures?.carried ?? 0) +
	(measures?.limit ?? 0) -
	(measures?.used ?? 0);

/** What people see of a window. A claim row pays up to its limit: what was claimed beyond it is neither used nor owed. */
export const seenIn = (account: string, measures: Readonly<Record<string, number>> = {}) => {
	const [used, left] = [measures.used ?? 0, leftIn(measures)];
	return account === 'claim' && left < 0 ? { used: used + left, left: 0 } : { used, left };
};

export type Event = {
	readonly kind: string;
	readonly on: string;
	readonly opened_on?: string | undefined;
	readonly ended_on?: string | undefined;
};
const record = (value: unknown): JsonObject => (isJsonObject(value) ? value : {});
/** The dated facts on a contract: statutory events plus one child-birth event per birthday of a child of theirs. */
export const eventsOf = (contract: JsonObject): readonly Event[] => {
	const statutory = objectsOf(contract.events).flatMap(({ kind, on, opened_on, ended_on }) =>
		typeof kind === 'string' && typeof on === 'string'
			? [
					{
						kind,
						on,
						...(typeof opened_on === 'string' ? { opened_on } : {}),
						...(typeof ended_on === 'string' ? { ended_on } : {})
					}
				]
			: []
	);
	// A multiple birth is one birth event: SPL and the other birth-opened leaves give the same pool as a single
	// birth, so two children born on one day must not grant twice.
	const births = new Set(
		objectsOf(contract.births).flatMap(({ born_on }) =>
			typeof born_on === 'string' ? [born_on] : []
		)
	);
	// a birth the stint records itself (it may open leave before the day) is the same birth as the child's
	for (const { kind, on } of statutory) if (kind === 'CHILD_BIRTH') births.delete(on);
	return [...statutory, ...[...births].map((on) => ({ kind: 'CHILD_BIRTH', on }))];
};
export const openedBy = (lookup: JsonObject) => record(lookup.opened_by);
/**
 * A row with no figure (no bands, grant, limit, entitlement rule or event that opens days) has no limit: the ledger
 * read a rule needs, what a person has left of a row on a day, is unbounded.
 */
export const unlimited = (lookup: JsonObject) =>
	lookup.service_bands == null &&
	lookup.part_time_service_bands == null &&
	lookup.grant_days == null &&
	lookup.annual_limit == null &&
	lookup.entitlement == null &&
	!Object.values(openedBy(lookup)).some((event) => isJsonObject(event) && Number(event.days) > 0);
/** The day an event's window opens, and its key: a later contract change can move `on` under it. */
export const opensOn = (event: Event) => event.opened_on ?? event.on;
/** A day no leave runs out on: an event whose row gives it no months to be taken within. */
export const NEVER = '9999-12-31';
/**
 * The last day leave an event opens may be taken: the day before the months its row gives it are up
 * (`opened_by.<KIND>.use_within_months`, counted from the event's own day); `NEVER` where the row gives none.
 */
export const useBy = (lookup: JsonObject, event: Event): string => {
	const months = Number(record(openedBy(lookup)[event.kind]).use_within_months ?? 0);
	return months > 0 ? addDays(addMonths(event.on, months), -1) : NEVER;
};
/** The event a day counts under for a row it opens: the latest that has started and not ended or run out. */
export const eventOn = (lookup: JsonObject, events: readonly Event[], day: string) =>
	events
		.filter(
			(event) =>
				Object.hasOwn(openedBy(lookup), event.kind) &&
				opensOn(event) <= day &&
				(event.ended_on === undefined || day <= event.ended_on) &&
				day <= useBy(lookup, event)
		)
		.toSorted((left, right) => opensOn(left).localeCompare(opensOn(right)))
		.at(-1);

export type Window =
	| { readonly kind: 'YEAR'; readonly start_month: number }
	| { readonly kind: 'MONTH' }
	| { readonly kind: 'SERVICE_YEAR'; readonly offset_months: number }
	| { readonly kind: 'BLOCK'; readonly months: number }
	| { readonly kind: 'LIFETIME' }
	| { readonly kind: 'EVENT'; readonly on: string };

const LETTER: Readonly<Record<Window['kind'], PeriodLetter>> = {
	YEAR: 'Y',
	MONTH: 'M',
	SERVICE_YEAR: 'S',
	BLOCK: 'B',
	LIFETIME: 'L',
	EVENT: 'E'
};

/** The first day of the window a date falls in. */
export const windowStart = (window: Window, on: string, started: string): string => {
	switch (window.kind) {
		case 'YEAR': {
			const year = Number(on.slice(0, 4)) - (Number(on.slice(5, 7)) >= window.start_month ? 0 : 1);
			return `${year}-${String(window.start_month).padStart(2, '0')}-01`;
		}
		case 'MONTH':
			return `${on.slice(0, 7)}-01`;
		case 'SERVICE_YEAR': {
			const months = completedMonths(started, on) - window.offset_months;
			return addMonths(started, window.offset_months + Math.max(0, Math.floor(months / 12)) * 12);
		}
		case 'BLOCK':
			return addMonths(
				started,
				Math.floor(completedMonths(started, on) / window.months) * window.months
			);
		case 'LIFETIME':
			return started;
		case 'EVENT':
			return window.on;
	}
};

/** Whose pay totals these are. Where each employer withholds on its own, as in China, a move starts them again. */
export const totalsScope = (settings: JsonObject, entity: unknown) =>
	settingsConstants(settings).ytd_scope === 'EMPLOYER'
		? `${String(settings.code)}.${String(entity)}`
		: String(settings.code);

/** `<scope>.<kind>.<window start>`: scope is the country, so a move or a restart of service starts new keys. */
export const periodKey = (scope: string, window: Window, on: string, started: string): PeriodKey =>
	`${scope}.${LETTER[window.kind]}.${windowStart(window, on, started)}`;

/** The window a leave or claim row counts in, from its lookup. */
export const windowOf = (lookup: JsonObject): Window => {
	if (lookup.rolling_months != null)
		return { kind: 'BLOCK', months: Number(lookup.rolling_months) };
	if (lookup.fiscal_year_start_month != null)
		return { kind: 'YEAR', start_month: Number(lookup.fiscal_year_start_month) };
	const offset = Number(lookup.service_offset_months ?? 0);
	if (lookup.window === 'SERVICE_YEAR' || lookup.per_months != null || offset > 0)
		return { kind: 'SERVICE_YEAR', offset_months: offset };
	if (lookup.window === 'LIFETIME') return { kind: 'LIFETIME' };
	return { kind: 'YEAR', start_month: 1 };
};

/** Whom a row's window counts for: their law, the start of their service and the events that open leave. */
export type Subject = {
	readonly scope: string;
	readonly started: string;
	readonly events: readonly Event[];
};
/** The window of a row a day falls in, as its period key. */
export const periodOn = (lookup: JsonObject, subject: Subject, on: string) => {
	const event = eventOn(lookup, subject.events, on);
	const window =
		event === undefined ? windowOf(lookup) : ({ kind: 'EVENT', on: opensOn(event) } as const);
	return periodKey(subject.scope, window, on, subject.started);
};

/** What is left in a code's newest window, where a page or an exit has no date of its own to ask about. */
export const latestLeft = (accounts: Accounts, account: string, code: string): number => {
	const periods = accounts[account]?.[code] ?? {};
	const newest = Object.keys(periods)
		.toSorted((left, right) => left.slice(-10).localeCompare(right.slice(-10)))
		.at(-1);
	return newest === undefined ? 0 : seenIn(account, periods[newest]).left;
};

const MONTHS_HELD = 12;
/** Which periods are old enough to leave the balance by a day: months a year back, and years. Windows of leave stay as long as a year does. */
export const retiredBy = (today: string, yearsHeld: number) => {
	const oldestMonth = addMonths(`${today.slice(0, 7)}-01`, -(MONTHS_HELD + 1));
	const oldestYear = `${Number(today.slice(0, 4)) - yearsHeld}-01-01`;
	return (period: string): boolean => {
		const kind = period.slice(-12, -11);
		return kind === 'E' || kind === 'L' || kind === 'B'
			? false
			: period.slice(-10) < (kind === 'M' ? oldestMonth : oldestYear);
	};
};
/** The movements that empty every window old enough to leave the balance. */
export const expired = (
	accounts: Accounts,
	today: string,
	yearsHeld: number
): readonly Movement[] => {
	const retired = retiredBy(today, yearsHeld);
	return Object.entries(accounts).flatMap(([account, codes]) =>
		Object.entries(codes).flatMap(([code, periods]) =>
			Object.entries(periods).flatMap(([period, measures]) =>
				Object.entries(retired(period) ? measures : {}).map(([measure, amount]) => ({
					account,
					code,
					period: periodOf(period),
					measure: measureOf(measure),
					amount: -amount,
					effective_on: today,
					source: `retention:${today}`
				}))
			)
		)
	);
};
/**
 * What a formula reads, flat: this tax year's totals, every month a year back, and any earlier year by its start. The
 * period is in the key, so a new year or a new country simply reads as empty.
 */
export const viewOf = (
	accounts: Accounts,
	scope: string,
	taxYearStart: number,
	payDate: string
): JsonObject => {
	const year = periodKey(scope, { kind: 'YEAR', start_month: taxYearStart }, payDate, payDate);
	const oldest = addMonths(`${payDate.slice(0, 7)}-01`, -MONTHS_HELD).slice(0, 7);
	const families = [
		['pay', 'total'],
		['statutory', 'paid']
	] as const;
	const totals = (family: string, measure: string, period: string) =>
		Object.fromEntries(
			Object.entries(accounts[family] ?? {}).flatMap(([code, periods]) => {
				const value = periods[period]?.[measure];
				return value === undefined ? [] : [[code, value]];
			})
		);
	const month: Record<string, number> = {};
	const years: Record<string, Record<string, number>> = {};
	for (const [family, measure] of families)
		for (const [code, periods] of Object.entries(accounts[family] ?? {}))
			for (const [period, measures] of Object.entries(periods)) {
				const value = measures[measure];
				if (value === undefined || value === 0) continue;
				const start = period.slice(scope.length + 3);
				if (period.startsWith(`${scope}.M.`) && start.slice(0, 7) >= oldest)
					month[`${start.slice(0, 7)}.${code}`] = value;
				if (period.startsWith(`${scope}.Y.`)) (years[start.slice(0, 4)] ??= {})[code] = value;
			}
	return {
		ytd: totals('pay', 'total', year),
		statutory_contribution: totals('statutory', 'paid', year),
		month,
		years
	};
};

/**
 * The key a ledger sync of these people is scheduled under: who it syncs. A retried effect, or another write for the
 * same people before the sync starts, queues it once; a sync of other people never takes its place.
 */
export const ledgerKey = (employees: Iterable<unknown>): string =>
	`ledger:${bytesToHex(sha256(utf8ToBytes([...new Set([...employees].map(String))].toSorted().join(','))))}`;
