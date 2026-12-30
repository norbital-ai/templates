import { model, PlainDate, type EffectCtx, type Id, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { refusing } from '../../payroll_run/service/refusals.js';
import { plannedShiftMinutes } from '../../roster_entry/service/time_evidence.js';
import { reconcile } from '../service/dependants.js';
import { loansOnLastDay } from '../../entry/loan_catalog_entry/service/loan_settlement.js';
import { lawsOf, lawsWith, type Law } from '../../jurisdiction/service/law.js';
import { assertFactsHold } from '../employee_balance/service/guards.js';
import { syncSoon } from '../employee_balance/service/ledger_store.js';
import {
	EXIT_GROUNDS,
	PARAMETER_FIELDS,
	STINT_FIELDS,
	TERM_FIELDS,
	employmentOn,
	isExit,
	memberFrom,
	parametersChange,
	partsIn,
	segmentsOf,
	termsChange,
	type Parts
} from '../service/person.js';
import { firstTouched } from '../../../../service/dated/+service.js';
import {
	isJsonObject,
	jsonObject,
	objectsOf,
	type JsonObject
} from '../../../../service/foundation/+service.js';
import {
	rangeObject,
	applyRegisteredEffects,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';
import { type Reader, idOf, idsOf, queryRows } from '../../../../service/reads/io.js';
import { objectValue } from '../../../../service/foundation/+service.js';

type Verb = 'create' | 'update' | 'delete';
type Family = 'contract_terms' | 'statutory_parameters';
/** A callback's change: a create has no row before it, a delete none after. */
type Change = { readonly before: object | null; readonly after: object | null };
/** A stint with its range as `{ from, to }`: an effect's row holds it as stored, half-open. */
const ranged = (row: JsonObject): JsonObject => {
	const range = rangeObject(row.effective_range);
	return range === undefined ? row : { ...row, effective_range: range };
};
const writtenOf = (changes: readonly Change[]) => {
	const row = (value: object | null) => (value === null ? undefined : ranged(jsonObject(value)));
	return changes.map(({ before, after }) => ({ before: row(before), after: row(after) }));
};

/** The stint's fields a writer sets; its number is filled in. */
const columns = [
	'employee_id',
	'entity_id',
	'employee_number',
	'effective_range',
	'service_started_on',
	'events',
	'ending'
] as const;
const daysOf = (stint: JsonObject) => {
	const range = rangeObject(stint.effective_range);
	return {
		from: typeof range?.from === 'string' ? range.from : '',
		to: typeof range?.to === 'string' ? range.to : null
	};
};
/** The two dates answer different questions, but service cannot begin after the stint that records it. */
const startsAfterService = (
	changes: readonly {
		readonly after: {
			readonly service_started_on?: string | null;
			readonly effective_range: { readonly from: string };
		};
	}[]
) =>
	changes.some(
		({ after: { service_started_on: began, effective_range } }) =>
			began != null && began > effective_range.from
	);
const shiftIdsOf = (pattern: unknown): readonly string[] => {
	const { days, cycle } = objectValue(pattern ?? {});
	return [
		...Object.values(isJsonObject(days) ? days : {}),
		...objectsOf(cycle).map((slot) => slot.shift_definition_id)
	].flatMap((id) => (typeof id === 'string' && id !== '' ? [id] : []));
};
const HOURS = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
/** A shift code the terms schedule that runs longer than their normal day. */
const overlongShift = (
	terms: JsonObject,
	patterns: readonly JsonObject[],
	shifts: readonly JsonObject[]
) => {
	const hours = Number(terms.normal_hours_per_day);
	const { pattern } = patterns.find((row) => row.id === terms.shift_pattern_id) ?? {};
	for (const id of shiftIdsOf(pattern)) {
		const shift = shifts.find((row) => row.id === id);
		const minutes = plannedShiftMinutes(shift?.variant);
		if (shift !== undefined && minutes !== null && minutes > hours * 60)
			return { code: String(shift.code), lasts: HOURS.format(minutes / 60), hours };
	}
	return undefined;
};
/** Why terms do not hold: the agreed rate on any day, the normal working time and the work region under the day's law. */
const termsProblem = (terms: JsonObject, law: Law | undefined) => {
	if (!(Number(objectValue(terms.rate ?? {}).amount) > 0))
		return 'errors.contract_terms_rate_positive';
	if (law === undefined) return undefined;
	if (!(Number(terms.normal_hours_per_day) > 0)) return 'errors.contract_terms_hours_per_day';
	if (!(Number(terms.normal_hours_per_week) > 0)) return 'errors.contract_terms_hours_per_week';
	if (!Number.isInteger(Number(terms.normal_days_per_week)))
		return 'errors.contract_terms_days_per_week';
	const regions = Object.keys(objectValue(law.settings.work_regions ?? {}));
	const region = terms.work_region ?? '';
	return region !== '' && regions.length > 0 && !regions.includes(String(region))
		? 'errors.contract_terms_work_region'
		: undefined;
};

/**
 * These stints, each with its dated rows, its person and their dependants, and what the checks read of the companies. A
 * write (`as_of: 'write'`) reads its stints and their dated rows as its act leaves them: a hire arrives with its first rows,
 * and a first day moves with the rows dated on it.
 */
const standing = Effect.fnUntraced(function* (
	read: Pick<
		Reader,
		| 'employment'
		| 'contract_terms'
		| 'statutory_parameters'
		| 'employee_profile'
		| 'dependant'
		| 'entity'
		| 'pay_group'
		| 'shift_pattern'
	>,
	stints: readonly unknown[],
	act: { readonly as_of?: 'write' } = {}
) {
	const ids = idsOf('employment', stints);
	const own = yield* queryRows({
		employment: read.employment({
			name: 'payroll',
			where: { id: { in: ids } },
			limit: 10000,
			...act
		}),
		contract_terms: read.contract_terms({
			name: 'row',
			where: { employment_id: { in: ids } },
			limit: 10000,
			...act
		}),
		statutory_parameters: read.statutory_parameters({
			name: 'row',
			where: { employment_id: { in: ids } },
			limit: 10000,
			...act
		})
	});
	const employment = own.employment.map(ranged);
	const people = idsOf(
		'employee_profile',
		employment.map((row) => row.employee_id)
	);
	// the companies of these stints: their law, and the pay groups their terms may name
	const companies = idsOf(
		'entity',
		employment.map((row) => row.entity_id)
	);
	const patterns = idsOf(
		'shift_pattern',
		own.contract_terms.flatMap((row) => row.shift_pattern_id ?? [])
	);
	const around = yield* queryRows({
		employee_profile: read.employee_profile({
			name: 'payroll',
			where: { id: { in: people } },
			omit: ['employment'],
			limit: 10000
		}),
		dependant: read.dependant({
			name: 'payroll',
			where: { employee_id: { in: people } },
			limit: 10000
		}),
		entity: read.entity({
			name: 'self_service',
			where: { id: { in: companies } },
			limit: 10000
		}),
		pay_group: read.pay_group({
			name: 'row',
			where: { entity_id: { in: companies } },
			omit: ['payment_schedule'],
			limit: 10000
		}),
		shift_pattern: read.shift_pattern({
			name: 'kiosk',
			where: { id: { in: patterns } },
			limit: 10000
		})
	});
	return {
		parts: partsIn({ ...own, ...around, employment }),
		lawCodeOf: new Map(around.entity.map((row) => [String(row.id), row.settings_code])),
		groups: around.pay_group,
		patterns: around.shift_pattern
	};
});

/**
 * A stint on a day as a registered rule or effect reads it: on the terms and parameters in force that day, from the
 * first day they stood so to the stint's last day. `effective_range.to` is when the employment ends, never when its
 * terms next change.
 */
const entryOn = (parts: Parts, day: string): JsonObject => {
	const segment = segmentsOf(parts).findLast((held) => held.from <= day);
	return {
		...employmentOn(parts, day),
		effective_range: { from: segment?.from ?? day, to: daysOf(parts.stint).to }
	};
};

/** Nothing is agreed on a day no terms row has reached: such a day is checked by the write that gives it terms. */
const agreedOn = (parts: Parts, day: string) =>
	parts.terms.some((row) => String(row.effective_from) <= day);

/**
 * The stint as it stood on a day without the write, for a rule or effect to read as `before`. Nothing stood where
 * nothing was agreed yet, and a row created on the stint's first day as the first of its family is part of the hire.
 */
const stoodOn = (
	was: Parts,
	key: 'terms' | 'parameters',
	verb: Verb,
	day: string
): JsonObject | undefined =>
	!agreedOn(was, day) ||
	(verb === 'create' &&
		day === daysOf(was.stint).from &&
		!was[key].some((row) => String(row.effective_from) <= day))
		? undefined
		: entryOn(was, day);

/** No row is dated before the stint's first day, and its first terms start on that day. */
const rooted = (parts: Parts): boolean => {
	const { from } = daysOf(parts.stint);
	const first = parts.terms.map((row) => String(row.effective_from)).toSorted()[0];
	return (
		[...parts.terms, ...parts.parameters].every((row) => String(row.effective_from) >= from) &&
		(first === undefined || first === from)
	);
};

/** Those of these written rows that are a stint's. */
const rowsOf = ({ stint }: Parts, rows: readonly (JsonObject | undefined)[]) =>
	rows.flatMap((row) => (row !== undefined && row.employment_id === stint.id ? [row] : []));
/** A stint with these rows of a family in place of the ones a write touches (`own`). */
const having = (
	held: Parts,
	key: 'terms' | 'parameters',
	own: ReadonlySet<string>,
	rows: readonly JsonObject[]
): Parts => ({
	...held,
	[key]: [...held[key].filter((row) => !own.has(String(row.id))), ...rows]
});

/**
 * A write to the dated rows of one family, checked. Each stint is folded as the act leaves it, on
 * the earliest day the write touches and at every later change of the stint, and on each: the terms hold what an
 * employment needs, its pay group is its company's, no scheduled shift outlasts the normal day, the law's limits and
 * registered rules hold, and no fact days were taken under is gone. Answers the pay group of a first terms row that
 * named none where its company has one, by row id.
 */
export const datedWrite = Effect.fnUntraced(function* <M extends Family>(
	ctx: WriteCtx<M>,
	verb: Verb,
	family: M,
	written: readonly Change[]
) {
	const read = ctx.query;
	const changes = writtenOf(written);
	const terms = family === 'contract_terms';
	const key = terms ? 'terms' : 'parameters';
	const own = new Set(changes.map(({ before, after }) => String((after ?? before)?.id)));
	const got = yield* standing(
		read,
		changes.map(({ before, after }) => (after ?? before)?.employment_id),
		{ as_of: 'write' }
	).pipe(refusing(ctx));
	// a row signed on another day is another change
	const change = (row: JsonObject) => ({
		...(terms ? termsChange : parametersChange)(row),
		signed_on: row.signed_on ?? null
	});
	const filled = new Map<string, string>();
	const entries: JsonObject[] = [];
	const stood: (JsonObject | undefined)[] = [];
	const checked: { readonly employment: JsonObject; readonly on: string }[] = [];
	for (const held of got.parts) {
		const { from: first, to: last } = daysOf(held.stint);
		const [only, ...others] = got.groups.filter((row) => row.entity_id === held.stint.entity_id);
		const before = rowsOf(
			held,
			changes.map((row) => row.before)
		);
		const after = rowsOf(
			held,
			changes.map((row) => row.after)
		).map((row) => {
			if (!terms || verb !== 'create' || row.pay_group_id != null) return row;
			if (only === undefined || others.length > 0 || row.effective_from !== first) return row;
			filled.set(String(row.id), only.id);
			return { ...row, pay_group_id: only.id };
		});
		const was = having(held, key, own, before);
		const now = having(held, key, own, after);
		if (
			!rooted(now) ||
			after
				.map((row) => String(row.effective_from))
				.some((day) => (last !== null && day > last) || !(day === first || day.endsWith('-01')))
		)
			return yield* ctx.refuse('errors.employment_change_date');
		const from = firstTouched(before.map(change), after.map(change));
		if (from === undefined) continue;
		const later = segmentsOf(now).flatMap((segment) => (segment.from > from ? [segment.from] : []));
		for (const on of [from, ...later].filter((day) => agreedOn(now, day))) {
			const employment = employmentOn(now, on);
			const { entity_id, engagement, pay_group_id } = employment;
			const agreed = objectValue(employment.terms);
			if (
				engagement == null ||
				agreed.normal_hours_per_day == null ||
				agreed.normal_hours_per_week == null ||
				agreed.normal_days_per_week == null
			)
				return yield* ctx.refuse('errors.contract_terms_required');
			if (pay_group_id == null) return yield* ctx.refuse('errors.contract_terms_choose_pay_group');
			if (!got.groups.some((row) => row.id === pay_group_id && row.entity_id === entity_id))
				return yield* ctx.refuse('errors.contract_terms_pay_group_other_company');
			if (
				got.patterns.some(
					(row) => row.id === agreed.shift_pattern_id && row.entity_id !== entity_id
				)
			)
				return yield* ctx.refuse('errors.contract_terms_shift_pattern_other_company');
			checked.push({ employment, on });
			entries.push(entryOn(now, on));
			stood.push(stoodOn(was, key, verb, on));
		}
	}
	// the companies' law, read once for the invocation, and the shifts their patterns schedule: terms only
	const limits = lawsWith(read, got.lawCodeOf.values(), (law) =>
		queryRows({
			...law,
			shift_definition: read.shift_definition({
				name: 'kiosk',
				where: {
					id: {
						in: idsOf(
							'shift_definition',
							got.patterns.flatMap((row) => shiftIdsOf(row.pattern))
						)
					}
				},
				limit: 10000
			})
		})
	);
	// every check reads beside the others; a registered rule refuses first, then the law's limits, then the facts
	const [, limited, facts] = yield* Effect.all(
		[
			validateRegistered(read, 'employment', verb, entries, stood),
			Effect.exit(terms ? limits : Effect.succeed(undefined)),
			Effect.exit(assertFactsHold(read, checked))
		],
		{ concurrency: 'unbounded' }
	).pipe(refusing(ctx));
	const law = yield* limited.pipe(refusing(ctx));
	if (law !== undefined) {
		for (const { employment } of checked) {
			const shifts = law.got.shift_definition;
			const values = overlongShift(objectValue(employment.terms), got.patterns, shifts);
			if (values !== undefined)
				return yield* ctx.refuse('errors.contract_terms_shift_overlong', { values });
		}
		for (const { employment, on } of checked) {
			const code = got.lawCodeOf.get(String(employment.entity_id));
			const problem = termsProblem(objectValue(employment.terms), law.laws(code, on));
			if (problem !== undefined) return yield* ctx.refuse(problem);
		}
	}
	yield* facts.pipe(refusing(ctx));
	return filled;
});

/** A stint as a registered effect reads it, before a write and after it; nothing where nothing was agreed on either. */
const pair = (before: JsonObject | undefined, after: JsonObject | undefined) =>
	before === undefined && after === undefined ? [] : [{ before, after }];

/**
 * After a write to dated rows: the law's registered effects read the stint on each written row's day (a deleted row's
 * own day), as it stood without the write and as it stands with it, and the ledger syncs now for a row in force today,
 * else on the row's day.
 */
export const afterDated = Effect.fnUntraced(function* (
	ctx: EffectCtx<'employment', 'create' | 'update' | 'delete'>,
	verb: Verb,
	family: Family,
	written: readonly Change[],
	/** The stints these rows belong to, when the caller has read them as they stand. */
	known?: Effect.Success<ReturnType<typeof standing>>
) {
	const changes = writtenOf(written);
	const key = family === 'contract_terms' ? 'terms' : 'parameters';
	const rows = changes.flatMap(({ before, after }) => [before ?? [], after ?? []].flat());
	const got =
		known ??
		(yield* standing(
			ctx.query,
			rows.map((row) => row.employment_id)
		));
	const own = new Set(rows.map((row) => String(row.id)));
	// the ledger first: a registered effect that fails must not leave it unsynced
	const due = rows.filter((row) => String(row.effective_from) <= ctx.today);
	yield* syncSoon(
		ctx,
		got.parts.flatMap(({ stint }) =>
			due.some((row) => row.employment_id === stint.id) ? [stint.employee_id] : []
		)
	);
	yield* applyRegisteredEffects(
		ctx,
		verb,
		'employment',
		changes.flatMap(({ before, after }) => {
			const row = after ?? before;
			const held = got.parts.find((parts) => parts.stint.id === row?.employment_id);
			if (row === undefined || held === undefined) return [];
			const gone = rowsOf(
				held,
				changes.map((change) => change.before)
			);
			const day = String(row.effective_from);
			return pair(
				stoodOn(having(held, key, own, gone), key, verb, day),
				agreedOn(held, day) ? entryOn(held, day) : undefined
			);
		})
	);
	// A renewal or conversion to permanent settles any open CONTRACT_RENEWAL obligation for that stint.
	if (family === 'contract_terms')
		yield* reconcile(
			ctx,
			got.parts.map(({ stint }) => String(stint.employee_id))
		);
});

/**
 * An update to stints, checked on each as the write leaves it. A first day that moves takes the rows dated on it along
 * (the answer, for the write to carry in its own commit), so the stint is checked with them on its new first day: its rows
 * stay rooted in it, the law's registered rules hold on its first day, and no fact days were taken under is gone.
 */
const stintWrite = Effect.fnUntraced(function* (
	ctx: WriteCtx<'employment'>,
	written: readonly Change[]
) {
	const changes = writtenOf(written);
	const got = yield* standing(
		ctx.query,
		changes.map(({ after }) => after?.id),
		{ as_of: 'write' }
	).pipe(refusing(ctx));
	const entries: JsonObject[] = [];
	const checked: { readonly employment: JsonObject; readonly on: string }[] = [];
	const moves = changes.flatMap(({ before, after: stint }) => {
		const held = got.parts.find((parts) => parts.stint.id === stint?.id);
		if (before === undefined || stint === undefined || held === undefined) return [];
		const [was, from] = [daysOf(before).from, daysOf(stint).from];
		const follows = (row: JsonObject) => was !== from && row.effective_from === was;
		const moved = (rows: readonly JsonObject[]) =>
			rows.map((row) => (follows(row) ? { ...row, effective_from: from } : row));
		const parts = {
			...held,
			stint,
			terms: moved(held.terms),
			parameters: moved(held.parameters)
		};
		const takes = <M extends Family>(model: M, rows: readonly JsonObject[]) =>
			rows.filter(follows).map((row) => ({
				target: { id: idOf(model, row.id), revision: Number(row.revision) },
				set: { effective_from: PlainDate.unsafe(from) }
			}));
		return [
			{
				parts,
				terms: takes('contract_terms', held.terms),
				parameters: takes('statutory_parameters', held.parameters)
			}
		];
	});
	for (const { parts } of moves) {
		// a row the first day moves onto or past would share its day with the stint's first rows, or lie before them
		if (
			!rooted(parts) ||
			[parts.terms, parts.parameters].some(
				(rows) => new Set(rows.map((row) => row.effective_from)).size < rows.length
			)
		)
			return yield* ctx.refuse('errors.employment_change_date', { field: 'effective_range' });
		const { from } = daysOf(parts.stint);
		if (agreedOn(parts, from)) entries.push(entryOn(parts, from));
		for (const { from: on } of segmentsOf(parts))
			if (agreedOn(parts, on)) checked.push({ employment: employmentOn(parts, on), on });
	}
	// every check reads beside the others; a registered rule refuses first, then the facts
	const [, facts] = yield* Effect.all(
		[
			validateRegistered(ctx.query, 'employment', 'update', entries),
			Effect.exit(assertFactsHold(ctx.query, checked))
		],
		{ concurrency: 'unbounded' }
	).pipe(refusing(ctx));
	yield* facts.pipe(refusing(ctx));
	return {
		contract_terms: { update: moves.flatMap(({ terms }) => terms) },
		statutory_parameters: { update: moves.flatMap(({ parameters }) => parameters) }
	};
});

/**
 * A stint's last day and how it ended are one act: neither is written without the other. A stint that ends in another
 * names it: a transfer the person's later stint under the same law that continues it, an exit the later stint its loans
 * are opened again on. Read as the act leaves the people's stints, so the two stints a transfer writes are checked
 * together, and a stint another ends in is neither moved before that one's last day nor deleted from under it.
 * `cleared` are the stints whose `ending` this write takes away with their last day.
 */
const assertEndings = function* (
	ctx: WriteCtx<'employment'>,
	written: readonly {
		readonly id: Id<'employment'>;
		readonly employee_id: Id<'employee_profile'>;
	}[],
	cleared: ReadonlySet<string> = new Set()
) {
	const { employment, entity } = yield* Effect.all(
		{
			employment: ctx.query.employment({
				name: 'payroll',
				where: { employee_id: { in: [...new Set(written.map((row) => row.employee_id))] } },
				as_of: 'write',
				limit: 10000
			}),
			entity: ctx.query.entity({ name: 'self_service', limit: 10000 })
		},
		{ concurrency: 'unbounded' }
	);
	const lawOf = new Map(entity.rows.map((row) => [row.id, row.settings_code]));
	for (const stint of employment.rows) {
		const ending = cleared.has(stint.id) ? null : stint.ending;
		const last = stint.effective_range.to;
		const row = written.findIndex((one) => one.id === stint.id);
		if (row >= 0 && ending == null && last != null)
			return yield* ctx.refuse('errors.employment_last_day_needs_ending', { row, field: 'ending' });
		if (row >= 0 && ending != null && last == null)
			return yield* ctx.refuse('errors.employment_ending_needs_last_day', {
				row,
				field: 'effective_range'
			});
		const named = ending == null ? null : ending.kind === 'transfer' ? ending.to : ending.loans_to;
		if (ending == null || last == null || named == null) continue;
		const next = employment.rows.find((other) => other.id === named);
		if (
			next === undefined ||
			next.employee_id !== stint.employee_id ||
			next.effective_range.from <= last ||
			(ending.kind === 'transfer' && lawOf.get(next.entity_id) !== lawOf.get(stint.entity_id))
		)
			return yield* ctx.refuse('errors.employment_ending_names_next', {
				...(row >= 0 ? { row } : {}),
				field: 'ending'
			});
	}
};

/**
 * Raise `exit` for the exits a write made, moved or cancelled, and settle in the same effect what the people's exits
 * leave besides pay: stale tasks and a cancelled exit's loan (`reconcile`). An exit is the stint's own `ending`, so only
 * a write to the stint makes, moves or cancels it; an unmoved exit raises nothing. The leave is the last payslip's,
 * from the exit's `encash_leave`.
 */
const raiseExits = Effect.fnUntraced(function* (
	ctx: EffectCtx<'employment', 'create' | 'update' | 'delete'>,
	written: readonly Change[]
) {
	if (written.length === 0) return;
	const changes = writtenOf(written);
	const lastDay = (row: JsonObject | undefined) =>
		row !== undefined && isExit(row) ? daysOf(row).to : undefined;
	const moved = changes.filter(({ before, after }) => lastDay(before) !== lastDay(after));
	if (moved.length > 0) {
		const got = yield* standing(
			ctx.query,
			moved.map(({ before, after }) => (after ?? before)?.id)
		);
		// the exit as the law's effects read it: the stint on its last day
		const entry = (stint: JsonObject | undefined) => {
			const held = got.parts.find((parts) => parts.stint.id === stint?.id);
			const to = lastDay(stint);
			return stint === undefined || held === undefined || to == null
				? undefined
				: entryOn({ ...held, stint }, to);
		};
		yield* applyRegisteredEffects(
			ctx,
			'exit',
			'employment',
			moved.flatMap(({ before, after }) => pair(entry(before), entry(after)))
		);
		yield* syncSoon(
			ctx,
			moved.map(({ before, after }) => (after ?? before)?.employee_id)
		);
	}
	// every write to a person's stints settles their exit tasks and loans as the stints now stand: a write that lost a
	// race to the next one finds nothing left when it retries
	yield* reconcile(
		ctx,
		changes.map(({ before, after }) => String((after ?? before)?.employee_id))
	);
});

/**
 * A person's facts are true as of the first day of their first employment (`employee_profile.true_as_of`): a stint that
 * starts before that day takes it back with it in its own write, and the family's rows dated on it.
 */
const trueAsOf = Effect.fnUntraced(function* (
	ctx: WriteCtx<'employment'>,
	stints: readonly {
		readonly employee_id: Id<'employee_profile'>;
		readonly effective_range: { readonly from: PlainDate };
	}[]
) {
	if (stints.length === 0) return {};
	const employee_profile = yield* ctx.query.employee_profile({
		name: 'household',
		where: { id: { in: [...new Set(stints.map((stint) => stint.employee_id))] } },
		limit: 10000
	});
	const moved = employee_profile.rows.flatMap((profile) => {
		const [first] = stints
			.flatMap((stint) => (stint.employee_id === profile.id ? [stint.effective_range.from] : []))
			.toSorted();
		return first === undefined || (profile.true_as_of != null && profile.true_as_of <= first)
			? []
			: [{ profile, first }];
	});
	const dependants = moved.flatMap(({ profile, first }) =>
		profile.dependants.flatMap(({ id, revision, effective_range, ...member }) =>
			effective_range.from === profile.true_as_of
				? [
						{
							target: { id, revision },
							set: {
								effective_range: {
									...effective_range,
									from: PlainDate.unsafe(memberFrom(member, first, effective_range.from))
								}
							}
						}
					]
				: []
		)
	);
	return {
		employee_profile: {
			update: moved.map(({ profile: { id, revision }, first }) => ({
				target: { id, revision },
				set: { true_as_of: first }
			}))
		},
		dependant: { update: dependants }
	};
});

export default model('employment', {
	description: 'models.employment.description',
	// a reference to a stint reads only its own fields: the person's name shows where the profile is read beside it
	record_label:
		"(has(record.employee_id.name) ? record.employee_id.name + ' · ' : '') + record.employee_number + ' · ' + string(record.effective_range.from)",
	fields: {
		employee_id: { kind: 'ref', to: 'employee_profile', inverse: 'employment' },
		entity_id: { kind: 'ref', to: 'entity', inverse: 'employment' },
		employee_number: { kind: 'text' },
		/** Its first day and its last day; open while employed. */
		effective_range: { kind: 'period', of: 'date' },
		service_started_on: { kind: 'date', optional: true },
		events: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				kind: { kind: 'text' },
				on: { kind: 'date' },
				opened_on: { kind: 'date', optional: true },
				ended_on: { kind: 'date', optional: true },
				allocated_days: { kind: 'int', optional: true }
			}
		},
		/**
		 * How the stint ended, as HR recorded it with its last day; none while it is open. `exit`: HR terminated it, on
		 * these answers, and a move to a company under another law is one: `loans_to` is then the stint there its loans
		 * are opened again on, where HR chose that over final pay. An exit recorded now names its `ground`; one from before
		 * the ground was asked may hold none. `transfer`: the stint `to` continues it under the same law from the day after,
		 * service unbroken. Nothing reads dates or other stints to decide either.
		 */
		ending: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'union',
				by: 'kind',
				arms: {
					exit: {
						ground: { kind: 'enum', values: EXIT_GROUNDS, optional: true },
						encash_leave: { kind: 'bool', default: true },
						final_pay_due_on: { kind: 'date', optional: true },
						reason: { kind: 'text', optional: true },
						loans_to: { kind: 'ref', to: 'employment', optional: true }
					},
					transfer: { to: { kind: 'ref', to: 'employment' } }
				}
			}
		}
	},
	constraints: { stints: { no_overlap: 'effective_range', per: ['employee_id'] } },
	// found by its number, or by the person's own search text
	indexes: { search: { text: ['employee_number', 'employee_id'] } },
	queries: {
		default: {
			fields: 'all',
			employee_id: {
				fields: 'all',
				employment: { fields: 'all', entity_id: { fields: 'all' } },
				dependants: { fields: 'all' }
			},
			entity_id: { fields: 'all' },
			terms: { fields: 'all' },
			parameters: { fields: 'all' },
			leave_catalog_entry: { fields: 'all' }
		},
		row: { fields: 'all' },
		kiosk: { fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'] },
		// team-leader & supervisor scheduling board: stint + employee display name + shift pattern only (zero PII, zero salary)
		schedule: {
			fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
			employee_id: { fields: ['name'] },
			terms: { fields: ['effective_from', 'shift_pattern_id', 'clears'] },
			roster_entry: { fields: ['work_date'] }
		},
		payroll: { fields: STINT_FIELDS },
		// a person's stints one after another, each with its company's law (`chainOf`), found by any stint of theirs
		chain: {
			fields: STINT_FIELDS,
			entity_id: { fields: ['settings_code'] },
			employee_id: { fields: ['id'], employment: { fields: ['employee_id', 'entity_id'] } }
		},
		// whose sign-in works at which company
		member: {
			fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
			employee_id: { fields: ['user_id'] },
			entity_id: { fields: ['confidential', 'time_zone'] }
		},
		// who works in which pay group
		groups: {
			fields: ['employee_id', 'entity_id', 'effective_range'],
			terms: { fields: ['pay_group_id'] }
		},
		// people by name, to pick from: a company's, or a pay group's
		names: {
			fields: ['entity_id', 'employee_number'],
			employee_id: { fields: ['name'] },
			terms: { fields: ['pay_group_id'] }
		},
		// the month board and a day of it, for HR and for a team leader alike
		board: {
			fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
			employee_id: { fields: ['name'] },
			terms: { fields: ['effective_from', 'shift_pattern_id', 'clears'] }
		},
		// whose signed contract ends
		renewal: {
			fields: ['employee_number', 'effective_range'],
			employee_id: { fields: ['name'] },
			entity_id: { fields: ['confidential'] },
			terms: { fields: ['effective_from', 'engagement', 'signed_contract_period', 'clears'] }
		},
		// what says whether a person works on a day
		punch: {
			fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
			terms: {
				fields: [
					'effective_from',
					'clears',
					'shift_pattern_id',
					'pay_group_id',
					'normal_days_per_week'
				]
			}
		},
		// a stint with its dated rows, as the person's page shows it
		person: { fields: STINT_FIELDS, terms: { fields: 'all' }, parameters: { fields: 'all' } }
	},
	create: {
		// a hire arrives whole: the stint with its first terms and statutory parameters, each checked by its own model
		fields: columns,
		terms: { fields: ['effective_from', 'signed_on', ...TERM_FIELDS, 'clears'] },
		parameters: { fields: ['effective_from', ...PARAMETER_FIELDS, 'clears'] },
		filled: { fields: ['employee_number'] },
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			if (startsAfterService(changes))
				return yield* ctx.refuse('errors.employment_service_after_start', {
					field: 'service_started_on'
				});
			if (rows.some((row) => row.ending?.kind === 'exit' && row.ending.ground == null))
				return yield* ctx.refuse('errors.employment_exit_needs_ground', { field: 'ending' });
			// a hire, open as it starts, ends nothing
			if (rows.some((row) => row.effective_range.to != null || row.ending != null))
				yield* assertEndings(
					ctx,
					changes.map(({ after }) => after)
				);
			// a person keeps their number across stints; a new person takes the one their profile was given, which the
			// database counts: two hires at once never share one
			const people = [...new Set(rows.map((row) => row.employee_id))];
			const existing = yield* Effect.all(
				{
					employment: ctx.query.employment({
						name: 'kiosk',
						where: { employee_id: { in: people } },
						limit: 10000
					}),
					employee_profile: ctx.query.employee_profile({
						name: 'named',
						where: { id: { in: people } },
						limit: 10000
					}),
					entity: ctx.query.entity({
						name: 'self_service',
						where: { id: { in: [...new Set(rows.map((row) => row.entity_id))] } },
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			);
			// which of the companies' laws stand, without their megabytes
			const codes = [...new Set(existing.entity.rows.map((row) => row.settings_code))];
			const known = yield* Effect.all(
				{
					jurisdiction: ctx.query.jurisdiction({
						name: 'default',
						where: { code: { in: codes } },
						limit: 10000
					}),
					jurisdiction_change: ctx.query.jurisdiction_change({
						name: 'default',
						where: { jurisdiction_code: { in: codes } },
						omit: ['law'],
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			);
			// a hire is priced and checked under its company's law: none in force, no hire
			const laws = lawsOf({
				jurisdiction: known.jurisdiction.rows.map(jsonObject),
				jurisdiction_change: known.jurisdiction_change.rows.map(jsonObject)
			});
			const lawless = rows.findIndex(
				(row) =>
					laws(
						existing.entity.rows.find((entity) => entity.id === row.entity_id)?.settings_code,
						row.effective_range.from
					) === undefined
			);
			if (lawless >= 0)
				return yield* ctx.refuse('errors.employment_no_law', { row: lawless, field: 'entity_id' });
			const numbers = new Map<string, string>([
				...existing.employee_profile.rows.map((row) => [row.id, row.number] as const),
				...existing.employment.rows.map((row) => [row.employee_id, row.employee_number] as const)
			]);
			const sets = [];
			for (const [index, row] of rows.entries()) {
				const number =
					row.employee_number != null && row.employee_number !== ''
						? row.employee_number
						: numbers.get(row.employee_id);
				if (number === undefined || number === '')
					return yield* ctx.refuse('errors.payroll_refused', {
						row: index,
						field: 'employee_number',
						values: { message: 'An employment requires an employee number.' }
					});
				sets.push(row.employee_number === number ? row : { ...row, employee_number: number });
			}
			return { sets, with: yield* trueAsOf(ctx, rows) };
		},
		effect: function* (changes, ctx) {
			yield* syncSoon(
				ctx,
				changes.map(({ after }) => after.employee_id)
			);
			// a stint created with its last day and an exit is one
			yield* raiseExits(ctx, changes);
		}
	},
	update: {
		// the person and the company are the stint itself: another of either is another stint (a transfer)
		fields: columns.filter((field) => field !== 'employee_id' && field !== 'entity_id'),
		transform: function* (changes, ctx) {
			if (startsAfterService(changes))
				return yield* ctx.refuse('errors.employment_service_after_start', {
					field: 'service_started_on'
				});
			const moved = yield* stintWrite(ctx, changes);
			// a last day cleared takes how the stint ended with it, unless the write says how it ended all the same
			const cleared = changes.filter(
				({ after, set }) =>
					after.effective_range.to == null && after.ending != null && !('ending' in set)
			);
			// an exit as this write records it names its ground: one recorded before the ground was asked is not held to it
			if (
				changes.some(
					(change) =>
						change.changed('ending') &&
						change.after.ending?.kind === 'exit' &&
						change.after.ending.ground == null
				)
			)
				return yield* ctx.refuse('errors.employment_exit_needs_ground', { field: 'ending' });
			// only a write to a stint's days or to how it ended can leave an ending that does not hold
			if (changes.some((change) => change.changed('effective_range') || change.changed('ending')))
				yield* assertEndings(
					ctx,
					changes.map(({ after }) => after),
					new Set(cleared.map(({ after }) => after.id))
				);
			// a last day set or moved, or an ending recorded anew, takes the stint's loans with it: settled from final pay,
			// carried by a transfer, or opened again under another law
			const loans = yield* loansOnLastDay(
				ctx.query,
				changes.flatMap((change) =>
					change.after.effective_range.to != null &&
					(change.changed('effective_range') || change.changed('ending'))
						? [change.after]
						: []
				)
			).pipe(refusing(ctx));
			return {
				sets: changes.map((change) =>
					cleared.includes(change) ? { ...change.set, ending: null } : change.set
				),
				// the rows dated on a first day that moves, in this same write: they are the stint's first rows still
				with: {
					...moved,
					...loans,
					...(yield* trueAsOf(
						ctx,
						changes.flatMap(({ before, after }) =>
							after.effective_range.from < before.effective_range.from ? [after] : []
						)
					))
				}
			};
		},
		effect: function* (changes, ctx) {
			const written = writtenOf(changes);
			const got = yield* standing(
				ctx.query,
				changes.map(({ after }) => after.id)
			);
			const entry = (stint: JsonObject | undefined) => {
				const held = got.parts.find((parts) => parts.stint.id === stint?.id);
				if (stint === undefined || held === undefined) return undefined;
				const [parts, { from }] = [{ ...held, stint }, daysOf(stint)];
				return agreedOn(parts, from) ? entryOn(parts, from) : undefined;
			};
			yield* applyRegisteredEffects(
				ctx,
				'update',
				'employment',
				written.flatMap((change) => {
					const [before, after] = [entry(change.before), entry(change.after)];
					return before === undefined || after === undefined ? [] : [{ before, after }];
				})
			);
			// the rows a first day took along went straight to storage: what follows a write to them runs here, on the
			// stints already read
			yield* Effect.forEach(
				[
					['contract_terms', 'terms'],
					['statutory_parameters', 'parameters']
				] as const,
				([family, key]) => {
					const carried = written.flatMap(({ before, after }) => {
						const [was, from] = [daysOf(before ?? {}).from, daysOf(after ?? {}).from];
						const held = got.parts.find((parts) => parts.stint.id === after?.id);
						return (held?.[key] ?? [])
							.filter((row) => was !== from && row.effective_from === from)
							.map((row) => ({ before: { ...row, effective_from: was }, after: row }));
					});
					return carried.length > 0 ? afterDated(ctx, 'update', family, carried, got) : Effect.void;
				},
				{ concurrency: 'unbounded', discard: true }
			);
			// only a write to a stint's days or to how it ended can make, move or cancel an exit
			yield* raiseExits(
				ctx,
				changes.filter((change) => change.changed('effective_range') || change.changed('ending'))
			);
			yield* syncSoon(
				ctx,
				changes.map(({ after }) => after.employee_id)
			);
		}
	},
	// a stint with a payslip or an entry is never deleted: their references refuse it
	delete: {
		transform: function* (changes, ctx) {
			yield* assertEndings(
				ctx,
				changes.map(({ before }) => before)
			);
		},
		effect: function* (changes, ctx) {
			// a deleted exit is cancelled
			yield* raiseExits(ctx, changes);
			yield* syncSoon(
				ctx,
				changes.map(({ before }) => before.employee_id)
			);
		}
	}
});
