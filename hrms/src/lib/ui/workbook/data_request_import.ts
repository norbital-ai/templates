import { Effect } from 'effect';
import type { Callable } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { notify_outcome } from '@norbital-ai/ui';
import { lawsOf } from '../../../data/model/jurisdiction/service/law.js';
import { jsonObject, type Json, type JsonObject } from '../../foundation.js';
import { idOf } from '../../reads.js';
import {
	PARAMETER_FIELDS,
	TERM_FIELDS
} from '../../../data/model/employee_profile/service/person.js';
import {
	jurisdictionOf,
	planDataRequest,
	type DataRequestKnown,
	type DataRequestPlan
} from './data_request.js';
import {
	runWorkbookImportSteps,
	workbookImportError,
	WorkbookImportError,
	type WorkbookGrids
} from './workbook_import.js';

type Ctx = Pick<PageContext, 't' | 'act' | 'query' | 'clock'>;

/** Writes small enough for one guest budget; registered effects run once per written batch. */
const BATCH = 25;
const batches = <T>(rows: readonly T[]): readonly (readonly T[])[] =>
	Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, index) =>
		rows.slice(index * BATCH, (index + 1) * BATCH)
	);

const readKnown = Effect.fnUntraced(function* (ctx: Ctx, grids: WorkbookGrids) {
	const code = jurisdictionOf(grids);
	const today = ctx.clock('day').today;
	const held = yield* ctx.query({
		jurisdiction: { where: { code: { eq: code } }, limit: 1 },
		jurisdiction_change: {
			where: { jurisdiction_code: { eq: code } },
			fields: ['jurisdiction_code', 'effective_from', 'finding_id', 'law'],
			limit: 10000,
			finding_id: { fields: ['status'] }
		},
		entity: { fields: ['name', 'code'], limit: 10000 },
		entity_change: { fields: ['entity_id', 'effective_from'], limit: 10000 },
		employee_profile: {
			fields: [
				'name',
				'email',
				'phone',
				'address',
				'source_reference',
				'date_of_birth',
				'identity_number',
				'gender',
				'bank'
			],
			limit: 10000
		},
		employment: {
			fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
			limit: 10000,
			terms: { fields: ['effective_from', 'clears', ...TERM_FIELDS], limit: 10000 },
			parameters: { fields: ['effective_from', 'clears', ...PARAMETER_FIELDS], limit: 10000 }
		},
		shift_pattern: { fields: ['entity_id', 'code'], limit: 10000 }
	});
	const law = lawsOf({
		jurisdiction: held.jurisdiction.rows.map(jsonObject),
		jurisdiction_change: held.jurisdiction_change.rows.map(jsonObject)
	})(code, today);
	if (law === undefined)
		return yield* Effect.fail(
			new WorkbookImportError({ message: `No ${code} law is in force today.`, detail: [] })
		);
	const text = (value: unknown) => (typeof value === 'string' ? value : null);
	const known: DataRequestKnown = {
		settings: {
			code,
			timezone: String(law.settings.timezone),
			lookup: law.settings.lookup,
			employee_statutory_parameters: law.settings.employee_statutory_parameters,
			entity_statutory_parameters: law.settings.entity_statutory_parameters
		},
		ruleLookup: law.rows.registered_rule.find((row) => row.code === 'CONTRACT_CATEGORIES')?.lookup,
		allowances: law.rows.allowance_catalog.map((row) => ({
			code: String(row.code),
			lookup: row.lookup,
			eligibility: text(row.eligibility),
			conversion: text(row.conversion)
		})),
		entities: held.entity.rows.map((row) => ({
			id: row.id,
			name: row.name,
			code: row.code ?? null
		})),
		entityChanges: held.entity_change.rows.map((row) => ({
			entity_id: row.entity_id,
			from: row.effective_from
		})),
		profiles: held.employee_profile.rows.map((row) => ({
			id: row.id,
			name: row.name,
			email: row.email ?? null,
			phone: row.phone ?? null,
			address: row.address ?? null,
			source_reference: row.source_reference ?? null,
			date_of_birth: row.date_of_birth ?? null,
			identity_number: row.identity_number ?? null,
			gender: row.gender ?? null,
			bank: row.bank == null ? null : jsonObject(row.bank)
		})),
		stints: held.employment.rows.map((row) => ({
			id: row.id,
			employee_id: row.employee_id,
			entity_id: row.entity_id,
			employee_number: row.employee_number,
			from: row.effective_range.from,
			to: row.effective_range.to == null ? null : row.effective_range.to,
			terms: (row.terms ?? []).map(jsonObject),
			parameters: (row.parameters ?? []).map(jsonObject)
		})),
		patterns: held.shift_pattern.rows
	};
	return known;
});

const requireLookup = <V>(
	map: ReadonlyMap<string, V>,
	key: string,
	message: string
): Effect.Effect<V, WorkbookImportError> => {
	const value = map.get(key);
	return value === undefined
		? Effect.fail(new WorkbookImportError({ message, detail: [] }))
		: Effect.succeed(value);
};

/** One write of the import. A held batch stops it; re-uploading the file resumes after what landed. */
const write = Effect.fnUntraced(function* (
	ctx: Ctx,
	callable: Callable,
	input: readonly JsonObject[]
) {
	const acts: Readonly<Record<string, Json>> = { [callable]: [...input] };
	const outcome = yield* ctx.act(acts);
	if (outcome.kind !== 'committed') {
		notify_outcome(ctx, outcome);
		return yield* Effect.fail(
			new WorkbookImportError({
				message: `${callable} is waiting. Upload the file again once it is resolved: rows already written are skipped.`,
				detail: []
			})
		);
	}
	return outcome.records;
});
const submit = Effect.fnUntraced(function* (ctx: Ctx, plan: DataRequestPlan) {
	for (const group of batches(plan.entities)) yield* write(ctx, 'entity.create', group);
	const { entity } = yield* ctx.query({ entity: { fields: ['name'], limit: 10000 } });
	const entityIds = new Map(entity.rows.map((row) => [row.name.trim().toLowerCase(), row.id]));
	// the sheet states one pay schedule a company: its only pay group, made here when it has none. A company with
	// several groups keeps them; HR edits those in the app
	const { pay_group } = yield* ctx.query({
		pay_group: { fields: ['entity_id', 'revision'], limit: 10000 }
	});
	for (const row of plan.entitySchedules) {
		const target = yield* requireLookup(
			entityIds,
			row.name.trim().toLowerCase(),
			`Could not resolve company "${row.name}" for its pay schedule.`
		);
		const payment_schedule = { ...row.payment_schedule, pay_cutoff_day: row.pay_cutoff_day };
		const groups = pay_group.rows.filter((group) => group.entity_id === target);
		const [onlyGroup] = groups;
		if (onlyGroup === undefined)
			yield* write(ctx, 'pay_group.create', [
				{ name: 'Payroll', payment_schedule, entity_id: target }
			]);
		else if (groups.length === 1)
			yield* write(ctx, 'pay_group.update', [
				{ target: { id: onlyGroup.id, revision: onlyGroup.revision }, set: { payment_schedule } }
			]);
	}
	for (const group of batches(plan.changes)) {
		const resolved = yield* Effect.forEach(group, ({ company, row }) =>
			requireLookup(
				entityIds,
				company,
				`Could not resolve company "${company}" for dated entity change.`
			).pipe(Effect.map((entity_id): JsonObject => ({ ...row, entity_id })))
		);
		yield* write(ctx, 'entity_change.create', resolved);
	}

	for (const group of batches(plan.profiles)) yield* write(ctx, 'employee_profile.create', group);
	const { employee_profile: updated } = yield* ctx.query({
		employee_profile: {
			where: {
				id: { in: plan.profileUpdates.map((row) => idOf('employee_profile', row.target)) }
			},
			fields: ['revision'],
			limit: 10000
		}
	});
	const profileRevisions = new Map(updated.rows.map((row) => [String(row.id), row.revision]));
	for (const group of batches(plan.profileUpdates)) {
		const resolved = yield* Effect.forEach(group, ({ target, set }) =>
			requireLookup(
				profileRevisions,
				target,
				`Could not resolve revision for employee profile "${target}".`
			).pipe(Effect.map((revision): JsonObject => ({ target: { id: target, revision }, set })))
		);
		yield* write(ctx, 'employee_profile.update', resolved);
	}
	const { employee_profile, employment } = yield* ctx.query({
		employee_profile: { fields: ['source_reference'], limit: 10000 },
		employment: { fields: ['employee_id', 'employee_number'], limit: 10000 }
	});
	const people = new Map(
		employee_profile.rows.flatMap((row) =>
			row.source_reference == null ? [] : [[row.source_reference, row.id] as const]
		)
	);
	for (const row of employment.rows) people.set(row.employee_number, row.employee_id);
	// a hire is one write: the stint with its terms and statutory parameters
	for (const group of batches(plan.employments)) {
		const resolved = yield* Effect.forEach(group, ({ company, number, row }) =>
			Effect.all([
				requireLookup(
					entityIds,
					company,
					`Could not resolve company "${company}" for employee "${number}".`
				),
				requireLookup(people, number, `Could not resolve employee profile for "${number}".`)
			]).pipe(
				Effect.map(([entity_id, employee_id]): JsonObject => ({ ...row, entity_id, employee_id }))
			)
		);
		yield* write(ctx, 'employment.create', resolved);
	}
	for (const group of batches(plan.terms))
		yield* write(
			ctx,
			'contract_terms.create',
			group.map(({ employment: employment_id, row }) => ({ ...row, employment_id }))
		);
	for (const group of batches(plan.parameters))
		yield* write(
			ctx,
			'statutory_parameters.create',
			group.map(({ employment: employment_id, row }) => ({ ...row, employment_id }))
		);
	return { imported: plan.count, overwritten: [], warnings: plan.warnings };
});

/** One file, one click: the workbook's Entity, Employment Profile and Employment Contract sheets, in that order. */
export const importDataRequest = (ctx: Ctx) =>
	runWorkbookImportSteps<DataRequestPlan>(ctx, {
		recordLabel: ctx.t('data_request.records'),
		buildPayload: (grids) =>
			Effect.gen(function* () {
				const known = yield* readKnown(ctx, grids);
				return yield* Effect.try({
					try: () => planDataRequest(grids, known),
					catch: workbookImportError
				});
			}).pipe(Effect.mapError(workbookImportError)),
		submit: (plan) => submit(ctx, plan).pipe(Effect.mapError(workbookImportError))
	});
