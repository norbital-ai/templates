import { DateTime, Effect } from 'effect';
import {
	getErrorMessage,
	isJsonObject,
	jsonObject,
	Refusal,
	type Json
} from '../../../../service/foundation/+service.js';
import { JsonObject } from '../../../../service/contracts/io.js';
import { idsOf, queryRows, type Reader } from '../../../../service/reads/io.js';
import { refId } from '../../../../service/foundation/+service.js';
import {
	keyOf,
	matches,
	resolveRead,
	ruleRead,
	unreadable,
	whereOf,
	type RuleReader
} from './rule_reads.js';
import { LAW_ROWS, lawsWith, type Law, type LawFamily } from './law.js';
import { employerOn } from '../../entity/service/company.js';
import {
	chainOf,
	employmentOn,
	partsIn,
	startsOf,
	type Parts,
	type Starts
} from '../../employee_profile/service/person.js';

export type Operation = 'create' | 'update' | 'delete' | 'exit';

/** Work that may refuse, as its refusal: what it throws is no defect. */
export const attempted = <Answer>(at: string, work: () => Answer) =>
	Effect.try({
		try: work,
		catch: (cause) =>
			cause instanceof Refusal
				? cause
				: new Refusal({ message: `${at}: ${getErrorMessage(cause)}` })
	});

export const rangeObject = (value: unknown): JsonObject | undefined => {
	if (isJsonObject(value)) return value;
	if (typeof value !== 'string') return undefined;
	const match = /^\[([^,]*),([^)]*)\)$/.exec(value);
	if (match === null) return undefined;
	// a stored daterange is half-open: its exclusive end is the day after the model's inclusive `to`
	return {
		from: match[1] || null,
		to:
			match[2] && /^\d{4}-\d{2}-\d{2}$/.test(match[2])
				? DateTime.formatIsoDate(DateTime.subtract(DateTime.makeUnsafe(match[2]), { days: 1 }))
				: null
	};
};

/** A ranged record's first day, from a written row or its stored half-open range. */
export const startOf = (row: JsonObject): unknown => rangeObject(row.effective_range)?.from;
/** The days of a leave's slots, as a written row or a stored one carries them. */
const slotDays = (slots: unknown): readonly string[] =>
	(Array.isArray(slots) ? slots : []).flatMap((slot) => {
		const day = isJsonObject(slot) ? (slot.date ?? slot.incurred_on) : null;
		return typeof day === 'string' ? [day] : [];
	});
const firstSlot = (row: JsonObject): string | undefined =>
	[...slotDays(row.days), ...slotDays(row.leave_catalog_entry_day)].toSorted()[0];

/** What a dated record is to the law. */
interface Dated {
	/** The day it is its own: it answers to the law in force then. */
	readonly on: (row: JsonObject) => unknown;
	/** The law family its `catalog_code` names. */
	readonly catalog?: LawFamily;
	/** The days payroll prices it on, each in its stint. */
	readonly priced?: (row: JsonObject) => readonly unknown[];
	/** A bonus or correction may be paid after the last day, by an off-cycle run. */
	readonly after_last_day?: true;
	/** Its catalogue row's own `eligibility` decides whether it may be raised. */
	readonly gated?: true;
}
/** The dated records a law reads. Any other record stands where its stint, its person or its company does. */
export const DATED: Readonly<Record<string, Dated>> = {
	employment: { on: startOf },
	entity: { on: startOf },
	entity_change: { on: startOf },
	payroll_run: { on: (row) => row.pay_date },
	// a payslip's is its run's pay date
	payslip: { on: () => undefined },
	roster_entry: { on: (row) => row.work_date },
	leave_catalog_entry: {
		on: firstSlot,
		catalog: 'leave_catalog',
		// a cash-out's days are placeholders
		priced: (row) => (row.encashment === true ? [] : slotDays(row.days))
	},
	claim_catalog_entry: {
		on: (row) => row.incurred_on,
		catalog: 'claim_catalog',
		priced: (row) => [row.incurred_on]
	},
	adhoc_catalog_entry: {
		on: (row) => row.incurred_on,
		catalog: 'adhoc_catalog',
		priced: (row) => [row.incurred_on],
		after_last_day: true,
		gated: true
	},
	loan_catalog_entry: {
		on: (row) => rangeObject(row.repayment_period)?.from,
		catalog: 'loan_catalog',
		gated: true
	},
	workplace_case_catalog_entry: { on: (row) => row.opened_on, catalog: 'workplace_case_catalog' },
	work_event: { on: (row) => row.from, catalog: 'work_event_catalog' }
};

type Rows = readonly JsonObject[];
/** What a read answered: each root's rows. */
type Answer = Record<string, Rows>;
const idsIn = (values: readonly (string | undefined)[]): readonly string[] => [
	...new Set(values.flatMap((value) => (value === undefined ? [] : [value])))
];

/** A stint as read: what says how it stands on a day, and when its person's service and unbroken employment began. */
type Held = { readonly parts: Parts; readonly starts: (contract: JsonObject) => Starts };
const SUBJECT_EMPLOYEE = ['id', 'name', 'email', 'phone', 'user_id'] as const;
/** The stints a read is of, each named by id, person or company. */
type StintKeys = Readonly<Record<'id' | 'employee_id' | 'entity_id', Iterable<string>>>;
/**
 * The five reads that say how the stints these keys name stand: every stint of their people (the starts count them
 * all), the named stints' dated rows, the people, with `people` beside them, and their dependants.
 */
export type RegistrationReader = RuleReader &
	Pick<
		Reader,
		| 'jurisdiction'
		| 'jurisdiction_change'
		| 'entity'
		| 'employment'
		| 'dependant'
		| 'employee_profile'
		| 'pay_group'
		| 'statutory_parameters'
	>;
const stintLayers = (read: RegistrationReader, keys: StintKeys, people: readonly string[] = []) => {
	const named = {
		or: [
			{ id: { in: idsOf('employment', keys.id) } },
			{ employee_id: { in: idsOf('employee_profile', keys.employee_id) } },
			{ entity_id: { in: idsOf('entity', keys.entity_id) } }
		]
	};
	const ofStints = {
		name: 'facts',
		where: { employment_id: { is: named } },
		limit: 10000
	} as const;
	const ofPeople = {
		where: { employee_id: { is: { employment: { some: named } } } },
		omit: ['employee_id.employment'],
		limit: 10000
	} as const;
	return {
		employment: read.employment({ name: 'chain', ...ofPeople }),
		contract_terms: read.contract_terms(ofStints),
		statutory_parameters: read.statutory_parameters(ofStints),
		dependant: read.dependant({ name: 'facts', ...ofPeople }),
		employee_profile: read.employee_profile({
			name: 'facts',
			where: {
				or: [{ id: { in: idsOf('employee_profile', people) } }, { employment: { some: named } }]
			},
			omit: ['employment'],
			limit: 10000
		})
	};
};
/** The stints `stintLayers` found, by id. */
const stintsIn = (found: Answer): ReadonlyMap<string, Held> => {
	const { chain, lineage } = chainOf(found.employment ?? []);
	const stints = chain.map((row): JsonObject => ({
		...row,
		effective_range: rangeObject(row.effective_range) ?? null
	}));
	return new Map(
		partsIn({ ...found, employment: stints }).map((parts) => [
			String(parts.stint.id),
			{ parts, starts: (contract) => startsOf(contract, stints, lineage) }
		])
	);
};
/** A stint on a day as a rule, effect or declared read sees it: the employment in force, with its starts. */
const stintOn = ({ parts, starts }: Held, day: string): JsonObject => {
	const contract = employmentOn(parts, day);
	return { ...contract, ...starts(contract) };
};
/** What a subject reads of its company: its plain fields, its dated changes and its pay groups. */
const companyLayers = (read: RegistrationReader, companies: Iterable<string>) => {
	const ids = { in: idsOf('entity', companies) };
	return {
		entity: read.entity({ name: 'payroll', where: { id: ids }, limit: 50 }),
		entity_change: read.entity_change({ name: 'row', where: { entity_id: ids }, limit: 10000 }),
		pay_group: read.pay_group({ name: 'row', where: { entity_id: ids }, limit: 1000 })
	};
};
/** The company of a subject on its day, from an answer to `companyLayers`. */
const companyIn = (found: Answer, id: string | undefined, day: string): JsonObject => {
	const entity = found.entity?.find((row) => row.id === id);
	if (entity === undefined) return {};
	const own = (rows: Rows = []) => rows.filter((row) => refId(row.entity_id) === id);
	// ponytail: a rule reads one schedule for the employer, its first pay group by name. A company with several groups
	// needs the subject's own group here if a rule ever depends on which.
	const [first] = own(found.pay_group).toSorted((a, b) =>
		String(a.name).localeCompare(String(b.name))
	);
	const schedule = first?.payment_schedule;
	return {
		...employerOn(entity, own(found.entity_change), day),
		...(schedule === undefined ? {} : { payment_schedule: schedule })
	};
};

/** Rows cut to what a declared layer asks for: its `limit`, and its `fields` with what a row is known by. */
const cutTo = (rows: Rows, layer: JsonObject): Rows => {
	const fields = Array.isArray(layer.fields)
		? ['id', 'occurrence_key', ...layer.fields]
		: undefined;
	const held = typeof layer.limit === 'number' ? rows.slice(0, layer.limit) : rows;
	return fields === undefined
		? held
		: held.map((row) =>
				Object.fromEntries(Object.entries(row).filter(([field]) => fields.includes(field)))
			);
};
/** A rule or an effect of a law, and the row of the batch it reads for: its place, its day and its subject. */
interface Reading {
	readonly rule: JsonObject;
	readonly law: Law;
	readonly entry: JsonObject;
	readonly subject: object;
	readonly day: string;
}
/**
 * What each rule or effect of a batch declares it reads, its holes filled for its row, all in one trip. Stored models
 * are one request (`ruleRead`). A read of `employment` never reaches its table alone: all of a batch's are one request
 * for the stints they name, each answered as it stands on its row's own day. A read of a law's family is answered by
 * the law in force.
 */
export const declaredReads = Effect.fnUntraced(function* (
	read: RegistrationReader,
	readings: readonly Reading[]
) {
	const wanted = yield* Effect.forEach(readings, ({ rule, law, entry, subject, day }) =>
		attempted('reads', () =>
			Object.entries(jsonObject(resolveRead(rule.reads ?? {}, { entry, subject }))).flatMap(
				([model, layer]) => {
					if (!isJsonObject(layer)) return [];
					const where = whereOf(layer);
					const problem = unreadable(model, where);
					if (problem !== undefined) throw new Refusal({ message: problem });
					return [{ model, layer, where, law, day }];
				}
			)
		)
	);
	const all = wanted.flat();
	const family = (model: string) => LAW_ROWS.find((name) => name === model);
	const stored = all.filter(({ model }) => model !== 'employment' && family(model) === undefined);
	const named = {
		id: new Set<string>(),
		employee_id: new Set<string>(),
		entity_id: new Set<string>()
	};
	for (const { model, where } of all) {
		if (model !== 'employment') continue;
		const { key, values } = keyOf(model, where);
		if (key === 'id' || key === 'employee_id' || key === 'entity_id')
			for (const value of values) named[key].add(value);
	}
	const [found, stints] = yield* Effect.all(
		[
			ruleRead(read, stored),
			all.some(({ model }) => model === 'employment')
				? queryRows(stintLayers(read, named)).pipe(Effect.map(stintsIn))
				: Effect.succeed(stintsIn({}))
		],
		{ concurrency: 'unbounded' }
	);
	const rows = new Map(stored.map((need, index) => [need, found[index] ?? []]));
	return wanted.map((needs): Answer =>
		Object.fromEntries(
			needs.map((need) => {
				const { model, layer, where, law, day } = need;
				const own = family(model);
				if (own !== undefined)
					return [
						model,
						cutTo(
							law.rows[own].filter((row) => matches(row, where)),
							layer
						)
					];
				return [
					model,
					cutTo(
						model === 'employment'
							? [...stints.values()]
									.filter(({ parts }) => matches(parts.stint, where))
									.map((stint) => stintOn(stint, day))
							: (rows.get(need) ?? []),
						layer
					)
				];
			})
		)
	);
});

/** Where a written row stands in the law: a company and a day. */
type Place = { readonly entity: string; readonly on: string };
/**
 * Where each written row stands, whatever its model. A dated record stands at its company on its own day. A record with
 * no day of its own stands where its stint starts, else where each of its person's stints starts, else where each of
 * its company's changes starts. One read: what the rows do not carry, and the law code of every company it names
 * (`codes`). `whole` are the rows with the company and month they do not hold themselves.
 */
const placesOf = Effect.fnUntraced(function* (
	read: RegistrationReader,
	collection: string,
	operation: Operation,
	rows: Rows
) {
	const dated = DATED[collection];
	const entityOf = (row: JsonObject) => refId(collection === 'entity' ? row.id : row.entity_id);
	const personOf = (row: JsonObject) =>
		refId(collection === 'employee_profile' ? row.id : row.employee_id);
	const stintOf = (row: JsonObject) => refId(row.employment_id);
	// an employment answers to the law of its segment's first day; its exit, to the law of its last day
	const ownDay = (row: JsonObject) =>
		(operation === 'exit' ? rangeObject(row.effective_range)?.to : undefined) ?? dated?.on(row);
	/** The ids these rows name, of those that need them. */
	const ids = (
		of: (row: JsonObject) => string | undefined,
		needs: (row: JsonObject) => boolean = () => true
	) => idsIn(rows.filter(needs).map(of));
	const loose = (row: JsonObject) => dated === undefined && stintOf(row) === undefined;
	const found = yield* queryRows({
		entity: read.entity({
			name: 'self_service',
			where: { id: { in: idsOf('entity', ids(entityOf)) } },
			limit: 50
		}),
		employment: read.employment({
			name: 'chain',
			where: {
				or: [
					{ id: { in: idsOf('employment', ids(stintOf)) } },
					{ employee_id: { in: idsOf('employee_profile', ids(personOf, loose)) } }
				]
			},
			omit: ['employee_id.employment'],
			limit: 10000
		}),
		entity_change: read.entity_change({
			name: 'row',
			where: {
				entity_id: {
					in: idsOf(
						'entity',
						ids(entityOf, (row) => loose(row) && personOf(row) === undefined)
					)
				}
			},
			limit: 10000
		}),
		leave_catalog_entry_day: read.leave_catalog_entry_day({
			name: 'row',
			where: {
				leave_entry_id: {
					in: idsOf(
						'leave_catalog_entry',
						ids(
							(row) => refId(row.id),
							(row) => collection === 'leave_catalog_entry' && ownDay(row) === undefined
						)
					)
				}
			},
			limit: 10000
		}),
		payroll_run: read.payroll_run({
			name: 'payroll',
			where: {
				id: {
					in: idsOf(
						'payroll_run',
						ids(
							(row) => refId(row.payroll_run_id),
							() => collection === 'payslip'
						)
					)
				}
			},
			limit: 10000
		})
	});
	// the law code of each company: the rows' own, and those of the stints and runs they reach
	const codes = new Map<string, Json>([
		...found.entity.map((row) => [row.id, row.settings_code ?? null] as const),
		...[...found.employment, ...found.payroll_run].flatMap((row) =>
			isJsonObject(row.entity_id)
				? [[row.entity_id.id, row.entity_id.settings_code ?? null] as const]
				: []
		)
	]);
	const stint = new Map(found.employment.map((row) => [String(row.id), row]));
	const stints = Map.groupBy(found.employment, (row) => refId(row.employee_id));
	const changes = Map.groupBy(found.entity_change, (row) => refId(row.entity_id));
	const slots = Map.groupBy(found.leave_catalog_entry_day, (row) => refId(row.leave_entry_id));
	const run = new Map(found.payroll_run.map((row) => [String(row.id), row]));
	const at = (entity: unknown, on: unknown): readonly Place[] => {
		const company = refId(entity);
		return company !== undefined && typeof on === 'string' ? [{ entity: company, on }] : [];
	};
	const paidIn = (row: JsonObject) =>
		collection === 'payslip' ? run.get(String(refId(row.payroll_run_id))) : undefined;
	/** A row with what its run or its stint holds for it: its company, and a payslip's month. */
	const whole = rows.map((row): JsonObject => {
		const paid = paidIn(row);
		const company = refId((paid ?? stint.get(String(stintOf(row))))?.entity_id);
		return {
			...(company === undefined ? {} : { entity_id: company }),
			...(paid === undefined ? {} : { period: paid.period ?? null }),
			...row
		};
	});
	const places = whole.map((row): readonly Place[] => {
		if (dated !== undefined)
			return at(
				entityOf(row),
				ownDay(row) ?? paidIn(row)?.pay_date ?? firstSlot({ days: slots.get(refId(row.id)) ?? [] })
			);
		const held = stint.get(String(stintOf(row)));
		if (stintOf(row) !== undefined)
			return held === undefined ? [] : at(held.entity_id, startOf(held));
		const person = personOf(row);
		return person !== undefined
			? (stints.get(person) ?? []).flatMap((own) => at(own.entity_id, startOf(own)))
			: (changes.get(entityOf(row)) ?? []).flatMap((change) =>
					at(change.entity_id, change.effective_from)
				);
	});
	return { places, codes, whole };
});

/** A day after every change: a row with no day of its own reads its company and its employment as they last stand. */
const LATEST = '9999-12-31';
/** A law and the rows of a batch that stand under it, by their place in the batch. */
export type UnderLaw = { readonly law: Law; readonly at: number[] };
/**
 * The laws a batch of written rows answers to, each with the rows under it, and of each row the day it is its own (`on`; a
 * row with none reads what last stands), its stint and its subject: its stint, its company and its person as they stand
 * that day. `rows` are the batch as the law reads it: an entry with its stint's company, a payslip with its run's
 * company and month. Two reads: where the rows stand with their companies' law codes, then those laws (unless the invocation has
 * read them) with all the subjects are made of. A law is its company's jurisdiction as it stands on the row's day; rows
 * on either side of a change in the law stand under different laws.
 */
export const lawsFor = Effect.fnUntraced(function* (
	read: RegistrationReader,
	collection: string,
	operation: Operation,
	rows: Rows
) {
	const { places, codes, whole } = yield* placesOf(read, collection, operation, rows);
	const id = idsIn(rows.map((row) => refId(row.employment_id)));
	const { got, laws } = yield* lawsWith(
		read,
		places.flatMap((own) =>
			own.flatMap(({ entity }) => {
				const code = codes.get(entity);
				return typeof code === 'string' ? [code] : [];
			})
		),
		(law) =>
			// a batch that stands nowhere answers to no law
			places.flat().length === 0
				? Effect.succeed<Answer & Record<'jurisdiction' | 'jurisdiction_change', Rows>>({
						jurisdiction: [],
						jurisdiction_change: []
					})
				: queryRows({
						...law,
						// an employment row is its own stint: its person is the row's
						...stintLayers(
							read,
							{ id, employee_id: [], entity_id: [] },
							idsIn(rows.map((row) => refId(row.employee_id)))
						),
						...companyLayers(read, codes.keys())
					})
	);
	// a law's rows are one object for every day between two changes
	const groups = new Map<Law['rows'], UnderLaw>();
	for (const [index, own] of places.entries())
		for (const { entity, on } of own) {
			const law = laws(codes.get(entity), on);
			if (law === undefined) continue;
			const group: UnderLaw = groups.get(law.rows) ?? { law, at: [] };
			if (!group.at.includes(index)) group.at.push(index);
			groups.set(law.rows, group);
		}
	const stints = stintsIn(got);
	const people = new Map((got.employee_profile ?? []).map((row) => [String(row.id), row]));
	const on = (index: number) =>
		(DATED[collection] === undefined ? undefined : places[index]?.[0]?.on) ?? LATEST;
	const stintOf = (row: JsonObject) => stints.get(String(refId(row.employment_id)));
	const subjectOf = (row: JsonObject, day: string) => {
		const held = stintOf(row);
		// an employment is its own subject; another row's is the stint it names, as it stands on the row's own day
		const employment: JsonObject =
			collection === 'employment' ? row : held === undefined ? {} : stintOn(held, day);
		const person = people.get(String(refId(employment.employee_id)));
		return {
			employment,
			employer: companyIn(got, refId(employment.entity_id) ?? refId(row.entity_id), day),
			employee:
				person === undefined
					? {}
					: Object.fromEntries(SUBJECT_EMPLOYEE.map((field) => [field, person[field] ?? null]))
		};
	};
	return { rows: whole, laws: [...groups.values()], on, stintOf, subjectOf };
});
