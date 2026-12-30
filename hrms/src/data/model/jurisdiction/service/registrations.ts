import { Array as Arr, Effect, Option, Schema } from 'effect';
import { id_of, type EffectCtx } from '@norbital-ai/fuselage';
import { UNNAMED, contextReads, evaluate } from './expressions.js';
import { Refusal, isJsonObject } from '../../../../service/foundation/+service.js';
import { Day, JsonObject, mayHold } from '../../../../service/contracts/io.js';
import { settingsConstants } from '../../../../service/contracts/+service.js';
import { idsOf, restOf } from '../../../../service/reads/io.js';
import { refId } from '../../../../service/foundation/+service.js';
import type { Law } from './law.js';
import {
	DATED,
	attempted,
	declaredReads,
	lawsFor,
	rangeObject,
	type Operation,
	type RegistrationReader,
	type UnderLaw
} from './registration_context.js';
import { pathValue } from './rule_reads.js';

export { rangeObject, startOf, type Operation } from './registration_context.js';

/** A formula's answer, or the refusal that names its field. */
const evaluated = (source: unknown, context: object, field: string) =>
	attempted(field, () => evaluate(String(source), context, field));
/** Whether a rule or an effect has something to say of a row: it states no `condition`, or its condition holds. */
const holds = (rule: JsonObject, context: object) =>
	typeof rule.condition !== 'string' || rule.condition.trim() === ''
		? Effect.succeed(true)
		: evaluated(rule.condition, context, `${String(rule.code)}.condition`).pipe(
				Effect.map((answer) => answer === true)
			);
/** What a rule, an effect or a catalogue row looks up: its own constants over its law's. */
const constantsFor = (law: Law, row: JsonObject): JsonObject => ({
	...settingsConstants(law.settings),
	...(isJsonObject(row.lookup) ? row.lookup : {})
});
type Batch = Effect.Success<ReturnType<typeof lawsFor>>;
/**
 * What a task a law raises is, read here alone from the key the law writes: a duty of an exit names the exit and its last
 * day (`…:<stint>:exit:<last day>` or `exit:<stint>:…:<last day>`).
 */
const dutyKind = (key: unknown) => (`:${String(key)}`.includes(':exit:') ? 'EXIT_DUTY' : 'DUTY');

/**
 * An entry names a row its company's law holds, and the days payroll prices fall in its stint: else it would save and
 * post nothing. The stints are those `lawsFor` read: no read.
 */
const assertPlaced = Effect.fnUntraced(function* (
	collection: string,
	rows: readonly JsonObject[],
	laws: readonly UnderLaw[],
	stintOf: Batch['stintOf']
) {
	const { catalog, priced, after_last_day } = DATED[collection] ?? {};
	if (catalog === undefined) return;
	for (const { law, at } of laws) {
		const codes = new Set(law.rows[catalog].map((row) => String(row.code)));
		const unknown = at.find((index) => !codes.has(String(rows[index]?.catalog_code)));
		if (unknown !== undefined)
			return yield* Effect.fail(
				new Refusal({
					message: `${String(rows[unknown]?.catalog_code)} is not a row of the law this company follows (${law.code}).`
				})
			);
	}
	for (const row of rows) {
		const stint = rangeObject(stintOf(row)?.parts.stint.effective_range);
		const from = typeof stint?.from === 'string' ? stint.from : undefined;
		if (from === undefined) continue;
		const to = typeof stint?.to === 'string' ? stint.to : null;
		const outside = priced?.(row).find(
			(day) =>
				typeof day === 'string' &&
				(day < from || (after_last_day !== true && to !== null && day > to))
		);
		if (outside !== undefined)
			return yield* Effect.fail(
				new Refusal({
					message: `${String(outside)} is outside this employment (${from} to ${to ?? 'now'}).`
				})
			);
	}
});

/** What a save holds of a rule's roots: the entry, its subject and the row's lookup over its law's constants. */
const SAVE_ROOTS = new Set(['entry', 'subject', 'lookup', UNNAMED]);
/**
 * A gated entry's catalogue row decides by its own `eligibility` whether it may be raised, where it reads only what a
 * save holds. A rule that reads what a run works out (the month's wage) is the run's to judge.
 */
const refuseIneligible = Effect.fnUntraced(function* (
	catalog: keyof Law['rows'],
	{ rows, laws, on, subjectOf }: Batch,
	before: readonly (JsonObject | undefined)[] = []
) {
	const refused: string[] = [];
	for (const { law, at } of laws)
		for (const index of at) {
			const entry = rows[index];
			const stood = before[index];
			// a run that names an entry leaves it as its row judged it
			if (stood !== undefined && stood.payroll_run_id !== entry?.payroll_run_id) continue;
			const item = law.rows[catalog].find((held) => held.code === entry?.catalog_code);
			const source = item?.eligibility;
			if (entry === undefined || item === undefined || typeof source !== 'string') continue;
			const code = String(item.code);
			const field = `${code}.eligibility`;
			if (source.trim() === '') continue;
			const reads = yield* attempted(field, () => [...contextReads(source).keys()]);
			if (!reads.every((path) => SAVE_ROOTS.has(path.split('.')[0] ?? ''))) continue;
			const subject = subjectOf(entry, on(index));
			const context = { entry, subject, lookup: constantsFor(law, item) };
			const answer = yield* evaluated(source, context, field);
			if (typeof answer !== 'boolean')
				return yield* Effect.fail(new Refusal({ message: `${field}: must return a boolean.` }));
			if (answer) continue;
			const who = subject.employment.employee_number;
			const why = typeof item.description === 'string' ? ` (${item.description})` : '';
			refused.push(
				`${typeof who === 'string' ? `${who}: ` : ''}${code}${why} is not allowed here: its eligibility rule says no. ` +
					'Open the row under Settings → Catalog to see what it needs, correct the entry or the company and employee facts it reads, then save again.'
			);
		}
	if (refused.length > 0) return yield* Effect.fail(new Refusal({ message: refused.join('\n') }));
});

/**
 * Each rule or effect the laws of a batch register for this write, with each row it is asked of and what its formulas
 * read there, in rule order. Every declared read of the batch crosses together.
 */
const registered = Effect.fnUntraced(function* (
	read: RegistrationReader,
	family: 'registered_rule' | 'registered_effect',
	event: { readonly operation: Operation; readonly collection: string },
	{ rows, laws, on, subjectOf }: Batch
) {
	const side = family === 'registered_rule' ? 'target_collection' : 'source_collection';
	const applied = laws.flatMap(({ law, at }) =>
		law.rows[family]
			.filter(
				(rule) =>
					rule[side] === event.collection &&
					Array.isArray(rule.events) &&
					rule.events.includes(event.operation)
			)
			.toSorted((left, right) => Number(left.order ?? 0) - Number(right.order ?? 0))
			.map((rule) => ({ rule, law, at, lookup: constantsFor(law, rule) }))
	);
	if (applied.length === 0) return [];
	const subjects = rows.map((row, index) => subjectOf(row, on(index)));
	const readings = applied.flatMap(({ at, ...stated }) =>
		at.map((index) => ({
			...stated,
			index,
			entry: rows[index] ?? {},
			subject: subjects[index] ?? {},
			day: on(index)
		}))
	);
	const reads = yield* declaredReads(read, readings);
	return readings.map(({ rule, law, lookup, index, entry, subject }, nth) => ({
		rule,
		law,
		index,
		context: { entry, event, subject, reads: reads[nth] ?? {}, lookup }
	}));
});

/**
 * Every rule the law in force registers for this collection and operation validates the proposed rows, for the whole
 * batch in three trips: `lawsFor`'s two (where the rows stand; the law, its lookups and the rows' subjects), then every
 * rule's declared reads together. An entry must stand in its law (`assertPlaced`), and a gated one be allowed by its
 * catalogue row (`refuseIneligible`). `before` holds each row as it stood without the write, none for a row that is
 * new; without it a rule reads the row.
 */
export const validateRegistered = Effect.fn('payroll.validateRegistered')(function* (
	read: RegistrationReader,
	collection: string,
	operation: Operation,
	rows: readonly JsonObject[],
	before?: readonly (JsonObject | undefined)[]
) {
	if (rows.length === 0) return [];
	const batch = yield* lawsFor(read, collection, operation, rows);
	const written = operation === 'create' || operation === 'update';
	if (written) yield* assertPlaced(collection, rows, batch.laws, batch.stintOf);
	// a row stops at its first refusing rule, in rule order; the other rows go on
	const refused = new Map<number, { readonly code: string; readonly message: string }>();
	const event = { operation, collection };
	const rules = yield* registered(read, 'registered_rule', event, batch);
	for (const { rule, index, context: read } of rules) {
		if (refused.has(index)) continue;
		const context = {
			...read,
			before: before === undefined ? read.entry : (before[index] ?? null)
		};
		if (!(yield* holds(rule, context))) continue;
		const code = String(rule.code);
		const answer = yield* evaluated(rule.validate, context, `${code}.validate`);
		if (answer === true || (typeof answer === 'string' && answer.trim() === '')) continue;
		const key = [pathValue(read.subject, 'employment.employee_number'), read.entry.work_date]
			.filter((part) => typeof part === 'string' && part !== '')
			.join(' ');
		refused.set(index, {
			code,
			message:
				typeof answer === 'string'
					? answer.trim()
					: `${key === '' ? '' : `${key}: `}${code}: outside its registered rule.`
		});
	}
	const { catalog, gated } = DATED[collection] ?? {};
	if (written && gated === true && catalog !== undefined)
		yield* refuseIneligible(catalog, batch, before);
	// owner, 2026-11-15: for now a rule that answers no warns and the write stands. Each warning names its row.
	const warnings = [...refused]
		.toSorted(([left], [right]) => left - right)
		.map(([index, refusal]) => ({ index, ...refusal }));
	if (warnings.length > 0)
		yield* Effect.logWarning(warnings.map((warning) => warning.message).join('\n'));
	return warnings;
});

/** A written row as it stood and as it stands: a create has no before, a delete no after. */
interface WrittenChange {
	readonly before?: object | null | undefined;
	readonly after?: object | null | undefined;
}
const taskRows = Schema.decodeUnknownOption(Schema.Array(JsonObject));
/** A task as an effect raises it. */
const Task = Schema.Struct({
	entity_id: id_of('entity'),
	employee_id: mayHold(id_of('employee_profile')),
	employment_id: mayHold(id_of('employment')),
	title: Schema.String,
	kind: Schema.Literals([
		'DUTY',
		'EXIT_DUTY',
		'CONTRACT_RENEWAL',
		'RECOVERY',
		'ANNUAL_FILING',
		'ANNUAL_PARTICULARS',
		'SYNC_FAILURE',
		'TAKEN_BACK'
	]),
	due_on: mayHold(Day),
	occurrence_key: Schema.String,
	cases: mayHold(
		Schema.Array(
			Schema.Struct({
				occurrence_key: Schema.String,
				employee_id: mayHold(Schema.String),
				employment_id: mayHold(Schema.String),
				title: Schema.String,
				due_on: mayHold(Day),
				amount: mayHold(Schema.Number)
			})
		)
	)
});
/** A change an effect makes to a task: its deadline, or whether it still stands. */
const TaskChange = Schema.Struct({
	target: Schema.Struct({ id: id_of('obligation'), revision: Schema.Int }),
	set: Schema.Struct({
		title: Schema.optionalKey(Schema.String),
		due_on: mayHold(Day),
		fulfilled_on: mayHold(Day),
		waiver_reason: mayHold(Schema.String),
		state: Schema.optionalKey(Schema.Literals(['OPEN', 'FULFILLED', 'WAIVED', 'SUPERSEDED']))
	})
});
/** What the effects of a save emitted, as a write takes it: a field no task holds is refused. */
const emittedAs = <A, I>(rows: Schema.Codec<A, I>, emitted: readonly JsonObject[]) =>
	attempted('effects', () =>
		Schema.decodeUnknownSync(Schema.Array(rows))(emitted, { onExcessProperty: 'error' })
	);

/**
 * A registered effect runs after the commit: its expression returns the tasks (`obligation`) it raises, or the changes
 * to them (`update`).
 */
export const applyRegisteredEffects = Effect.fn('payroll.applyRegisteredEffects')(function* (
	// a model effect and the automation that runs held effects both give it these two
	ctx: Pick<EffectCtx<'obligation', 'update'>, 'query' | 'update' | 'import' | 'transaction'>,
	operation: Operation,
	collection: string,
	changes: readonly WrittenChange[]
) {
	if (changes.length === 0) return;
	const entries = changes.map(({ before, after }): JsonObject =>
		Object.fromEntries(
			Object.entries({
				...(isJsonObject(before) ? before : {}),
				...(isJsonObject(after) ? after : {})
			}).map(([key, value]) => [key, rangeObject(value) ?? value])
		)
	);
	const batch = yield* lawsFor(ctx.query, collection, operation, entries);
	const event = { operation, collection };
	const raised: JsonObject[] = [];
	const updated: JsonObject[] = [];
	const reviews = new Map<
		string,
		{ entity: string; name: string; cases: Map<string, JsonObject> }
	>();
	const annual = new Map<
		string,
		{ entity: string; year: string; duties: Map<string, { due: string; form: string }> }
	>();
	const effects = yield* registered(ctx.query, 'registered_effect', event, batch);
	for (const { rule: effect, law, index, context: read } of effects) {
		const code = String(effect.code);
		const action = effect.target_action;
		// `checkLaw` holds a law to these: a stored row that breaks them fails here, never in silence
		if (effect.target_collection !== 'obligation' || (action !== 'create' && action !== 'update'))
			return yield* Effect.fail(
				new Refusal({
					message: `${code}: target_action must be create or update, and its target_collection obligation.`
				})
			);
		const { entry, lookup } = read;
		const context = {
			...read,
			before: changes[index]?.before ?? null,
			after: changes[index]?.after ?? null
		};
		if (!(yield* holds(effect, context))) continue;
		const emitted = taskRows(yield* evaluated(effect.effects, context, `${code}.effects`));
		if (Option.isNone(emitted))
			return yield* Effect.fail(
				new Refusal({ message: `${code}.effects: must return a list of records.` })
			);
		// Group individual payroll findings before the import. Leave employer-wide
		// period keys intact (e.g. one remittance shared by two payroll runs).
		const { form } = lookup;
		if (
			action === 'create' &&
			(collection === 'payslip' || collection === 'payroll_run') &&
			typeof form !== 'string'
		) {
			const run = collection === 'payslip' ? entry.payroll_run_id : entry.id;
			for (const row of emitted.value) {
				if (
					typeof run !== 'string' ||
					typeof row.entity_id !== 'string' ||
					row.entity_id !== entry.entity_id ||
					typeof row.occurrence_key !== 'string' ||
					(collection === 'payslip' &&
						((row.employee_id != null && row.employee_id !== entry.employee_id) ||
							(row.employment_id != null && row.employment_id !== entry.employment_id)))
				)
					return yield* Effect.fail(
						new Refusal({ message: `${code}: invalid payroll review scope.` })
					);
				const key = `${law.code}:${code}:RUN:${run}`;
				const group = reviews.get(key) ?? {
					entity: row.entity_id,
					name: String(effect.name ?? code),
					cases: new Map<string, JsonObject>()
				};
				group.cases.set(row.occurrence_key, row);
				reviews.set(key, group);
			}
			continue;
		}
		// One return per closing run. The individual deadlines stay with their respective forms.
		if (action === 'create' && collection === 'payroll_run' && typeof form === 'string') {
			const run = String(entry.id);
			for (const row of emitted.value) {
				if (
					typeof row.entity_id !== 'string' ||
					row.entity_id !== entry.entity_id ||
					typeof row.due_on !== 'string' ||
					row.employee_id != null ||
					row.employment_id != null
				)
					return yield* Effect.fail(
						new Refusal({
							message: `${code}: expected an employer filing with a deadline.`
						})
					);
				const year = String(Number(row.due_on.slice(0, 4)) - 1);
				const bundle = annual.get(run) ?? { entity: row.entity_id, year, duties: new Map() };
				if (bundle.year !== year)
					return yield* Effect.fail(new Refusal({ message: `${code}: inconsistent tax years.` }));
				bundle.duties.set(code, { due: row.due_on, form });
				annual.set(run, bundle);
			}
			continue;
		}
		(action === 'create' ? raised : updated).push(...emitted.value);
	}
	// A single employer key (e.g. a monthly contribution or an annual permit
	// report) may span runs. Keep that key and avoid creating a second reminder.
	const prior = new Set<string>();
	const personal = (row: JsonObject) => row.employee_id != null || row.employment_id != null;
	const grouped = [...reviews].filter(
		([, { cases }]) => cases.size > 1 || [...cases.values()].some(personal)
	);
	if (grouped.length > 0) {
		const prefixes = new Set(grouped.map(([key]) => key.slice(0, key.lastIndexOf(':') + 1)));
		const criteria = {
			name: 'row',
			where: {
				entity_id: {
					in: idsOf(
						'entity',
						grouped.map(([, { entity }]) => entity)
					)
				},
				or: [
					...[...prefixes].map((prefix) => ({ occurrence_key: { like: prefix + '%' } })),
					...Arr.chunksOf(
						grouped.flatMap(([, { cases }]) => [...cases.keys()]),
						1000
					).map((keys) => ({ occurrence_key: { in: keys } }))
				]
			},
			limit: 10000
		} as const;
		const obligation = yield* ctx.query.obligation(criteria);
		const more = yield* restOf(obligation, (after) => ctx.query.obligation({ ...criteria, after }));
		for (const task of [...obligation.rows, ...more]) {
			prior.add(task.occurrence_key);
			for (const item of task.cases ?? []) prior.add(item.occurrence_key);
		}
	}
	for (const [key, group] of reviews) {
		const cases = [...group.cases.values()].filter((row) => !prior.has(String(row.occurrence_key)));
		const [first] = cases;
		if (first === undefined || prior.has(key)) continue;
		if (group.cases.size === 1 && !personal(first)) {
			raised.push(first);
			continue;
		}
		for (const item of cases) prior.add(String(item.occurrence_key));
		const dates = cases.flatMap((c) => (typeof c.due_on === 'string' ? [c.due_on] : [])).sort();
		raised.push({
			entity_id: group.entity,
			title: `${group.name} (${cases.length})`,
			due_on: dates[0] ?? null,
			occurrence_key: key,
			cases: cases.map((c) => ({
				title: c.title ?? group.name,
				occurrence_key: c.occurrence_key ?? key,
				employee_id: c.employee_id ?? null,
				employment_id: c.employment_id ?? null,
				due_on: c.due_on ?? null
			}))
		});
	}
	for (const [run, { entity, year, duties }] of annual) {
		const dated = [...duties].sort(
			([a, x], [b, y]) => x.due.localeCompare(y.due) || a.localeCompare(b)
		);
		raised.push({
			entity_id: entity,
			kind: 'ANNUAL_FILING',
			title: `${year} · Annual tax reporting · ${dated.map(([, v]) => v.form).join(' / ')}`,
			due_on: dated[0]?.[1].due ?? null,
			occurrence_key: [
				'ANNUAL',
				year,
				...dated.flatMap(([name, v]) => [name, v.due]),
				'RUN',
				run
			].join(':')
		});
	}
	// A task is raised once, whatever fires its effect again (a retried run, a host that replays, two effects of one
	// save): the import keeps one whose key is on file. One write for every effect together.
	const tasks = yield* emittedAs(Task, [
		...new Map(
			raised.map((row) => [row.occurrence_key, { kind: dutyKind(row.occurrence_key), ...row }])
		).values()
	]);
	const changed = yield* emittedAs(TaskChange, updated);
	const writes = [
		...(changed.length === 0 ? [] : [ctx.update.obligation(changed)]),
		...(tasks.length === 0 ? [] : [ctx.import.obligation({ rows: tasks, on_conflict: 'keep' })])
	];
	if (writes.length > 0) yield* ctx.transaction(writes);
});
