import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	JobResult,
	TestWorkspace,
	type Caller,
	type Kit,
	type TestOptions,
	type TestPorts
} from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Predicate, Schema } from 'effect';
import {
	PlainDate,
	input_schema,
	type Id,
	type Kind,
	type ModelName,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase
} from '@norbital-ai/fuselage';
import type { EngineManifest } from '@norbital-ai/fuselage/engine';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import {
	accountsOf,
	type Accounts
} from '../src/data/model/employee_profile/employee_balance/service/core.ts';
import { JsonObject } from '../src/lib/contracts.ts';
import { isJsonObject } from '../src/lib/foundation.ts';
import { idOf, type Reader } from '../src/lib/reads.ts';
import { inForce } from '../src/lib/dated.ts';
import { lawsOf, type Law } from '../src/data/model/jurisdiction/service/law.ts';
import { verify } from './integrity_oracle.ts';

/** One scoped real workspace over this template's source, seeded by the rows a test writes. */
export const workspace = <P extends TestPorts = never>(
	options: Omit<
		Extract<TestOptions<P>, { artifact?: never }>,
		'root' | 'manifest' | 'guest' | 'transforms'
	> = {}
) =>
	TestWorkspace.layer({
		root: process.cwd(),
		...options,
		...(typeof options.seed !== 'object'
			? {}
			: {
					seed: {
						// the template's own teams: a seeded member's `team` and a flow's approvers are these rows
						sys_team: rowsOf(join(process.cwd(), 'seed/public/sys_team.json')),
						...options.seed,
						// a seeded person carries the number the database would have counted
						...(options.seed.employee_profile === undefined
							? {}
							: {
									employee_profile: options.seed.employee_profile.map((row, index) => ({
										number: `HR-${String(index + 1).padStart(4, '0')}`,
										...row
									}))
								})
					}
				})
	});

const OPTIONS = new Set([
	'where',
	'fields',
	'order_by',
	'limit',
	'search',
	'aggregate',
	'output',
	'after',
	'as_of'
]);
/**
 * The request's answer as the running manifest shapes it: each root a page of rows, each field by its kind's own codec, a
 * ref layer in place of its key (the row or `null`) and a many-layer as its rows. Only a value this schema admits takes the
 * request's static answer type.
 */
const answer = <R extends ReadRequestBase>(m: EngineManifest, request: R) => {
	const value = (kind: Kind) => Schema.NullOr(Schema.toType(input_schema(kind)));
	const instant = Schema.toType(input_schema({ kind: 'instant' }));
	const system: Record<string, Schema.Top> = {
		revision: Schema.Int,
		created_at: instant,
		updated_at: instant,
		created_by: Schema.NullOr(Schema.String),
		updated_by: Schema.NullOr(Schema.String)
	};
	const row = (model: string, node: unknown): Schema.Top => {
		const layer = Predicate.isObject(node) ? node : {};
		const named = Array.isArray(layer['fields']) ? new Set(layer['fields'].map(String)) : undefined;
		const columns: Record<string, Schema.Top> = { id: Schema.String };
		const own: [string, Schema.Top][] = [
			...Object.entries(system),
			...Object.entries(m.models[model]?.fields ?? {}).map(([name, kind]): [string, Schema.Top] => [
				name,
				value(kind)
			]),
			...Object.entries(m.relationships).flatMap(([key, spec]): [string, Schema.Top][] =>
				key.startsWith(`${model}.`) && typeof spec.to === 'string'
					? [
							[
								key.slice(model.length + 1),
								spec.optional === true ? Schema.NullOr(Schema.String) : Schema.String
							]
						]
					: []
			)
		];
		for (const [name, value] of own)
			if (named === undefined || named.has(name))
				columns[name] = named === undefined ? Schema.optionalKey(value) : value;
		for (const [relation, child] of Object.entries(layer)) {
			if (OPTIONS.has(relation)) continue;
			const ref = m.relationships[`${model}.${relation}`];
			if (typeof ref?.to === 'string') {
				columns[relation] =
					ref.optional === true ? Schema.NullOr(row(ref.to, child)) : row(ref.to, child);
				continue;
			}
			const many = Object.entries(m.relationships).find(
				([key, spec]) => spec.to === model && spec.inverse === relation && key.includes('.')
			);
			if (many === undefined) throw new Error(`${model}.${relation}: no relation`);
			columns[relation] = Schema.Array(row(many[0].slice(0, many[0].indexOf('.')), child));
		}
		return Schema.StructWithRest(Schema.Struct(columns), [
			Schema.Record(Schema.String, Schema.Unknown)
		]);
	};
	const root = (model: string, node: unknown): Schema.Top =>
		Predicate.isObject(node) && 'aggregate' in node
			? Schema.Record(Schema.String, Schema.Unknown)
			: Schema.Struct({
					rows: Schema.Array(row(model, node)),
					next: Schema.optionalKey(Schema.NullOr(Schema.String)),
					total: Schema.optionalKey(Schema.Number)
				});
	const whole = Schema.Struct(
		Object.fromEntries(Object.entries(request).map(([name, node]) => [name, root(name, node)]))
	);
	return Schema.declare<ReadAnswer<R>>((input): input is ReadAnswer<R> => Schema.is(whole)(input));
};
/** A write callback's stored read (`t.stored_query`), answered as the request's typed tree. */
export const storedQuery = <const R extends ReadRequestBase>(t: Kit, request: ReadRequest<R>) =>
	t
		.stored_query(request)
		.pipe(Effect.flatMap(Schema.decodeUnknownEffect(answer<R>(t.manifest, request))));
/** A caller's read (`caller.query`), answered as the request's typed tree. */
export const query = <const R extends ReadRequestBase>(
	t: Kit,
	caller: Caller,
	request: ReadRequest<R>
) =>
	caller
		.query(request)
		.pipe(Effect.flatMap(Schema.decodeUnknownEffect(answer<R>(t.manifest, request))));
/** `t.stored_query` as the source's `Reader`: what library reads take in a test. */
export const storedReader =
	(t: Kit): Reader =>
	<const R extends ReadRequestBase>(request: ReadRequest<R>) =>
		t
			.stored_query(request)
			.pipe(
				Effect.flatMap((found) =>
					Schema.decodeUnknownEffect(answer<R>(t.manifest, request))(found).pipe(Effect.orDie)
				)
			);
/** A stored row as a write targets it: its id at its current revision. */
export const current = <C extends ModelName>(t: Kit, model: C, id: Id<C>) =>
	t.db
		.value(Schema.Int, { text: `SELECT revision FROM ${model} WHERE id = $1`, params: [id] })
		.pipe(Effect.map((revision) => ({ id, revision })));
/** The refusal a write fails with: its catalogue `key`, `values` and rendered `message`; anything else fails the test. */
export const refusal = <A, E>(write: Effect.Effect<A, E>) =>
	Effect.flip(write).pipe(
		Effect.map((error) => {
			if (!(error instanceof ActRefused)) throw new Error(`Not a refusal: ${String(error)}`);
			return error;
		})
	);
/** The catalogue key a refused write names; another failure answers its tag. */
export const keyOf = (failure: { readonly _tag: string; readonly key?: string | undefined }) =>
	failure.key ?? failure._tag;

/** A plain object: not an array, not null. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
/** A figure to the nearest cent, as a test works one out by hand. */
export const nearestCent = (value: number) => Math.round(value * 100) / 100;

export const uuid = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
export const ENTITY = idOf('entity', uuid(1));
export const PAY_GROUP = uuid(8);
/** The pack's one stint, its first terms row and its first parameters row. */
export const EMPLOYMENT = uuid(6),
	TERMS = uuid(14),
	PARAMETERS = uuid(15);
export const WORK = uuid(11),
	REST = uuid(12),
	OFF = uuid(13);
const rowsOf = (path: string): readonly JsonObject[] =>
	Schema.decodeUnknownSync(Schema.Array(JsonObject))(JSON.parse(readFileSync(path, 'utf8')));
/**
 * A jurisdiction's seeded law: its row and its dated changes, oldest first. The test pack (`seed/test`) comes before the
 * public seed: `ZZ` is its one small neutral law, for a test that asserts no figure, duty or rule of a real one.
 */
export const seedLaw = (code: string) => {
	const test = join(process.cwd(), 'seed/test/jurisdiction', code);
	const root = existsSync(test) ? test : join(process.cwd(), 'seed/public/jurisdiction', code);
	return {
		jurisdiction: rowsOf(join(root, 'jurisdiction.json')),
		jurisdiction_change: rowsOf(join(root, 'jurisdiction_change.json'))
	};
};
/** Every seeded jurisdiction's code. */
export const seededLaws = (): readonly string[] =>
	readdirSync(join(process.cwd(), 'seed/public/jurisdiction'));
/** The seeded law of a jurisdiction as it stands on a day. */
export const lawAt = (code: string, day: string): Law => {
	const law = lawsOf(seedLaw(code))(code, day);
	if (law === undefined) throw new Error(`No ${code} law on ${day}`);
	return law;
};
/**
 * A pack whose law holds these values from its first day on: the patch goes on the first change, and a later change
 * that set the same field no longer does. `null` takes a row or a field away.
 */
export const lawWith = <P extends { readonly [model: string]: readonly JsonObject[] }>(
	seed: P,
	patch: JsonObject
): P => {
	const [first, ...later] = (seed.jurisdiction_change ?? []).toSorted((a, b) =>
		String(a.effective_from).localeCompare(String(b.effective_from))
	);
	if (first === undefined) throw new Error('The pack holds no law');
	const lawOf = (row: JsonObject) => (isJsonObject(row.law) ? row.law : {});
	const base = inForce(
		[
			{ id: 'a', effective_from: '1', patch: lawOf(first) },
			{ id: 'b', effective_from: '2', patch }
		],
		'2',
		// the patch states each field whole, a lookup included
		3
	).state;
	const without = (law: JsonObject, named: JsonObject, depth: number): JsonObject =>
		Object.fromEntries(
			Object.entries(law).flatMap(([key, value]): [string, JsonObject[string]][] => {
				const over = named[key];
				if (over === undefined) return [[key, value]];
				if (depth === 1 || !isJsonObject(over) || !isJsonObject(value)) return [];
				const rest = without(value, over, depth - 1);
				return Object.keys(rest).length === 0 ? [] : [[key, rest]];
			})
		);
	return {
		...seed,
		jurisdiction_change: [
			{ ...first, law: base },
			...later.map((row) => ({ ...row, law: without(lawOf(row), patch, 3) }))
		]
	};
};
type Day = {
	readonly date: string;
	readonly shift: string;
	readonly hours: number;
	readonly overtime?: number;
};
type Holiday = { readonly date: string; readonly kind: string };
/** One jurisdiction's seeded law (`seedLaw`) plus one employee, one roster and the holidays of a month. */
export const pack = (
	code: string,
	zone: string,
	terms: JsonObject,
	extension: JsonObject,
	days: readonly Day[],
	holidays: readonly Holiday[]
): { readonly [model: string]: readonly JsonObject[] } => {
	// ordinary hours are terms (B2): a test contract states its own, or works the ordinary week
	terms = {
		normal_hours_per_day: 8,
		normal_hours_per_week: 40,
		normal_days_per_week: 5,
		...terms
	};
	const { events, work_region, family, nationality, birth_city, passport_number, ...statutory } =
		extension;
	// what the law is told of the person is its own dated family; the rest is what was agreed
	const {
		residency_status,
		work_authorisation_category,
		work_authorisation_expires_on,
		...agreed
	}: JsonObject = { ...terms, ...(work_region === undefined ? {} : { work_region }) };
	const told = Object.fromEntries(
		Object.entries({
			residency_status,
			work_authorisation_category,
			work_authorisation_expires_on
		}).filter(([, value]) => value !== undefined)
	);
	const instant = (date: string, hours: number) =>
		new Date(Date.parse(`${date}T00:00:00.000Z`) + hours * 3_600_000).toISOString();
	const shift = (id: string, name: string, variant: JsonObject) => ({
		id,
		entity_id: ENTITY,
		code: name,
		name,
		effective_range: { from: '2025-01-01', to: null },
		variant
	});
	return {
		...seedLaw(code),
		entity: [
			{
				id: ENTITY,
				code: 'E1',
				name: 'Entity',
				settings_code: code,
				time_zone: zone
			}
		],
		// the company's one payroll: its schedule lives on the pay group
		pay_group: [
			{
				id: PAY_GROUP,
				entity_id: ENTITY,
				name: 'Monthly',
				payment_schedule: {
					frequency: 'MONTHLY',
					business_day: 'PREVIOUS',
					non_working_weekdays: [0, 6],
					short_month: 'LAST_DAY',
					pay_cutoff_day: 1,
					pay_days: [25]
				}
			}
		],
		// the company's dated values: none set, so the defaults hold from its first day
		entity_change: [{ id: uuid(2), entity_id: ENTITY, effective_from: '2025-01-01' }],
		// the Employee team: its parent team, the Production Manager's, decides the worker's requests
		sys_user: [
			{ id: uuid(3), name: 'Worker', email: 'worker@example.test', kind: 'staff', team: 'employee' }
		],
		employee_profile: [
			{
				id: uuid(4),
				user_id: uuid(3),
				name: 'Worker',
				date_of_birth: '1990-01-01',
				gender: 'MALE',
				...(birth_city === undefined ? {} : { birth_city }),
				bank: {
					bank_name: 'Bank',
					bank_code: '001',
					bank_account_number: '1',
					bank_account_name: 'Worker'
				}
			}
		],
		employee_balance: [{ id: uuid(5), employee_id: uuid(4), account: {} }],
		// one stint since 2025, its agreed terms and what the law is told of the person both from its first day
		employment: [
			{
				id: EMPLOYMENT,
				employee_id: uuid(4),
				entity_id: ENTITY,
				employee_number: 'W1',
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01',
				...(events === undefined ? {} : { events })
			}
		],
		contract_terms: [
			{
				id: TERMS,
				employment_id: EMPLOYMENT,
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: PAY_GROUP,
				...agreed
			}
		],
		statutory_parameters: [
			{
				id: PARAMETERS,
				employment_id: EMPLOYMENT,
				effective_from: '2025-01-01',
				parameters: {
					marital_status: 'SINGLE',
					...told,
					...(nationality === undefined ? {} : { nationality }),
					...(passport_number === undefined ? {} : { passport_number }),
					...statutory
				}
			}
		],
		dependant: (Array.isArray(family) ? family : []).map((member, index) => ({
			id: uuid(40 + index),
			employee_id: uuid(4),
			...(isJsonObject(member) ? member : {})
		})),
		shift_definition: [
			shift(WORK, 'DAY', {
				day_type: 'WORK',
				start_time: '08:00',
				end_time: '16:00',
				ends_next_day: false,
				breaks: []
			}),
			shift(REST, 'REST', { day_type: 'REST', ends_next_day: false, breaks: [] }),
			shift(OFF, 'OFF', { day_type: 'OFF', ends_next_day: false, breaks: [] })
		],
		holiday: holidays.map((holiday, index) => ({
			id: uuid(20 + index),
			entity_id: ENTITY,
			date: holiday.date,
			name: holiday.kind,
			kind: holiday.kind,
			given_to: 'EVERYONE',
			published_at: '2025-12-01T00:00:00.000Z'
		})),
		roster_entry: days.map((day, index) => ({
			id: uuid(100 + index),
			employment_id: EMPLOYMENT,
			work_date: day.date,
			shift_definition_id: day.shift,
			actual_worked_intervals:
				day.hours === 0 ? [] : [{ start: instant(day.date, 0), end: instant(day.date, day.hours) }],
			planned_overtime_intervals:
				day.shift === WORK && day.overtime === undefined
					? null
					: day.hours === 0
						? null
						: [
								{
									start: instant(day.date, day.hours - (day.overtime ?? day.hours)),
									end: instant(day.date, day.hours)
								}
							],
			findings: []
		}))
	};
};

type Seed = ReturnType<typeof pack>;
/** What a Malaysian test contract agrees, as a write takes it: a monthly rate for the ordinary week, paid to the bank. */
export const agreedTerms = (amount: number, statutory_work_category = 'NON_MANUAL') => ({
	rate: { amount, unit: 'MONTHLY' as const },
	normal_hours_per_day: 8,
	normal_hours_per_week: 40,
	normal_days_per_week: 5,
	statutory_work_category,
	work_classification: 'EA_COVERED',
	wage_payment_method: 'BANK' as const,
	allowances: {}
});
/** Those terms as `pack` takes them: with what the law is told of the person, a citizen. */
export const packTerms = (amount: number, statutory_work_category?: string) => ({
	...agreedTerms(amount, statutory_work_category),
	residency_status: 'CITIZEN'
});
/** A pack's statutory parameters with these set on every row, beside what each row already tells; `more` are row fields. */
export const withParameters = (
	seed: Seed,
	set: JsonObject,
	more: JsonObject = {}
): readonly JsonObject[] =>
	(seed.statutory_parameters ?? []).map((row) => ({
		...row,
		...more,
		parameters: { ...(isJsonObject(row.parameters) ? row.parameters : {}), ...set }
	}));
/** A model's rows and one more, like its first but for `row`. */
const like = (seed: Seed, model: string, row: JsonObject): readonly JsonObject[] => [
	...(seed[model] ?? []),
	{ ...(seed[model]?.[0] ?? {}), ...row }
];
/**
 * A second person in the pack's company and payroll, on the same terms: login `uuid(903)`, profile `uuid(904)`, balance
 * `uuid(905)`, stint `uuid(906)` numbered W2, its terms `uuid(914)` and parameters `uuid(915)`; on the same roster, its
 * days from `uuid(5000)`, when `rostered`.
 */
export const withSecond = (seed: Seed, rostered = false): Seed => {
	const stint = uuid(906);
	return {
		...seed,
		sys_user: [
			...(seed.sys_user ?? []),
			{ id: uuid(903), name: 'Second', email: 'second@example.test', kind: 'staff' }
		],
		employee_profile: like(seed, 'employee_profile', {
			id: uuid(904),
			user_id: uuid(903),
			name: 'Second'
		}),
		employee_balance: [
			...(seed.employee_balance ?? []),
			{ id: uuid(905), employee_id: uuid(904), account: {} }
		],
		employment: like(seed, 'employment', {
			id: stint,
			employee_id: uuid(904),
			employee_number: 'W2'
		}),
		contract_terms: like(seed, 'contract_terms', { id: uuid(914), employment_id: stint }),
		statutory_parameters: like(seed, 'statutory_parameters', {
			id: uuid(915),
			employment_id: stint
		}),
		...(rostered
			? {
					roster_entry: [
						...(seed.roster_entry ?? []),
						...(seed.roster_entry ?? []).map((row, index) => ({
							...row,
							id: uuid(5000 + index),
							employment_id: stint
						}))
					]
				}
			: {})
	};
};
/**
 * The employee team's manager, Lead (`uuid(40)`, on Production Manager), with a stint in the pack's company: a manager
 * decides only for staff of a company they work in. The stint has no terms, so no run pays it.
 */
export const withLead = (seed: Seed): Seed => ({
	...seed,
	sys_user: [
		...(seed.sys_user ?? []),
		{
			id: uuid(40),
			name: 'Lead',
			email: 'lead@example.test',
			kind: 'staff',
			team: 'production_manager'
		}
	],
	employee_profile: [
		...(seed.employee_profile ?? []),
		{ id: uuid(4000), user_id: uuid(40), name: 'Lead' }
	],
	employment: [
		...(seed.employment ?? []),
		{
			id: uuid(4001),
			employee_id: uuid(4000),
			entity_id: ENTITY,
			employee_number: 'LEAD',
			effective_range: { from: '2025-01-01', to: null }
		}
	]
});
/** A sister company `uuid(900)`, its dated values `uuid(902)` and its own payroll `uuid(908)`, each like the pack's. */
export const withSister = (seed: Seed): Seed => ({
	...seed,
	entity: like(seed, 'entity', { id: uuid(900), code: 'E2', name: 'Sister' }),
	entity_change: like(seed, 'entity_change', { id: uuid(902), entity_id: uuid(900) }),
	pay_group: like(seed, 'pay_group', { id: uuid(908), entity_id: uuid(900) })
});
/** The pack's stint over these days, its first terms and parameters on its first day. */
export const stintOver = (seed: Seed, from: string, to: string | null = null): Seed => ({
	...seed,
	employment: (seed.employment ?? []).map((row) => ({ ...row, effective_range: { from, to } })),
	contract_terms: (seed.contract_terms ?? []).map((row) => ({ ...row, effective_from: from })),
	statutory_parameters: (seed.statutory_parameters ?? []).map((row) => ({
		...row,
		effective_from: from
	}))
});
/** A stint as stored now (the pack's, unless named): a write's target at its current revision. */
export const stintOf = (t: Kit, id: Id<'employment'> = idOf('employment', EMPLOYMENT)) =>
	storedQuery(t, { employment: { where: { id: { eq: id } }, limit: 1 } }).pipe(
		Effect.map(({ employment }) => {
			const [held] = employment.rows;
			if (held === undefined) throw new Error('No such stint');
			return held;
		})
	);
/** A stint's last day is `to`, or none again: the one write an exit, its move and its withdrawal are. */
export const endStint = (t: Kit, to: string | null, reason?: string, id?: Id<'employment'>) =>
	Effect.gen(function* () {
		const held = yield* stintOf(t, id);
		return yield* (yield* t.as(t.admin)).act({
			'employment.update': [
				{
					target: held,
					set: {
						effective_range: {
							from: held.effective_range.from,
							to: to === null ? null : PlainDate.unsafe(to)
						},
						...(reason === undefined ? {} : { reason })
					}
				}
			]
		});
	});

/** A leave request carries `days`; the model stores them as owned child slots. */
export const leaveCreate = <
	T extends { readonly days: readonly { readonly date: string; readonly part: 'AM' | 'PM' }[] }
>(
	row: T
) => {
	const { days, ...rest } = row;
	return {
		...rest,
		leave_catalog_entry_day: days.map((day) => ({
			incurred_on: PlainDate.unsafe(day.date),
			part: day.part
		}))
	};
};

/** The whole days as half-day slots. */
export const wholeDays = (...dates: readonly string[]) =>
	dates.flatMap((date) => [
		{ date, part: 'AM' as const },
		{ date, part: 'PM' as const }
	]);
/** One person's balance as stored, `account[family][code][period][measure]`: the first when `employee` is not named. */
export const accountsIn = (t: Kit, employee?: string) =>
	storedQuery(t, { employee_balance: { limit: 100 } }).pipe(
		Effect.map(({ employee_balance }) =>
			accountsOf(
				employee_balance.rows.find((row) => employee === undefined || row.employee_id === employee)
					?.account
			)
		)
	);
/** What a code holds of a measure, across its periods. */
export const measureOf = (accounts: Accounts, family: string, code: string, measure: string) =>
	Object.values(accounts[family]?.[code] ?? {}).reduce(
		(total, measures) => total + (measures[measure] ?? 0),
		0
	);
/** Every ledger row, as stored. */
export const ledgerRows = (t: Kit) =>
	storedQuery(t, { ledger_entry: { limit: 10000 } }).pipe(
		Effect.map(({ ledger_entry }) => ledger_entry.rows)
	);
const line = (key: string, value: number) =>
	Math.abs(value) < 1e-6 ? [] : [`${key} ${value.toFixed(6)}`];
/** A decimal field's exact text as a number; a missing value stays missing. */
export const decimalNumber = (value: string | null | undefined): number | null | undefined =>
	value == null ? value : Number(value);
/** What the ledger says every key holds, summed by hand. */
export const projection = (t: Kit) =>
	ledgerRows(t).pipe(
		Effect.map((rows) => {
			const sums = new Map<string, number>();
			for (const row of rows) {
				const key = [row.account, row.code, row.period, row.measure].join('/');
				const amount = decimalNumber(row.amount) ?? 0;
				sums.set(key, (sums.get(key) ?? 0) + (row.operation === 'DEDUCT' ? -amount : amount));
			}
			return [...sums].flatMap(([key, value]) => line(key, value)).toSorted();
		})
	);
/** A balance's figures, in the lines `projection` answers. */
export const flat = (accounts: Accounts) =>
	Object.entries(accounts)
		.flatMap(([family, codes]) =>
			Object.entries(codes).flatMap(([code, periods]) =>
				Object.entries(periods).flatMap(([period, measures]) =>
					Object.entries(measures).flatMap(([measure, value]) =>
						line([family, code, period, measure].join('/'), value)
					)
				)
			)
		)
		.toSorted();
const held = <Row>(rows: readonly Row[]) => {
	const [row] = rows;
	if (row === undefined) throw new Error('No sealed entry');
	return row;
};
/** The one leave entry a run has sealed. */
export const sealedLeave = (t: Kit) =>
	storedQuery(t, {
		leave_catalog_entry: { where: { payroll_run_id: { is_null: false } }, limit: 1 }
	}).pipe(Effect.map(({ leave_catalog_entry }) => held(leave_catalog_entry.rows).id));
/** The open stint's dated life events are now these, the way HR records them: on the stint, which triggers sync. */
export const recordEvents = (t: Kit, events: readonly JsonObject[], by = t.admin) =>
	Effect.gen(function* () {
		const admin = yield* t.as(by);
		const { employment } = yield* storedQuery(t, { employment: { limit: 100 } });
		const held = employment.rows.find((row) => row.effective_range.to === null);
		if (held === undefined) throw new Error('No open stint');
		yield* admin.act({
			'employment.update': [
				{
					target: held,
					set: {
						events: events.map((event) => ({
							...event,
							kind: String(event.kind ?? ''),
							on: PlainDate.unsafe(String(event.on ?? '')),
							...(event.opened_on == null
								? {}
								: { opened_on: PlainDate.unsafe(String(event.opened_on)) }),
							...(event.ended_on == null
								? {}
								: { ended_on: PlainDate.unsafe(String(event.ended_on)) })
						}))
					}
				}
			]
		});
		return held.id;
	});
/** Runs the `ledger` automation for everyone, and whatever it schedules. */
export const syncAll = (t: Kit) =>
	t.as(t.admin).pipe(
		Effect.andThen((admin) => admin.run('ledger', {}, JobResult)),
		Effect.andThen(t.run_due())
	);
/** No queued work failed and the ledger holds no hard finding: only the watch for a balance below zero may remain. */
export const ledgerWhole = (t: Kit) =>
	Effect.gen(function* () {
		assert.deepEqual((yield* t.run_due()).failed, []);
		assert.deepEqual(
			(yield* verify(storedReader(t), t.clock.now().slice(0, 10)))
				.filter((finding) => finding.invariant !== 'W1')
				.map((finding) => `${finding.invariant} ${finding.message}`),
			[]
		);
	});
