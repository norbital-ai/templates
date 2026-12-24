import { Effect, Schema } from 'effect';
import type { EffectCtx } from '@norbital-ai/fuselage';
import { contextReads, evaluate } from './expressions.js';
import {
	Refusal,
	getErrorMessage,
	isJsonObject,
	jsonObject,
	type Json
} from '../../../../lib/foundation.js';
import { JsonObject, settingsConstants } from '../../../../lib/contracts.js';
import { idsOf, refId, restOf, type Reader } from '../../../../lib/reads.js';
import { programOf } from './programs.js';
import { type Law } from './law.js';
import {
	CATALOG_OF,
	batchRead,
	expression,
	lawsFor,
	pathValue,
	rangeObject,
	readLaw,
	registered,
	resolveRead,
	subjectsOf,
	truth,
	usesGlobalLookup,
	type Operation,
	type SubjectCache,
	type UnderLaw
} from './registration_context.js';

export { rangeObject, resolveRead, startOf, type Operation } from './registration_context.js';

/** An expression's answer, or the refusal that names its field: what it throws is no defect. */
const evaluated = (...args: Parameters<typeof evaluate>) =>
	Effect.try({
		try: () => evaluate(...args),
		catch: (cause) =>
			cause instanceof Refusal
				? cause
				: new Refusal({ message: `${args[3]}: ${getErrorMessage(cause)}` })
	});

/** What a rule, an effect or a catalogue row looks up: its own constants, over its law's when `shared`. */
const constantsFor = (law: Law, row: JsonObject, shared: boolean): JsonObject => ({
	...(shared ? settingsConstants(law.settings) : {}),
	...(isJsonObject(row.lookup) ? row.lookup : {})
});
/** The days of an entry payroll prices by date, and whether one after the stint's last day may stand. */
const PRICED_DAYS: Readonly<
	Record<
		string,
		{ readonly days: (row: JsonObject) => readonly unknown[]; readonly after: boolean }
	>
> = {
	// a bonus or correction may be paid after the last day, by an off-cycle run
	adhoc_catalog_entry: { days: (row) => [row.incurred_on], after: true },
	claim_catalog_entry: { days: (row) => [row.incurred_on], after: false },
	leave_catalog_entry: {
		// a cash-out's days are placeholders
		days: (row) =>
			row.encashment === true || !Array.isArray(row.days)
				? []
				: row.days.map((day) => (isJsonObject(day) ? day.date : undefined)),
		after: false
	}
};
/**
 * An entry names a row its company's law holds, and the days payroll prices fall in its stint: an entry on neither
 * would save and post nothing. The stints are those `lawsFor` primed: no read.
 */
const assertPlaced = Effect.fnUntraced(function* (
	collection: string,
	rows: readonly JsonObject[],
	laws: readonly UnderLaw[],
	cache: SubjectCache
) {
	const family = CATALOG_OF[collection];
	if (family === undefined) return;
	for (const { law, at } of laws) {
		const codes = new Set(law.rows[family].map((row) => String(row.code)));
		const unknown = at.find((index) => !codes.has(String(rows[index]?.catalog_code)));
		if (unknown !== undefined)
			return yield* new Refusal({
				message: `${String(rows[unknown]?.catalog_code)} is not a row of the law this company follows (${law.code}).`
			});
	}
	const priced = PRICED_DAYS[collection];
	if (priced === undefined) return;
	for (const row of rows) {
		const stint = rangeObject(
			cache.stints.get(String(refId(row.employment_id)))?.parts.stint.effective_range
		);
		const from = typeof stint?.from === 'string' ? stint.from : undefined;
		if (from === undefined) continue;
		const to = typeof stint?.to === 'string' ? stint.to : null;
		const outside = priced
			.days(row)
			.find(
				(day) =>
					typeof day === 'string' && (day < from || (!priced.after && to !== null && day > to))
			);
		if (outside !== undefined)
			return yield* new Refusal({
				message: `${String(outside)} is outside this employment (${from} to ${to ?? 'now'}).`
			});
	}
});

/** Resolves subjects and declared reads once for a batch of registered rules or effects. */
const loadRegisteredReads = Effect.fnUntraced(function* <
	T extends { readonly law: Law; readonly at: readonly number[] }
>(
	read: Reader,
	collection: string,
	rows: readonly JsonObject[],
	applied: readonly T[],
	on: (index: number) => string,
	cache: SubjectCache,
	sourceOf: (item: T) => string,
	statedOf: (item: T) => JsonObject
) {
	const source = applied.map(sourceOf).join('\n');
	const needs = {
		employer: source.includes('subject.employer'),
		employee: source.includes('subject.employee')
	};
	const subjects = yield* subjectsOf(
		read,
		collection,
		rows,
		rows.map((_, index) => on(index)),
		cache,
		needs
	);
	const declared = yield* Effect.forEach(applied, (item) => {
		const stated = statedOf(item);
		return Effect.forEach(item.at, (index) =>
			Effect.try({
				try: () =>
					jsonObject(resolveRead(stated, { entry: rows[index], subject: subjects[index] })),
				catch: (cause) =>
					cause instanceof Refusal
						? cause
						: new Refusal({ message: `reads: ${getErrorMessage(cause)}` })
			}).pipe(Effect.flatMap((resolved) => readLaw(item.law, resolved)))
		);
	});
	const reads = yield* batchRead(
		read,
		declared.map((own) => own.map(({ stored }) => stored)),
		new Map(),
		(rule, row) => on(applied[rule]?.at[row] ?? -1)
	);
	return { subjects, declared, reads };
});

/**
 * Every rule the law in force registers for this collection and operation validates the proposed rows, for the whole
 * batch in three trips: `lawsFor`'s two (where the rows stand; the law, its lookups and the rows' subjects), then every
 * rule's declared reads together; a subject neither reached is one more. `before` holds each row as it stood without
 * the write, none for a row that is new; without it a rule reads the row.
 */
export const validateRegistered = Effect.fn('payroll.validateRegistered')(function* (
	read: Reader,
	collection: string,
	operation: Operation,
	rows: readonly JsonObject[],
	before?: readonly (JsonObject | undefined)[]
) {
	if (rows.length === 0) return [];
	const cache: SubjectCache = { stints: new Map(), employers: new Map(), employees: new Map() };
	const { laws, on } = yield* lawsFor(read, collection, operation, rows, cache);
	if (operation === 'create' || operation === 'update')
		yield* assertPlaced(collection, rows, laws, cache);
	const applied = laws.flatMap(({ law, at }) =>
		registered(law.rows.registered_rule, 'target_collection', collection, operation)
			.toSorted((left, right) => Number(left.order ?? 0) - Number(right.order ?? 0))
			.map((rule) => ({ rule, law, at }))
	);
	if (applied.length === 0) return [];
	const { subjects, declared, reads } = yield* loadRegisteredReads(
		read,
		collection,
		rows,
		applied,
		on,
		cache,
		({ rule }) =>
			`${JSON.stringify(rule.reads ?? {})}\n${rule.condition ?? ''}\n${rule.validate ?? ''}`,
		({ rule }) => (isJsonObject(rule.reads) ? rule.reads : {})
	);
	// a row stops at its first refusing rule, in rule order; the other rows go on
	const refused = new Map<number, { readonly code: string; readonly detail?: string }>();
	for (const [nth, { rule, law, at }] of applied.entries()) {
		const code = String(rule.code ?? '');
		for (const [own, index] of at.entries()) {
			const row = rows[index];
			if (row === undefined || refused.has(index)) continue;
			const context = {
				entry: row,
				before: before === undefined ? row : (before[index] ?? null),
				event: { operation, collection },
				subject: subjects[index] ?? {},
				reads: { ...reads[nth]?.[own], ...declared[nth]?.[own]?.held },
				lookup: constantsFor(law, rule, usesGlobalLookup(rule))
			};
			const condition = rule.condition;
			if (typeof condition === 'string' && condition.trim() !== '') {
				const gate = yield* evaluated(condition, context, `${code}.condition`);
				if (!truth(gate)) continue;
			}
			const validate = rule.validate;
			if (typeof validate !== 'string' || validate.trim() === '')
				return yield* Effect.fail(
					new Refusal({
						message: `${code}: a registered rule needs its validation expression.`
					})
				);
			const answer = yield* evaluated(validate, context, `${code}.validate`);
			if (typeof answer === 'string') {
				if (answer.trim() !== '') refused.set(index, { code, detail: answer.trim() });
			} else if (!truth(answer)) refused.set(index, { code });
		}
	}
	// owner, 2026-11-15: for now a rule that answers no warns and the write stands. Each warning names its row.
	const warnings = [...refused]
		.toSorted(([left], [right]) => left - right)
		.map(([index, { code, detail }]) => {
			const key = [pathValue(subjects[index], 'employment.employee_number'), rows[index]?.work_date]
				.filter((part) => typeof part === 'string' && part !== '')
				.join(' ');
			return {
				index,
				code,
				message: detail ?? `${key === '' ? '' : `${key}: `}${code}: outside its registered rule.`
			};
		});
	if (warnings.length > 0)
		yield* Effect.logWarning(warnings.map((warning) => warning.message).join('\n'));
	return warnings;
});

/** What a save holds of a rule's roots: the entry, its subject and the row's lookup over its law's constants. */
const SAVE_ROOTS = new Set(['entry', 'subject', 'lookup']);
/**
 * A catalogue row's own `eligibility` decides whether an entry may be raised on it, where it reads only what a save
 * holds. A rule that reads what a run works out (the month's wage) is the run's to judge.
 */
export const refuseIneligible = Effect.fn('payroll.refuseIneligible')(function* (
	read: Reader,
	collection: string,
	rows: readonly JsonObject[]
) {
	const catalog = CATALOG_OF[collection];
	if (catalog === undefined) return;
	const cache: SubjectCache = { stints: new Map(), employers: new Map(), employees: new Map() };
	// each row with the catalogue row its code names in its law, where that row has an eligibility rule
	const { laws, on } = yield* lawsFor(read, collection, 'create', rows, cache);
	const gated = laws.flatMap(({ law, at }) =>
		at.flatMap((index) => {
			const row = rows[index];
			const item = law.rows[catalog].find((held) => held.code === row?.catalog_code);
			return row !== undefined &&
				item !== undefined &&
				typeof item.eligibility === 'string' &&
				item.eligibility.trim() !== '' &&
				[...contextReads(item.eligibility).keys()].every((path) =>
					SAVE_ROOTS.has(path.split('.')[0] ?? '')
				)
				? [{ row, item, law, day: on(index) }]
				: [];
		})
	);
	const roots = programOf(catalog)?.roots;
	const subjects = yield* subjectsOf(
		read,
		collection,
		gated.map(({ row }) => row),
		gated.map(({ day }) => day),
		cache
	);
	const refused: string[] = [];
	for (const [index, { row, item, law }] of gated.entries()) {
		const code = String(item.code ?? '');
		const subject = subjects[index] ?? {};
		const answer = yield* evaluated(
			String(item.eligibility),
			{
				entry: row,
				subject,
				lookup: constantsFor(law, item, true)
			},
			`${code}.eligibility`,
			roots
		);
		if (typeof answer !== 'boolean')
			return yield* Effect.fail(
				new Refusal({ message: `${code}.eligibility: must return a boolean.` })
			);
		if (!answer) {
			const who = pathValue(subject, 'employment.employee_number');
			const why = typeof item.description === 'string' ? ` (${item.description})` : '';
			refused.push(
				`${typeof who === 'string' ? `${who}: ` : ''}${code}${why} is not allowed here: its eligibility rule says no. ` +
					'Open the row under Settings → Catalog to see what it needs, correct the entry or the company and employee facts it reads, then save again.'
			);
		}
	}
	if (refused.length > 0) return yield* Effect.fail(new Refusal({ message: refused.join('\n') }));
});

/** A written row as it stood and as it stands: a create has no before, a delete no after. */
interface WrittenChange {
	readonly before?: object | null | undefined;
	readonly after?: object | null | undefined;
}

/**
 * What the law's registered effects of these writes come to, by the verb that writes it. `afresh` answers as if no task
 * were on file yet: every task these writes raise, the ones they raised before among them.
 */
const registeredWrites = Effect.fn('payroll.registeredWrites')(function* (
	read: Reader,
	operation: Operation,
	collection: string,
	changes: readonly WrittenChange[],
	afresh = false
) {
	const writes: Record<string, JsonObject[]> = {};
	const written = (change: WrittenChange): JsonObject => {
		const row: JsonObject = {
			...(isJsonObject(change.before) ? change.before : {}),
			...(isJsonObject(change.after) ? change.after : {})
		};
		return Object.fromEntries(
			Object.entries(row).map(([key, value]) => [key, rangeObject(value) ?? value])
		);
	};
	const entries = changes.map(written);
	const cache: SubjectCache = { stints: new Map(), employers: new Map(), employees: new Map() };
	// the effects the law in force registers, its lookups and the subjects of the rows: two reads
	const { laws, on } = yield* lawsFor(read, collection, operation, entries, cache);
	const applied = laws.flatMap(({ law, at }) =>
		registered(law.rows.registered_effect, 'source_collection', collection, operation).map(
			(effect) => ({ effect, law, at })
		)
	);
	if (applied.length === 0) return writes;
	const {
		subjects,
		declared,
		reads: allReads
	} = yield* loadRegisteredReads(
		read,
		collection,
		entries,
		applied,
		on,
		cache,
		({ effect: row }) =>
			`${JSON.stringify(row.reads ?? {})}\n${row.condition ?? ''}\n${row.effects ?? ''}`,
		({ effect }) => {
			const stated = isJsonObject(effect.reads) ? effect.reads : {};
			// a task is known by its key: an effect that reads tasks reads the key, whatever fields it lists
			const tasks = stated.obligation;
			return isJsonObject(tasks) &&
				Array.isArray(tasks.fields) &&
				!tasks.fields.includes('occurrence_key')
				? { ...stated, obligation: { ...tasks, fields: [...tasks.fields, 'occurrence_key'] } }
				: stated;
		}
	);
	const reviews = new Map<
		string,
		{ entity: string; name: string; cases: Map<string, JsonObject> }
	>();
	const annual = new Map<
		string,
		{ entity: string; year: string; duties: Map<string, { due: string; form: string }> }
	>();
	for (const [nth, { effect, law, at }] of applied.entries()) {
		const code = String(effect.code ?? '');
		const action = effect.target_action;
		const target = effect.target_collection;
		// `checkLaw` holds a law to these: a stored row that breaks them fails here, never in silence
		if (action !== 'create' && action !== 'update' && action !== 'delete')
			return yield* Effect.fail(
				new Refusal({ message: `${code}: target_action must be create, update or delete.` })
			);
		if (typeof target !== 'string' || target === '')
			return yield* Effect.fail(
				new Refusal({ message: `${code}: a registered effect needs its target_collection.` })
			);
		const reads = allReads[nth] ?? [];
		const lookup = constantsFor(law, effect, usesGlobalLookup(effect));
		const condition = effect.condition;
		const body = effect.effects;
		if (typeof body !== 'string' || body.trim() === '')
			return yield* Effect.fail(
				new Refusal({ message: `${code}: a registered effect needs its expression.` })
			);
		const input: JsonObject[] = [];
		for (const [own, index] of at.entries()) {
			const change = changes[index];
			const context = {
				entry: entries[index],
				before: change?.before ?? null,
				after: change?.after ?? null,
				event: { operation, collection },
				subject: subjects[index],
				reads: {
					...reads[own],
					...declared[nth]?.[own]?.held,
					...(afresh ? { obligation: [] } : {})
				},
				lookup
			};
			if (typeof condition === 'string' && condition.trim() !== '') {
				if (!truth(yield* evaluated(condition, context, `${code}.condition`))) continue;
			}
			const result = yield* evaluated(body, context, `${code}.effects`);
			const emitted = yield* Schema.decodeUnknownEffect(Schema.Array(JsonObject))(result).pipe(
				Effect.mapError(
					() => new Refusal({ message: `${code}.effects: must return a list of records.` })
				)
			);
			// Group individual payroll findings before the import. Leave employer-wide
			// period keys intact (e.g. one remittance shared by two payroll runs).
			const entry = entries[index];
			const source = collection === 'payslip' ? entry?.payroll_run_id : entry?.id;
			if (
				(collection === 'payslip' || collection === 'payroll_run') &&
				target === 'obligation' &&
				action === 'create' &&
				typeof lookup.form !== 'string'
			) {
				for (const row of emitted) {
					if (
						typeof source !== 'string' ||
						typeof row.entity_id !== 'string' ||
						row.entity_id !== entry?.entity_id ||
						typeof row.occurrence_key !== 'string' ||
						(collection === 'payslip' &&
							((row.employee_id != null && row.employee_id !== entry.employee_id) ||
								(row.employment_id != null && row.employment_id !== entry.employment_id)))
					)
						return yield* Effect.fail(
							new Refusal({ message: `${code}: invalid payroll review scope.` })
						);
					const key = `${law.code}:${code}:RUN:${source}`;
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
			const run = entries[index]?.id;
			if (
				collection !== 'payroll_run' ||
				target !== 'obligation' ||
				action !== 'create' ||
				typeof lookup.form !== 'string' ||
				typeof run !== 'string'
			) {
				input.push(...emitted);
				continue;
			}
			for (const row of emitted) {
				if (
					typeof row.entity_id !== 'string' ||
					row.entity_id !== entries[index]?.entity_id ||
					typeof row.due_on !== 'string' ||
					row.employee_id != null ||
					row.employment_id != null
				)
					return yield* Effect.fail(
						new Refusal({ message: `${code}: expected an employer filing with a deadline.` })
					);
				const year = String(Number(row.due_on.slice(0, 4)) - 1);
				const bundle = annual.get(run) ?? {
					entity: row.entity_id,
					year,
					duties: new Map<string, { due: string; form: string }>()
				};
				if (bundle.year !== year)
					return yield* Effect.fail(new Refusal({ message: `${code}: inconsistent tax years.` }));
				bundle.duties.set(code, { due: row.due_on, form: lookup.form });
				annual.set(run, bundle);
			}
		}
		if (input.length > 0) (writes[`${target}.${action}`] ??= []).push(...input);
	}
	// A single employer key (e.g. a monthly contribution or an annual permit
	// report) may span runs. Keep that key and avoid creating a second reminder.
	const prior = new Set<string>();
	const grouped = [...reviews].filter(
		([, g]) =>
			g.cases.size > 1 ||
			[...g.cases.values()].some((c) => c.employee_id != null || c.employment_id != null)
	);
	if (grouped.length && !afresh) {
		const keys = grouped.flatMap(([, g]) => [...g.cases.keys()]);
		const prefixes = new Set(grouped.map(([key]) => key.slice(0, key.lastIndexOf(':') + 1)));
		const criteria = {
			where: {
				entity_id: {
					in: idsOf(
						'entity',
						grouped.map(([, g]) => g.entity)
					)
				},
				or: [
					...[...prefixes].map((prefix) => ({ occurrence_key: { like: prefix + '%' } })),
					...Array.from({ length: Math.ceil(keys.length / 1000) }, (_, index) => ({
						occurrence_key: { in: keys.slice(index * 1000, (index + 1) * 1000) }
					}))
				]
			},
			fields: ['occurrence_key', 'cases'],
			limit: 10000
		} as const;
		const { obligation } = yield* read({ obligation: criteria });
		const more = yield* restOf(obligation, (after) =>
			read({ obligation: { ...criteria, after } }).pipe(Effect.map((r) => r.obligation))
		);
		for (const task of [...obligation.rows, ...more]) {
			prior.add(task.occurrence_key);
			for (const item of task.cases ?? []) prior.add(item.occurrence_key);
		}
	}
	for (const [key, group] of reviews) {
		const cases = [...group.cases.values()].filter((row) => !prior.has(String(row.occurrence_key)));
		if (!cases.length || prior.has(key)) continue;
		const first = cases[0];
		if (
			group.cases.size === 1 &&
			first &&
			first.employee_id == null &&
			first.employment_id == null
		) {
			(writes['obligation.create'] ??= []).push(first);
			continue;
		}
		for (const item of cases) prior.add(String(item.occurrence_key));
		const dates = cases.flatMap((c) => (typeof c.due_on === 'string' ? [c.due_on] : [])).sort();
		(writes['obligation.create'] ??= []).push({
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
	for (const [run, bundle] of annual) {
		const ordered = [...bundle.duties].sort(
			([a, x], [b, y]) => x.due.localeCompare(y.due) || a.localeCompare(b)
		);
		(writes['obligation.create'] ??= []).push({
			entity_id: bundle.entity,
			title: `${bundle.year} · Annual tax reporting · ${ordered.map(([, v]) => v.form).join(' / ')}`,
			due_on: ordered[0]?.[1].due ?? null,
			occurrence_key: [
				'ANNUAL',
				bundle.year,
				...ordered.flatMap(([name, v]) => [name, v.due]),
				'RUN',
				run
			].join(':')
		});
	}
	return writes;
});

/** The key of every task these writes raise, on file or not. A case that names nobody may have been a task of its own. */
export const tasksRaised = (
	read: Reader,
	operation: Operation,
	collection: string,
	changes: readonly WrittenChange[]
) =>
	registeredWrites(read, operation, collection, changes, true).pipe(
		Effect.map(({ 'obligation.create': tasks = [] }) =>
			tasks.flatMap(({ occurrence_key, cases }) => [
				String(occurrence_key),
				...(Array.isArray(cases) ? cases : []).flatMap((one) =>
					isJsonObject(one) && one.employee_id == null && one.employment_id == null
						? [String(one.occurrence_key)]
						: []
				)
			])
		)
	);

/**
 * A registered effect runs after the commit: its expression returns the records its declared
 * target action writes.
 */
export const applyRegisteredEffects = Effect.fn('payroll.applyRegisteredEffects')(function* (
	// a model effect and the automation that runs held effects both give it these two
	ctx: Pick<EffectCtx, 'query' | 'act'>,
	operation: Operation,
	collection: string,
	changes: readonly WrittenChange[]
) {
	// A task is raised once, whatever fires its effect again (a retried run, a host that replays, two effects of one
	// save): the import keeps one whose key is on file. One write for every effect together.
	const { 'obligation.create': raised = [], ...rest } = yield* registeredWrites(
		ctx.query,
		operation,
		collection,
		changes
	);
	const tasks = [...new Map(raised.map((row) => [row.occurrence_key, row])).values()];
	const acts: Record<string, Json> = { ...rest };
	if (tasks.length > 0) acts['obligation.import'] = { rows: tasks, on_conflict: 'keep' };
	if (Object.keys(acts).length === 0) return;
	yield* ctx.act(acts);
});
