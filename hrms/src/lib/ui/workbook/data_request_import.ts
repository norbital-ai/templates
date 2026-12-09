import { Effect } from 'effect';
import { new_id, type Callable } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { notify_outcome } from '@norbital-ai/ui';
import { lawsOf } from '../../../data/model/jurisdiction/service/law.js';
import { jsonObject, type Json, type JsonObject } from '../../foundation.js';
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

/** What the import is planned and written against: the law's facts, and the ids and revisions its writes target. */
type Held = {
	readonly known: DataRequestKnown;
	/** Pay groups by company, with the revision an update targets. */
	readonly payGroups: readonly {
		readonly id: string;
		readonly entity_id: string;
		readonly revision: number;
	}[];
	readonly profileRevisions: ReadonlyMap<string, number>;
};

const readHeld = Effect.fnUntraced(function* (ctx: Ctx, grids: WorkbookGrids) {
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
		pay_group: { fields: ['entity_id', 'revision'], limit: 10000 },
		employee_profile: {
			fields: [
				'revision',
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
	// a record left unread would be planned as new and written twice
	const unread = Object.entries(held).flatMap(([model, answer]) =>
		answer.next === null ? [] : [model]
	);
	if (unread.length > 0)
		return yield* Effect.fail(
			new WorkbookImportError({
				message: `Too many records to check this file against (${unread.join(', ')}). Nothing was imported.`,
				detail: []
			})
		);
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
	return {
		known,
		payGroups: held.pay_group.rows.map((row) => ({
			id: row.id,
			entity_id: row.entity_id,
			revision: row.revision
		})),
		profileRevisions: new Map(held.employee_profile.rows.map((row) => [row.id, row.revision]))
	} satisfies Held;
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

/**
 * The whole file as one act map, in dependency order: the new companies, their pay groups and dated changes, the new
 * and changed people, their stints with terms and statutory parameters, then dated rows added to stints already held.
 * A row created here is named by an id minted for it, so the file lands whole or not at all.
 */
export const planDataRequestActs = Effect.fnUntraced(function* (held: Held, plan: DataRequestPlan) {
	const key = (name: string) => name.trim().toLowerCase();
	const acts: Record<string, Json[]> = {};
	const add = (callable: Callable, rows: readonly Json[]) => {
		if (rows.length > 0) (acts[callable] ??= []).push(...rows);
	};
	const created = plan.entities.map((row) => ({ row, id: new_id('entity') }));
	const entityIds = new Map<string, string>([
		...held.known.entities.map((row) => [key(row.name), row.id] as const),
		...created.map(({ row, id }) => [key(String(row.name)), id] as const)
	]);
	add(
		'entity.create',
		created.map(({ row, id }) => ({ ...row, id }))
	);
	// the sheet states one pay schedule a company: its only pay group, made here when it has none. A company with
	// several groups keeps them; HR edits those in the app
	for (const row of plan.entitySchedules) {
		const target = yield* requireLookup(
			entityIds,
			key(row.name),
			`Could not resolve company "${row.name}" for its pay schedule.`
		);
		const payment_schedule = { ...row.payment_schedule, pay_cutoff_day: row.pay_cutoff_day };
		const groups = held.payGroups.filter((group) => group.entity_id === target);
		const [onlyGroup] = groups;
		if (onlyGroup === undefined)
			add('pay_group.create', [{ name: 'Payroll', payment_schedule, entity_id: target }]);
		else if (groups.length === 1)
			add('pay_group.update', [
				{ target: { id: onlyGroup.id, revision: onlyGroup.revision }, set: { payment_schedule } }
			]);
	}
	add(
		'entity_change.create',
		yield* Effect.forEach(plan.changes, ({ company, row }) =>
			requireLookup(
				entityIds,
				company,
				`Could not resolve company "${company}" for dated entity change.`
			).pipe(Effect.map((entity_id): JsonObject => ({ ...row, entity_id })))
		)
	);
	const profiles = plan.profiles.map((row) => ({ row, id: new_id('employee_profile') }));
	add(
		'employee_profile.create',
		profiles.map(({ row, id }) => ({ ...row, id }))
	);
	add(
		'employee_profile.update',
		yield* Effect.forEach(plan.profileUpdates, ({ target, set }) =>
			requireLookup(
				held.profileRevisions,
				target,
				`Could not resolve revision for employee profile "${target}".`
			).pipe(Effect.map((revision): JsonObject => ({ target: { id: target, revision }, set })))
		)
	);
	// a person by their number: the profile that references it, the stint that carries it, or the profile made here
	const people = new Map<string, string>([
		...held.known.profiles.flatMap((row) =>
			row.source_reference == null ? [] : [[row.source_reference, row.id] as const]
		),
		...held.known.stints.map((row) => [row.employee_number, row.employee_id] as const),
		...profiles.flatMap(({ row, id }) =>
			typeof row.source_reference === 'string' ? [[row.source_reference, id] as const] : []
		)
	]);
	// a hire is one write: the stint with its terms and statutory parameters
	add(
		'employment.create',
		yield* Effect.forEach(plan.employments, ({ company, number, row }) =>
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
		)
	);
	add(
		'contract_terms.create',
		plan.terms.map(({ employment: employment_id, row }) => ({ ...row, employment_id }))
	);
	add(
		'statutory_parameters.create',
		plan.parameters.map(({ employment: employment_id, row }) => ({ ...row, employment_id }))
	);
	return acts;
});

const submit = Effect.fnUntraced(function* (
	ctx: Ctx,
	{ held, plan }: { readonly held: Held; readonly plan: DataRequestPlan }
) {
	const outcome = yield* ctx.act(yield* planDataRequestActs(held, plan));
	if (outcome.kind !== 'committed') {
		notify_outcome(ctx, outcome);
		return { skipped: true } as const;
	}
	return { imported: plan.count, overwritten: [], warnings: plan.warnings };
});

/** One file, one click: the workbook's Entity, Employment Profile and Employment Contract sheets, in that order. */
export const importDataRequest = (ctx: Ctx) =>
	runWorkbookImportSteps<{ readonly held: Held; readonly plan: DataRequestPlan }>(ctx, {
		recordLabel: ctx.t('data_request.records'),
		buildPayload: (grids) =>
			Effect.gen(function* () {
				const held = yield* readHeld(ctx, grids);
				const plan = yield* Effect.try({
					try: () => planDataRequest(grids, held.known),
					catch: workbookImportError
				});
				return { held, plan };
			}).pipe(Effect.mapError(workbookImportError)),
		submit: (payload) => submit(ctx, payload).pipe(Effect.mapError(workbookImportError))
	});
