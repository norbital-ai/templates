import { PlainDate, type CarriedWrites, type Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { covers } from '../../../../../lib/dated.js';
import {
	Refusal,
	addMonths,
	isJsonObject,
	jsonObject,
	objectsOf,
	type JsonObject
} from '../../../../../lib/foundation.js';
import {
	byStint,
	idsOf,
	objectValue,
	queryRows,
	refId,
	type Reader
} from '../../../../../lib/reads.js';
import { eventsOf, periodOn, totalsScope, type PeriodKey, type Wanted } from './core.js';
import { employerOn } from '../../../entity/service/company.js';
import { validateRegistered, type Operation } from '../../../jurisdiction/service/registrations.js';
import { employmentOn, startsOf, type Parts, type Starts } from '../../service/person.js';
import { lawsAt, lawsWith, type Law } from '../../../jurisdiction/service/law.js';
import { type LeavePerson, type LeaveRow } from './entitlement.js';
import {
	LEAVE,
	carry,
	inverted,
	movementOf,
	postedBy,
	stintsOf,
	stintsRead,
	uniqueIds,
	type Plan
} from './ledger_store.js';
import {
	adhocWanted,
	claimWanted,
	leaveWanted,
	payslipLeave,
	type Family,
	type RowDay,
	type RowOn
} from './posting_plans.js';

export const rowOfCatalog = (row: JsonObject): LeaveRow => ({
	code: String(row.code),
	lookup: objectValue(row.lookup)
});
/**
 * The facts a leave row can read about a person, from their employment (`employmentOn`) and their employer as they stand
 * on the day. Its rule reads the starts worked out from the stints as the employment's `service_started_on` and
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

/** Rows read, by model. */
export type Found = Readonly<Record<string, readonly JsonObject[] | undefined>>;
type Entries = 'leave_catalog_entry' | 'claim_catalog_entry' | 'adhoc_catalog_entry';
/**
 * What a batch of entries reads, in two requests: every stint of their people, then those stints' dated rows and
 * dependants, the people's balances, what the batch's entries posted and the laws their companies answer to. A leave
 * batch also reads its stints' open entries and what they posted, the people's leave on the batch's days, and what
 * plans those days; where those days hold leave that is not open, a third request reads what it posted. Every check
 * and the posting read it.
 */
export type Known = {
	/** Every stint of the people, by its id. */
	readonly parts: ReadonlyMap<string, Parts>;
	/** The lineage (`settings_code`) of each entity the people's stints name, for their service start. */
	readonly lineage: ReadonlyMap<string, string>;
	/** The law of a jurisdiction code as it stands on a day. */
	readonly laws: (code: unknown, day: string) => Law | undefined;
	/** How each stint stands on a day. */
	readonly stands: ReadonlyMap<string, StandOn>;
	readonly balance: ReadonlyMap<string, JsonObject>;
	readonly entries: readonly JsonObject[];
	readonly posted: readonly JsonObject[];
	readonly captures: ReadonlyMap<string, readonly JsonObject[]>;
	/** What plans the people's days, read for leave alone: holidays, pay groups, shifts, patterns and roster rows. */
	readonly plan: Found;
};
export const known = Effect.fn('ledger.known')(function* (
	read: Reader,
	model: Entries,
	entries: readonly JsonObject[]
) {
	const named = idsOf('employment', uniqueIds(entries, 'employment_id'));
	const dates = entries
		.flatMap((entry) => objectsOf(entry.days))
		.map((day) => String(day.date ?? day.incurred_on))
		.toSorted();
	// leave falls only on days the person works: their companies' holidays, shifts and patterns, and their roster rows
	// ponytail: roster rows a month either side of the days asked; a holiday replacing a day further off reads its plan
	const planned = model === LEAVE && dates.length > 0;
	const [first = '1970-01-01', last = first] = [dates[0], dates.at(-1)];
	// every stint of the entries' people, with its company's law code; for leave, the open entries of the batch's
	// stints, whose postings say which of them wait for approval
	const { employment: stints, leave_catalog_entry: open } = yield* queryRows({
		employment: read.employment({
			name: 'chain',
			where: { employee_id: { is: { employment: { some: { id: { in: named } } } } } },
			omit: [
				'employee_number',
				'effective_range',
				'service_started_on',
				'ending',
				'events',
				'employee_id.employment'
			],
			limit: 10000
		}),
		leave_catalog_entry: read.leave_catalog_entry({
			name: 'row',
			where: { employment_id: { in: planned ? named : [] }, payroll_run_id: { is_null: true } },
			limit: 10000
		})
	});
	const people = idsOf(
		'employee_profile',
		stints.flatMap((row) => refId(row.employee_id) ?? [])
	);
	const entities = stints.flatMap((row) => (isJsonObject(row.entity_id) ? [row.entity_id] : []));
	// whose leave and plans are read: nobody's for a claim or an ad hoc entry
	const whose = planned ? people : [];
	const companies = idsOf('entity', planned ? entities.map((row) => row.id) : []);
	const sources = [...entries, ...open].map((row) => `${model}:${String(row.id)}`);
	// what entries posted, by their own sources: never the person's history
	const posted = (named: readonly string[]) =>
		read.ledger_entry({ name: 'row', where: postedBy(named), omit: ['note'], limit: 10000 });
	// the people's leave on the batch's days, from its first to its last: what a half-day may collide with
	const sameDays = {
		incurred_on: { gte: PlainDate.unsafe(first), lte: PlainDate.unsafe(last) }
	};
	const codes = entities.map((row) => row.settings_code);
	const { got: own, laws } = yield* lawsWith(read, codes, (law) =>
		queryRows({
			...stintsRead(read, people),
			...law,
			employee_balance: read.employee_balance({
				name: 'row',
				where: { employee_id: { in: people } },
				omit: ['kept_from'],
				limit: 10000
			}),
			ledger_entry: posted(sources),
			leave_catalog_entry: read.leave_catalog_entry({
				name: 'payroll',
				where: {
					employment_id: { is: { employee_id: { in: whose } } },
					leave_catalog_entry_day: { some: sameDays }
				},
				omit: ['leave_catalog_entry_day'],
				limit: 10000
			}),
			// every slot of the batch's own and the open entries; the people's other slots only on the batch's days
			leave_catalog_entry_day: read.leave_catalog_entry_day({
				name: 'default',
				where: {
					or: [
						{
							leave_entry_id: {
								in: idsOf('leave_catalog_entry', planned ? uniqueIds(entries, 'id') : [])
							}
						},
						{
							leave_entry_id: {
								is: {
									employment_id: { in: planned ? named : [] },
									payroll_run_id: { is_null: true }
								}
							}
						},
						{
							...sameDays,
							leave_entry_id: { is: { employment_id: { is: { employee_id: { in: whose } } } } }
						}
					]
				},
				omit: [
					'leave_entry_id.employment_id',
					'leave_entry_id.catalog_code',
					'leave_entry_id.payroll_run_id'
				],
				limit: 10000
			}),
			roster_entry: read.roster_entry({
				name: 'payroll',
				where: {
					employment_id: { is: { employee_id: { in: whose } } },
					work_date: {
						gte: addMonths(first, -1),
						lte: addMonths(last, 1)
					}
				},
				omit: [
					'actual_worked_intervals',
					'planned_overtime_intervals',
					'overtime_as_time_off',
					'employment_id.employee_id'
				],
				limit: 10000
			}),
			holiday: read.holiday({
				name: 'kiosk',
				where: { entity_id: { in: companies } },
				omit: ['entity_id', 'name', 'kind'],
				limit: 10000
			}),
			pay_group: read.pay_group({
				name: 'row',
				where: { entity_id: { in: companies } },
				limit: 1000
			}),
			shift_pattern: read.shift_pattern({
				name: 'kiosk',
				where: { entity_id: { in: companies } },
				limit: 1000
			}),
			shift_definition: read.shift_definition({
				name: 'kiosk',
				where: { entity_id: { in: companies } },
				limit: 1000
			}),
			// the employer a leave row's rule reads, for a leave year judged by its rule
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
		}).pipe(
			Effect.map((rows) => ({
				...rows,
				leave_catalog_entry: rows.leave_catalog_entry.map(byStint),
				roster_entry: rows.roster_entry.map(byStint)
			}))
		)
	);
	// the stored leave a check judges against: the open entries and those on the batch's days, each once
	const stored = [
		...new Map([...open, ...own.leave_catalog_entry].map((row) => [row.id, row])).values()
	];
	// Leave found on the batch's days that is not open (a run has paid it, or it is of the person's other stint) was not
	// asked what it posted. The ledger says whether an entry has posted: unread, a posted one would stand as waiting for
	// approval and be counted a second time.
	const asked = new Set(sources);
	const unread = stored
		.map((row) => `${model}:${String(row.id)}`)
		.filter((source) => !asked.has(source));
	const late =
		unread.length === 0 ? [] : (yield* queryRows({ ledger_entry: posted(unread) })).ledger_entry;
	return {
		...knownOf({ ...own, ledger_entry: [...own.ledger_entry, ...late] }, laws),
		entries: stored
	};
});
/** `Known` from the rows read: the people's stints with their dated rows (`stintsRead`'s roots) and what was read beside them. */
export const knownOf = (found: Found, laws: Known['laws']): Known => {
	const { parts, lineage } = stintsOf(found);
	return {
		parts: new Map(parts.map((held) => [String(held.stint.id), held])),
		lineage,
		laws,
		stands: standsOf(parts, lineage, laws, found),
		balance: new Map((found.employee_balance ?? []).map((row) => [String(row.employee_id), row])),
		entries: found.leave_catalog_entry ?? [],
		posted: found.ledger_entry ?? [],
		captures: Map.groupBy(found.leave_catalog_entry_day ?? [], (row) =>
			String(refId(row.leave_entry_id))
		),
		plan: found
	};
};
/**
 * A batch of entries' read (`Known`, two crossings, or three), and with an `operation` its registered rules' validation
 * beside it: both start together, so each crossing carries both, and the slower of the two sets the count.
 */
export const entryRead = (
	read: Reader,
	model: Entries,
	entries: readonly JsonObject[],
	operation?: Operation,
	before?: readonly (JsonObject | undefined)[]
) =>
	Effect.all(
		[
			known(read, model, entries),
			operation === undefined
				? Effect.void
				: validateRegistered(read, model, operation, entries, before)
		],
		{ concurrency: 'unbounded' }
	).pipe(Effect.map(([read]) => read));

/**
 * The law an entry answers to: its company's, in force on the entry's own day. That day is a claim's or an ad hoc
 * entry's `incurred_on` and a leave entry's first slot; an entry with no slot posts nothing under any law.
 */
export const lawOf = (
	known: Pick<Known, 'parts' | 'lineage' | 'laws' | 'captures'>,
	entry: JsonObject
): Law | undefined => {
	const stint = known.parts.get(String(entry.employment_id))?.stint;
	return stint === undefined
		? undefined
		: known.laws(known.lineage.get(String(stint.entity_id)), dayOf(known, entry));
};
/** The half-days of an entry: a batch's own states them (a slot taken off it is gone); a stored one's are its children. */
const slotsOf = (known: Pick<Known, 'captures'>, entry: JsonObject) =>
	objectsOf(entry.days ?? known.captures.get(String(entry.id))).map((slot) => ({
		date: String(slot.date ?? slot.incurred_on),
		part: String(slot.part)
	}));
const dayOf = (known: Pick<Known, 'captures'>, entry: JsonObject): string =>
	typeof entry.incurred_on === 'string'
		? entry.incurred_on
		: (slotsOf(known, entry)
				.map((slot) => slot.date)
				.toSorted()[0] ?? '');

/** A person on a day as a leave or claim row reads them, and the rows of the law they answer to. */
export interface Stand extends Omit<RowDay, 'lookup' | 'payout'> {
	readonly rowOf: (family: Family, code: string) => Pick<RowDay, 'lookup' | 'payout'> | undefined;
}
/** Each day worked out once. */
export const byDay = <Answer>(work: (day: string) => Answer) => {
	const days = new Map<string, { readonly answer: Answer }>();
	return (day: string): Answer => {
		const held = days.get(day) ?? { answer: work(day) };
		days.set(day, held);
		return held.answer;
	};
};
export const rowsBy =
	(standOn: (day: string) => Stand | undefined): RowOn =>
	(family, code, day) => {
		const stand = standOn(day);
		const row = stand?.rowOf(family, code);
		return stand === undefined || row === undefined ? undefined : { ...stand, ...row };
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
/** A stint on a day: its employment as it stands then, under its company's law of that day; none where no law holds. */
type StintStand = Stand & { readonly contract: JsonObject; readonly law: Law };
export type StandOn = (day: string) => StintStand | undefined;
/**
 * How each of these stints stands on a day; `parts` are every stint of their people, and `found` holds their companies,
 * with what changed in them and what happened there, where it was read.
 */
export const standsOf = (
	parts: readonly Parts[],
	lineage: Known['lineage'],
	laws: Known['laws'],
	found: Found = {}
): ReadonlyMap<string, StandOn> => {
	const stints = parts.map((held) => held.stint);
	const changes = Map.groupBy(found.entity_change ?? [], (row) => String(row.entity_id));
	const events = (found.work_event ?? []).map((row) =>
		jsonObject({ ...row, code: row.catalog_code })
	);
	return new Map(
		parts.map((own) => {
			const entity = String(own.stint.entity_id);
			const company = found.entity?.find((row) => row.id === entity);
			const theirs = events.filter(
				(event) =>
					event.entity_id === entity &&
					(event.employment_id == null || event.employment_id === own.stint.id)
			);
			const standOn = byDay((day): StintStand | undefined => {
				const law = laws(lineage.get(entity), day);
				if (law === undefined) return undefined;
				const contract = employmentOn(own, day);
				return {
					contract,
					law,
					rowOf: (family, code) => {
						const row = law.rows[`${family}_catalog`].find((item) => item.code === code);
						return (
							row && {
								lookup: rowOfCatalog(row).lookup,
								payout: typeof row.payout === 'string' ? row.payout : ''
							}
						);
					},
					...standingIn(
						law.code,
						contract,
						startsOf(contract, stints, lineage),
						company && employerOn(company, changes.get(entity) ?? [], day),
						theirs
					)
				};
			});
			return [String(own.stint.id), standOn];
		})
	);
};

/**
 * What each entry should post, from what its batch read: a day of leave under the law and the terms of that day. A
 * record that is gone is not here: its delete inverts it.
 */
export const entryPlans = (
	known: Pick<Known, 'parts' | 'lineage' | 'laws' | 'balance' | 'captures' | 'stands'>,
	family: Family | 'adhoc',
	model: string,
	entries: readonly JsonObject[]
): readonly Plan[] => {
	/** None where no law holds the entry's row on its day: what it posted stands. */
	const wantedOf = (entry: JsonObject, on: RowOn): readonly Wanted[] | undefined => {
		const code = String(entry.catalog_code);
		if (family === 'leave') {
			const taken = [
				...new Map(
					slotsOf(known, entry).map(({ date, part }) => [`${date}/${part}`, date])
				).values()
			].flatMap((date) => leaveWanted(on, code, date));
			return taken.length === 0 ? undefined : taken;
		}
		if (family === 'claim') {
			const row = on(family, code, String(entry.incurred_on));
			return row && [claimWanted(entry, { code, lookup: row.lookup }, row.subject)];
		}
		const law = lawOf(known, entry);
		const row = law?.rows.adhoc_catalog.find((item) => item.code === code);
		return law === undefined || row === undefined
			? undefined
			: adhocWanted(entry, rowOfCatalog(row), {
					scope: totalsScope(
						law.settings,
						known.parts.get(String(entry.employment_id))?.stint.entity_id
					),
					taxYearStart: Number(law.settings.tax_year_start_month ?? 1)
				});
	};
	return entries.flatMap((entry) => {
		const id = String(entry.employment_id);
		const standOn = known.stands.get(id);
		const balance = known.balance.get(String(known.parts.get(id)?.stint.employee_id));
		if (standOn === undefined || balance === undefined) return [];
		const wanted = wantedOf(entry, rowsBy(standOn));
		return wanted === undefined
			? []
			: [{ source: `${model}:${String(entry.id)}`, balance_id: String(balance.id), wanted }];
	});
};

const UNOPENED =
	"This person's balance is not open yet. It opens when the ledger sync after their hire finishes; try again then.";

const FAMILY = {
	leave_catalog_entry: 'leave',
	claim_catalog_entry: 'claim',
	adhoc_catalog_entry: 'adhoc'
} as const;

/** What these entries post, as their own write carries it, from what their batch read. */
export const entryPostings = Effect.fn('ledger.entryPostings')(function* (
	known: Known,
	model: Entries,
	entries: readonly JsonObject[]
) {
	// no balance row, no posting: the entry would stand, or be approved, with nothing on the ledger
	const closed = entries.find((entry) => {
		const stint = known.parts.get(String(entry.employment_id))?.stint;
		return stint !== undefined && !known.balance.has(String(stint.employee_id));
	});
	if (closed !== undefined) return yield* Effect.fail(new Refusal({ message: UNOPENED }));
	return carry(entryPlans(known, FAMILY[model], model, entries), known.posted, [
		...known.balance.values()
	]);
});
/** What these entries, deleted, posted: inverted, as their delete carries it. */
export const entriesUndone = (known: Known, model: Entries, entries: readonly JsonObject[]) => {
	const sources = new Set(entries.map((entry) => `${model}:${String(entry.id)}`));
	return inverted(
		known.posted.filter((row) => sources.has(String(row.source))),
		[...known.balance.values()]
	);
};

/** What these sources posted to these people's leave, inverted, as the write that takes them back carries it. */
export const postingsUndone = Effect.fn('ledger.postingsUndone')(function* (
	read: Reader,
	sources: readonly string[],
	employees: readonly Id<'employee_profile'>[]
) {
	const { ledger_entry, employee_balance } = yield* queryRows({
		ledger_entry: read.ledger_entry({
			name: 'row',
			where: postedBy(sources),
			omit: ['note'],
			limit: 10000
		}),
		employee_balance: read.employee_balance({
			name: 'row',
			where: { employee_id: { in: employees } },
			limit: 10000
		})
	});
	return inverted(ledger_entry, employee_balance);
});

/**
 * What closed payslips post: overtime taken as time off, and the leave an exit settled. What they paid is on the
 * payslips themselves.
 */
export const leavePostings = Effect.fn('ledger.leavePostings')(function* (
	read: Reader,
	slips: readonly {
		readonly source: string;
		readonly employee: string;
		readonly breakdown: JsonObject;
	}[]
) {
	const posting = slips
		.map((slip) => ({ ...slip, wanted: payslipLeave(slip.breakdown) }))
		.filter(({ wanted }) => wanted.length > 0);
	if (posting.length === 0) return {};
	const { employee_balance: balances } = yield* queryRows({
		employee_balance: read.employee_balance({
			name: 'row',
			where: {
				employee_id: {
					in: idsOf(
						'employee_profile',
						posting.map(({ employee }) => employee)
					)
				}
			},
			limit: 10000
		})
	});
	const balance = new Map(balances.map((row) => [String(row.employee_id), String(row.id)]));
	const plans = [];
	for (const { source, employee, wanted } of posting) {
		const balance_id = balance.get(employee);
		if (balance_id === undefined) return yield* Effect.fail(new Refusal({ message: UNOPENED }));
		plans.push({ source, balance_id, wanted });
	}
	return carry(plans, [], balances);
});

/** What HR adjusts by hand: a leave row's entitled days, in half days, or hours on a row that counts in hours, or a claim row's limit. */
const ADJUSTABLE = {
	leave: { measure: 'entitled', units: ['DAY', 'HOUR'] },
	claim: { measure: 'limit', units: ['MONEY'] }
} as const;
const ADJUSTMENT_SHAPE =
	"A manual adjustment adds to or takes from a leave row's entitled days (in half days, or hours where the row counts in hours) or a claim row's limit, on a date, with a note naming its cause. Its period and source are worked out, never typed.";
/**
 * HR's manual adjustment of a balance, written on the employee profile: each row moves one leave or claim row of the
 * law in force for the person on its date, in that row's window holding the date. Its `period` and `source`
 * (`manual:<row id>`) are worked out here; the balance move rides in the same write.
 */
export const manualAdjustments = Effect.fn('ledger.manualAdjustments')(function* (
	read: Reader,
	rows: readonly JsonObject[]
) {
	const refuse = (message: string) => Effect.fail(new Refusal({ message }));
	for (const row of rows) {
		const shape =
			row.account === 'leave' || row.account === 'claim' ? ADJUSTABLE[row.account] : undefined;
		const amount = Number(row.amount);
		if (
			shape === undefined ||
			row.measure !== shape.measure ||
			!shape.units.some((unit) => unit === row.unit) ||
			(row.operation !== 'ADD' && row.operation !== 'DEDUCT') ||
			!(amount > 0) ||
			(row.unit === 'DAY' && !Number.isInteger(amount * 2)) ||
			row.period != null ||
			row.source != null ||
			typeof row.note !== 'string' ||
			row.note.trim() === ''
		)
			return yield* refuse(ADJUSTMENT_SHAPE);
	}
	const { employee_balance: balances } = yield* queryRows({
		employee_balance: read.employee_balance({
			name: 'row',
			where: { id: { in: idsOf('employee_balance', uniqueIds(rows, 'balance_id')) } },
			limit: 10000
		})
	});
	const people = idsOf('employee_profile', uniqueIds(balances, 'employee_id'));
	const { parts, lineage } = stintsOf(yield* queryRows(stintsRead(read, people)));
	const laws = yield* lawsAt(read, [...lineage.values()]);
	const stands = standsOf(parts, lineage, laws);
	const balance = new Map(balances.map((row) => [String(row.id), row]));
	const keys: { readonly period: PeriodKey; readonly source: string }[] = [];
	const plans: Plan[] = [];
	for (const row of rows) {
		const date = String(row.effective_on);
		const held = balance.get(String(row.balance_id));
		const own = parts.find(
			({ stint }) => stint.employee_id === held?.employee_id && covers(stint.effective_range, date)
		);
		if (held === undefined || own === undefined)
			return yield* refuse(`No employment of this person covers ${date}.`);
		const stand = stands.get(String(own.stint.id))?.(date);
		const lookup = stand?.rowOf(
			row.account === 'claim' ? 'claim' : 'leave',
			String(row.code)
		)?.lookup;
		if (stand === undefined || lookup === undefined)
			return yield* refuse(
				`${String(row.code)} is not a ${String(row.account)} row of the law in force on ${date}.`
			);
		// a leave row counts in days, or in hours where it says so
		if (row.account === 'leave' && row.unit !== (lookup.unit === 'HOUR' ? 'HOUR' : 'DAY'))
			return yield* refuse(ADJUSTMENT_SHAPE);
		const period = periodOn(lookup, stand.subject, date);
		const source = `manual:${String(row.id)}`;
		keys.push({ period, source });
		plans.push({ source, balance_id: held.id, wanted: [movementOf({ ...row, period })] });
	}
	// the row written by hand is itself the ledger's: only the balance is carried
	const { employee_balance } = carry(plans, [], balances);
	return { keys, onApproved: { employee_balance } satisfies CarriedWrites };
});
