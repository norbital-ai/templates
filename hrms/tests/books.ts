// A company's books kept on plain objects, for a test of what a payslip comes to. They answer as a workspace does
// (`Stage`): records are keyed as given, runs are worked out and closed by the payroll itself (`workOut`, through the
// lives' world), and nothing is refused, approved or posted to a balance. What a write refuses, wakes or posts needs a
// real workspace. `HR_REAL=1` runs these same tests on one, the ledger checked at the end of each.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Instant, input_schema, type Kind } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Layer, Schema } from 'effect';
import { JsonObject } from '../src/lib/contracts.ts';
import { dayIn, isJsonObject, jsonObject, objectsOf } from '../src/lib/foundation.ts';
import { Company, ledgerWhole, syncAll, uuid, workspace, type Shape, type Stage } from './kit.ts';
import { apply, paidBy, put, real, text, type World } from './lives/world.ts';

type Seed = Readonly<Record<string, readonly JsonObject[]>>;

const isKind = (value: JsonObject): value is JsonObject & Kind => typeof value.kind === 'string';
/** A field that names one record; one that names several is a list of ids like any other value. */
const refers = (kind: JsonObject) => kind.kind === 'ref' && kind.many !== true;
/** The models as the last migration left them: `fuselage check` holds it to the source. */
const { tables } = Schema.decodeUnknownSync(
	Schema.Struct({
		tables: Schema.Record(
			Schema.String,
			Schema.Struct({ fields: Schema.Record(Schema.String, JsonObject) })
		)
	})
)(JSON.parse(readFileSync('migrations/snapshot.json', 'utf8')));
const columns = Object.entries(tables).flatMap(([model, { fields }]) =>
	Object.entries(fields).map(([name, kind]) => ({ model, name, kind }))
);
const manifest: Shape = {
	models: Object.fromEntries(
		Object.entries(tables).map(([model, { fields }]) => [
			model,
			{
				fields: Object.fromEntries(
					Object.entries(fields).flatMap(([name, kind]) =>
						isKind(kind) && !refers(kind) ? [[name, kind]] : []
					)
				)
			}
		])
	),
	relationships: Object.fromEntries(
		columns.flatMap(({ model, name, kind }) =>
			refers(kind)
				? [
						[
							`${model}.${name}`,
							{
								to: text(kind.to),
								...(typeof kind.inverse === 'string' ? { inverse: kind.inverse } : {}),
								optional: kind.optional === true
							}
						]
					]
				: []
		)
	)
};
/** The rows of another model a row holds under a name: its days, its instalments, a stint's terms. */
const layerOf = (model: string, name: string) => {
	const held = columns.find(({ kind }) => kind.to === model && kind.inverse === name);
	return held === undefined ? undefined : { model: held.model, key: held.name };
};
/** A leave holds its days itself, as a run reads them. */
const DAYS = 'leave_catalog_entry_day';

let made = 70_000;
const id = () => uuid(++made);
const objectOf = (value: unknown): JsonObject => (isJsonObject(value) ? value : {});
const plain = (row: unknown) => jsonObject(JSON.parse(JSON.stringify(row)));

/** Whether a stored row is one a read asks for; `named` is the row its ref of a name is to. */
const met = (
	row: JsonObject,
	where: unknown,
	named: (ref: string, id: JsonObject[string]) => JsonObject | undefined
): boolean =>
	Object.entries(objectOf(where)).every(([name, wanted]) => {
		if (name === 'or') return objectsOf(wanted).some((one) => met(row, one, named));
		const value = row[name] ?? null;
		return Object.entries(objectOf(wanted)).every(([test, against]) => {
			if (test === 'is') {
				const to = named(name, value);
				return (
					to !== undefined &&
					met(to, against, () => assert.fail('books: a ref of a ref: this test needs a workspace'))
				);
			}
			if (test === 'eq') return String(value) === String(against);
			if (test === 'ne') return String(value) !== String(against);
			if (test === 'in')
				return Array.isArray(against) && against.map(String).includes(String(value));
			if (test === 'is_null') return (value === null) === against;
			if (test === 'gte') return value !== null && String(value) >= String(against);
			if (test === 'lte') return value !== null && String(value) <= String(against);
			throw new Error(`books: no ${test} on ${name}: this test needs a workspace`);
		});
	});

const onBooks = (seed: Seed, now: string): Stage => {
	const world: World = { payroll: real, today: now.slice(0, 10), drafts: [], rows: {} };
	const { rows } = world;
	for (const [model, seeded] of Object.entries(seed))
		for (const row of seeded) put(rows, model, plain({ created_at: now, ...row }));
	for (const [leave, days] of Map.groupBy(rows[DAYS] ?? [], (day) => day.leave_entry_id))
		put(rows, 'leave_catalog_entry', {
			...rows.leave_catalog_entry?.find((row) => row.id === leave),
			[DAYS]: days
		});

	let at = now;
	/** A draft as it stands today; an off-cycle one pays on the day it is closed. */
	const standing = (draft: JsonObject) => {
		const company = rows.entity?.find((row) => row.id === draft.entity_id);
		world.today = dayIn(Date.parse(at), text(company?.time_zone));
		return draft.kind === 'OFF_CYCLE' ? { ...draft, pay_date: world.today } : draft;
	};
	// what the drafts pay, worked out once for the records as they stand
	let drafted: readonly JsonObject[] | undefined;
	const changed = () => {
		drafted = undefined;
	};
	const payslips = () =>
		(drafted ??= world.drafts.flatMap((draft) =>
			paidBy(world, standing(draft)).map((slip) => ({
				id: `${text(draft.id)}/${slip.employee_id}`,
				payroll_run_id: draft.id ?? null,
				...plain(slip)
			}))
		));

	/** A row keyed, and the rows it holds with it. */
	const keyed = (model: string, row: JsonObject): string => {
		const own = typeof row.id === 'string' ? row.id : id();
		const held = rows[model]?.find((one) => one.id === own);
		const set: Record<string, JsonObject[string]> = { created_at: at, ...held, id: own };
		for (const [name, value] of Object.entries(row)) {
			const layer = name in (tables[model]?.fields ?? {}) ? undefined : layerOf(model, name);
			if (layer === undefined || name === 'id') {
				set[name] = value;
				continue;
			}
			const writes: JsonObject = Array.isArray(value) ? { create: value } : objectOf(value);
			const { create, update, delete: gone } = writes;
			const taken = new Set(objectsOf(gone).map((one) => one.id));
			if (name === DAYS) {
				const changes = new Map(objectsOf(update).map((one) => [objectOf(one.target).id, one.set]));
				set[DAYS] = [
					...objectsOf(held?.[DAYS])
						.filter((day) => !taken.has(day.id))
						.map((day) => ({ ...day, ...objectOf(changes.get(day.id)) })),
					...objectsOf(create).map((day) => ({ id: id(), ...day }))
				];
				continue;
			}
			for (const one of objectsOf(create)) keyed(layer.model, { ...one, [layer.key]: own });
			for (const one of objectsOf(update))
				keyed(layer.model, { ...objectOf(one.set), id: text(objectOf(one.target).id) });
			for (const gone of taken) removed(layer.model, gone);
		}
		put(rows, model, set);
		return own;
	};
	const removed = (model: string, gone: unknown) => {
		rows[model] = (rows[model] ?? []).filter((row) => row.id !== gone);
		for (const { model: held, name, kind } of columns)
			if (kind.to === model && kind.optional !== true)
				for (const row of rows[held]?.filter((one) => one[name] === gone) ?? [])
					removed(held, row.id);
	};

	const RUN = 'payroll_run';
	const runs = {
		create: (row: JsonObject) => {
			const groups = (rows.pay_group ?? []).filter((one) => one.entity_id === row.entity_id);
			const run = id();
			const off = row.kind === 'OFF_CYCLE';
			const names = (value: unknown) => (Array.isArray(value) ? value : []);
			apply(world, {
				act: 'draft',
				id: run,
				group: text(row.pay_group_id ?? groups[0]?.id),
				period: text(row.period),
				...(off
					? {
							off: {
								on: at.slice(0, 10),
								people: names(row.people).map(text),
								entries: names(row.adhoc).map((one) => text(objectOf(one).id))
							}
						}
					: {})
			});
			return run;
		},
		update: (run: string, set: JsonObject) => {
			const draft = world.drafts.find((one) => one.id === run);
			assert.ok(Object.keys(set).join() === 'state', 'books: a run changes only its state');
			if (set.state === 'CLOSED') {
				assert.ok(draft !== undefined, 'books: a draft is closed');
				world.drafts[world.drafts.indexOf(draft)] = standing(draft);
				apply(world, { act: 'close', id: run });
				return;
			}
			apply(world, { act: 'reopen', id: run });
			assert.ok(
				world.drafts.some((one) => one.id === run),
				'books: a run the workspace would not reopen'
			);
		},
		delete: (run: string) => apply(world, { act: 'drop', id: run })
	};
	const act = (acts: object) => {
		const records: { readonly id: string }[] = [];
		for (const [name, writes] of Object.entries(plain(acts))) {
			const [model = '', verb] = name.split('.');
			// the instalments of a loan are the workspace's to plan
			assert.ok(!model.startsWith('loan_'), `books: ${name} needs a workspace`);
			for (const write of objectsOf(writes)) {
				const target = text(objectOf(write.target).id);
				if (verb === 'create')
					records.push({ id: model === RUN ? runs.create(write) : keyed(model, write) });
				else if (verb === 'update') {
					if (model === RUN) runs.update(target, objectOf(write.set));
					else keyed(model, { ...objectOf(write.set), id: target });
					records.push({ id: target });
				} else if (model === RUN) runs.delete(target);
				else removed(model, target);
			}
		}
		changed();
		return { records };
	};

	const stored = (model: string): readonly JsonObject[] => {
		if (model === DAYS)
			return (rows.leave_catalog_entry ?? []).flatMap((leave) =>
				objectsOf(leave[DAYS]).map((day) => ({ leave_entry_id: leave.id ?? null, ...day }))
			);
		if (model === RUN) return [...(rows[RUN] ?? []), ...world.drafts.map(standing)];
		if (model === 'payslip') return [...(rows.payslip ?? []), ...payslips()];
		assert.ok(
			!['employee_balance', 'ledger_entry', 'obligation'].includes(model) && model in tables,
			`books: ${model} needs a workspace`
		);
		return rows[model] ?? [];
	};
	const page = (model: string, node: JsonObject): { readonly rows: readonly object[] } => {
		const [[by, order] = []] = Object.entries(objectOf(node.order_by));
		const named = (ref: string, id: JsonObject[string]) =>
			stored(text(manifest.relationships[`${model}.${ref}`]?.to)).find((row) => row.id === id);
		const found = stored(model).filter((row) => met(row, node.where, named));
		const sorted =
			by === undefined
				? found
				: found.toSorted(
						(a, b) =>
							(order === 'desc' ? -1 : 1) *
							String(a[by]).localeCompare(String(b[by]), undefined, { numeric: true })
					);
		return {
			rows: sorted.slice(0, Number(node.limit ?? sorted.length)).map((row) => {
				const read: Record<string, unknown> = {
					id: row.id,
					revision: 1,
					created_at: Instant.unsafe(text(row.created_at ?? now))
				};
				for (const [name, kind] of Object.entries(tables[model]?.fields ?? {})) {
					const value = row[name] ?? null;
					read[name] =
						value === null || !isKind(kind) || refers(kind)
							? value
							: Schema.decodeUnknownSync(input_schema(kind))(
									kind.kind === 'decimal' ? String(value) : value
								);
				}
				for (const [name, child] of Object.entries(node)) {
					const layer = isJsonObject(child) ? layerOf(model, name) : undefined;
					const to = manifest.relationships[`${model}.${name}`]?.to;
					if (layer !== undefined && isJsonObject(child))
						read[name] = page(layer.model, {
							...child,
							where: { ...objectOf(child.where), [layer.key]: { eq: row.id ?? null } }
						}).rows;
					else if (typeof to === 'string' && isJsonObject(child))
						read[name] =
							page(to, { ...child, where: { id: { eq: row[name] ?? null } } }).rows[0] ?? null;
				}
				return read;
			})
		};
	};

	return {
		manifest,
		admin: {
			actor: { kind: 'system', run: 'books', by: { platform: 'books' } },
			policies: [],
			admin: true
		},
		clock: {
			now: () => at,
			set: (instant) => {
				at = instant;
				changed();
			},
			advance: () => assert.fail('books: nothing is ever due later')
		},
		as: () => Effect.succeed({ act: (acts) => Effect.sync(() => act(acts)) }),
		stored_query: (request) =>
			Effect.sync(() =>
				Object.fromEntries(
					Object.entries(request).map(([model, node]) => [model, page(model, plain(node))])
				)
			),
		run_due: () => Effect.void,
		quiet: () => Effect.succeed(true)
	};
};

type Opened = { readonly seed: Seed; readonly now: string };
/** The company a payroll scenario runs on: its books, or with `HR_REAL=1` a real workspace. */
export const books = ({ seed, now }: Opened) =>
	process.env.HR_REAL === '1'
		? Layer.effect(
				Company,
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* Effect.addFinalizer(() => ledgerWhole(t).pipe(Effect.orDie));
					return t;
				})
			).pipe(Layer.provide(workspace({ seed, now })))
		: Layer.sync(Company, () => onBooks(seed, now));
