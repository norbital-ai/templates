import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import { Refusal, isJsonObject, type JsonObject } from '../../../../../lib/foundation.js';
import { idsOf, objectValue, queryRows, type Reader } from '../../../../../lib/reads.js';
import { eventsOf, totalsScope, type Wanted } from './core.js';
import { employerOn } from '../../../entity/service/company.js';
import { validateRegistered, type Operation } from '../../../jurisdiction/service/registrations.js';
import { employmentOn, startsOf, type Parts, type Starts } from '../../service/person.js';
import { lawsAt, lawsWith, type Law } from '../../../jurisdiction/service/law.js';
import { type LeavePerson, type LeaveRow } from './entitlement.js';
import {
	FIELDS,
	LEAVE,
	carry,
	inverted,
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
	readonly plan: Readonly<Record<string, readonly JsonObject[]>>;
};
export const known = Effect.fn('ledger.known')(function* (
	read: Reader,
	model: Entries,
	entries: readonly JsonObject[]
) {
	const named = idsOf('employment', uniqueIds(entries, 'employment_id'));
	// leave falls only on days the person works: their companies' holidays, shifts and patterns, and their roster rows
	// ponytail: roster rows a month either side of the days asked; a holiday replacing a day further off reads its plan
	const dates = entries
		.flatMap((entry) => (Array.isArray(entry.days) ? entry.days : []))
		.filter(isJsonObject)
		.map((day) => String(day.date ?? day.incurred_on))
		.toSorted();
	const [first, last] = [dates[0], dates.at(-1)];
	const month = (day: string, months: number) =>
		DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(day), { months }));
	const planned = model === LEAVE && first !== undefined && last !== undefined;
	// every stint of the entries' people, with its company's law code; for leave, the open entries of the batch's
	// stints, whose postings say which of them wait for approval
	const { employment: stints, leave_catalog_entry: open } = yield* queryRows(read, {
		employment: {
			where: { employee_id: { is: { employment: { some: { id: { in: named } } } } } },
			fields: ['employee_id', 'entity_id'],
			limit: 10000,
			entity_id: { fields: ['settings_code'] }
		},
		leave_catalog_entry: {
			where: { employment_id: { in: planned ? named : [] }, payroll_run_id: { is_null: true } },
			limit: 10000
		}
	});
	const people = idsOf('employee_profile', uniqueIds(stints, 'employee_id'));
	const companies = idsOf(
		'entity',
		planned
			? stints.map((row) => (isJsonObject(row.entity_id) ? row.entity_id.id : row.entity_id))
			: []
	);
	const sources = [...entries, ...open].map((row) => `${model}:${String(row.id)}`);
	// what entries posted, by their own sources: never the person's history
	const posted = (named: readonly string[]) =>
		({ where: postedBy(named), fields: FIELDS, limit: 10000 }) as const;
	// the people's leave on the batch's days, from its first to its last: what a half-day may collide with
	const sameDays = {
		incurred_on: {
			gte: PlainDate.unsafe(first ?? '1970-01-01'),
			lte: PlainDate.unsafe(last ?? '1970-01-01')
		}
	};
	const codes = stints.flatMap((row) =>
		isJsonObject(row.entity_id) ? [row.entity_id.settings_code] : []
	);
	const { got: own, laws } = yield* lawsWith(read, codes, (law) =>
		queryRows(read, {
			...stintsRead(people),
			...law,
			employee_balance: {
				where: { employee_id: { in: people } },
				fields: ['employee_id', 'account', 'revision'],
				limit: 10000
			},
			ledger_entry: posted(sources),
			leave_catalog_entry: {
				where: {
					employment_id: { is: { employee_id: { in: planned ? people : [] } } },
					leave_catalog_entry_day: { some: sameDays }
				},
				limit: 10000
			},
			// every slot of the batch's own and the open entries; the people's other slots only on the batch's days
			leave_catalog_entry_day: {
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
							leave_entry_id: {
								is: { employment_id: { is: { employee_id: { in: planned ? people : [] } } } }
							}
						}
					]
				},
				fields: ['leave_entry_id', 'incurred_on', 'part'],
				limit: 10000
			},
			roster_entry: {
				where: {
					employment_id: { is: { employee_id: { in: planned ? people : [] } } },
					work_date: {
						gte: PlainDate.unsafe(month(first ?? '1970-01-01', -1)),
						lte: PlainDate.unsafe(month(last ?? '1970-01-01', 1))
					}
				},
				fields: ['employment_id', 'work_date', 'shift_definition_id'],
				limit: 10000
			},
			holiday: {
				where: { entity_id: { in: companies } },
				fields: ['date', 'published_at', 'employee_id', 'replaces', 'given_to'],
				limit: 10000
			},
			pay_group: {
				where: { entity_id: { in: companies } },
				fields: ['payment_schedule'],
				limit: 1000
			},
			shift_pattern: {
				where: { entity_id: { in: companies } },
				fields: ['pattern', 'effective_range'],
				limit: 1000
			},
			shift_definition: {
				where: { entity_id: { in: companies } },
				fields: ['variant'],
				limit: 1000
			},
			// the employer a leave row's rule reads, for a leave year judged by its rule
			entity: { where: { id: { in: companies } }, fields: ['id', 'settings_code'], limit: 50 },
			entity_change: { where: { entity_id: { in: companies } }, limit: 10000 }
		})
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
		unread.length === 0
			? []
			: (yield* queryRows(read, { ledger_entry: posted(unread) })).ledger_entry;
	return knownOf(
		{ ...own, ledger_entry: [...own.ledger_entry, ...late] },
		stored,
		own.leave_catalog_entry_day,
		laws
	);
});
/**
 * `Known` from the rows `known` read: the people's stints with their dated rows (`stintsRead`'s roots), their balances,
 * ledger rows and plan rows in `found`, their stored `entries` and those entries' slots.
 */
const knownOf = (
	found: Readonly<Record<string, readonly JsonObject[] | undefined>>,
	entries: readonly JsonObject[],
	captures: readonly JsonObject[],
	laws: Known['laws']
): Known => {
	const { parts, lineage } = stintsOf(found);
	const changes = Map.groupBy(found.entity_change ?? [], (row) => String(row.entity_id));
	const entities = new Map((found.entity ?? []).map((entity) => [String(entity.id), entity]));
	return {
		stands: standsOf(parts, lineage, laws, (id, day) => {
			const entity = entities.get(id);
			return entity === undefined ? undefined : employerOn(entity, changes.get(id) ?? [], day);
		}),
		parts: new Map(parts.map((held) => [String(held.stint.id), held])),
		lineage,
		laws,
		balance: new Map((found.employee_balance ?? []).map((row) => [String(row.employee_id), row])),
		entries,
		posted: found.ledger_entry ?? [],
		captures: Map.groupBy(captures, (row) => String(row.leave_entry_id)),
		plan: {
			holiday: found.holiday ?? [],
			pay_group: found.pay_group ?? [],
			shift_pattern: found.shift_pattern ?? [],
			shift_definition: found.shift_definition ?? [],
			roster_entry: found.roster_entry ?? []
		}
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
	operation?: Operation
) =>
	Effect.all(
		[
			known(read, model, entries),
			operation === undefined ? Effect.void : validateRegistered(read, model, operation, entries)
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
const dayOf = (known: Pick<Known, 'captures'>, entry: JsonObject): string =>
	typeof entry.incurred_on === 'string'
		? entry.incurred_on
		: ((Array.isArray(entry.days) ? entry.days : (known.captures.get(String(entry.id)) ?? []))
				.filter(isJsonObject)
				.map((slot) => String(slot.date ?? slot.incurred_on))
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
export type StintStand = Stand & { readonly contract: JsonObject; readonly law: Law };
export type StandOn = (day: string) => StintStand | undefined;
/** How each of these stints stands on a day; `parts` are every stint of their people. */
export const standsOf = (
	parts: readonly Parts[],
	lineage: Known['lineage'],
	laws: Known['laws'],
	employerIn: (entity: string, day: string) => JsonObject | undefined,
	eventsFor: (contract: JsonObject) => readonly JsonObject[] = () => []
): ReadonlyMap<string, StandOn> => {
	const stints = parts.map((held) => held.stint);
	return new Map(
		parts.map((own) => {
			const entity = String(own.stint.entity_id);
			const standOn = byDay((day): StintStand | undefined => {
				const law = laws(lineage.get(entity), day);
				if (law === undefined) return undefined;
				const contract = employmentOn(own, day);
				const starts = startsOf(contract, stints, lineage);
				return {
					contract,
					law,
					rowOf: (family, code) => {
						const row = law.rows[`${family}_catalog`].find((item) => item.code === code);
						return row === undefined
							? undefined
							: {
									lookup: rowOfCatalog(row).lookup,
									payout: typeof row.payout === 'string' ? row.payout : ''
								};
					},
					...standingIn(law.code, contract, starts, employerIn(entity, day), eventsFor(contract))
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
	/** The half-days of an entry: a batch's own states them (a slot taken off it is gone); a stored one's are its children. */
	const slotsOf = (entry: JsonObject) =>
		new Map(
			(Array.isArray(entry.days) ? entry.days : (known.captures.get(String(entry.id)) ?? []))
				.filter(isJsonObject)
				.map((slot) => {
					const date = String(slot.date ?? slot.incurred_on);
					return [`${date}/${String(slot.part)}`, date];
				})
		).values();
	/** None where no law holds the entry's row on its day: what it posted stands. */
	const wantedOf = (entry: JsonObject, on: RowOn): readonly Wanted[] | undefined => {
		const code = String(entry.catalog_code);
		if (family === 'leave') {
			const taken = [...slotsOf(entry)].flatMap((date) => leaveWanted(on, code, date));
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
					scope: totalsScope(law.settings, entry.entity_id),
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
	const { ledger_entry, employee_balance } = yield* queryRows(read, {
		ledger_entry: { where: postedBy(sources), fields: FIELDS, limit: 10000 },
		employee_balance: {
			where: { employee_id: { in: employees } },
			fields: ['account', 'revision'],
			limit: 10000
		}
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
	const { employee_balance: balances } = yield* queryRows(read, {
		employee_balance: {
			where: {
				employee_id: {
					in: idsOf(
						'employee_profile',
						posting.map(({ employee }) => employee)
					)
				}
			},
			fields: ['employee_id', 'account', 'revision'],
			limit: 10000
		}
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
