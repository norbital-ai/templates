// A company's records and its closed payslips in memory, and the few things that can happen to them. The payroll here is
// the real calculation (`workOut`); only the database and the automation around it are left out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ActInput } from '@norbital-ai/fuselage';
import { Result, Schema } from 'effect';
import { JsonObject } from '../../src/lib/contracts.ts';
import { ALWAYS } from '../../src/lib/dated.ts';
import { isJsonObject, jsonObject } from '../../src/lib/foundation.ts';
import { objectValue } from '../../src/lib/reads.ts';
import { lawsOf, type Law } from '../../src/data/model/jurisdiction/service/law.ts';
import type { InputModel } from '../../src/data/model/payroll_run/service/inputs.ts';
import { cycleOf, payDateOf } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { workOut } from '../../src/data/model/payroll_run/service/months.ts';
import {
	companiesOf,
	peopleOf as peopleRead,
	runOf as runRead,
	type CalculatedPayslip
} from '../../src/data/model/payroll_run/service/run_loader.ts';
import {
	RECOVERY,
	recoveryKey
} from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { OFF, REST, WORK, lawWith, ruleFixture, uuid } from '../kit.ts';

type Rows = Record<string, JsonObject[]>;
/** One row put in, put in place of the one with its id, or taken out. */
export type Edit =
	| { readonly model: string; readonly put: JsonObject }
	| { readonly model: string; readonly remove: string };
export type Act =
	| { readonly act: 'edit'; readonly what: string; readonly edits: readonly Edit[] }
	| {
			readonly act: 'draft';
			readonly id: string;
			readonly group: string;
			readonly period: string;
			/** Off cycle, on this day: the people whose closed months are put right, and the entries it pays. */
			readonly off?: {
				readonly on: string;
				readonly people: readonly string[];
				readonly entries: readonly string[];
			};
	  }
	| { readonly act: 'drop'; readonly id: string }
	| { readonly act: 'close'; readonly id: string }
	| { readonly act: 'reopen'; readonly id: string };

export interface World {
	/** Every record, as the workspace stores it. */
	readonly rows: Rows;
	/** The runs open now, in the order they were made. */
	readonly drafts: JsonObject[];
	/** What a run is worked out with: the calculation itself, or one with a fault put in. */
	readonly payroll: Payroll;
	/** The day it is; a life's every day has come. */
	today: string;
}
/** The companies' rows and their law as stored, before a run reads them as their shapes. */
export interface Stored {
	readonly law: (day: string) => Law | undefined;
	readonly data: Readonly<Record<string, readonly JsonObject[]>>;
	readonly today: string;
}
export type Payroll = (
	companies: Stored,
	people: Rows,
	run: JsonObject
) => readonly CalculatedPayslip[];

export const COMPANY = uuid(1);
export const SISTER = uuid(900);
/** The company's two pay groups, one with a cutoff inside the month, and the sister company's. */
export const GROUPS = [uuid(8), uuid(9), uuid(908)] as const;
export const people = (count: number) => Array.from({ length: count }, (_, n) => uuid(10_000 + n));
export const text = (value: unknown) => (typeof value === 'string' ? value : '');
export const rangeOf = (row: JsonObject) => {
	const range = objectValue(row.effective_range);
	return { from: text(range.from), to: typeof range.to === 'string' ? range.to : null };
};
export const addDays = (day: string, days: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const instant = (day: string, hours: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + hours * 3_600_000).toISOString();

const COMPANY_MODELS = [
	'entity',
	'entity_change',
	'pay_group',
	'payroll_run',
	'work_event',
	'shift_definition',
	'shift_pattern',
	'holiday'
];

/** A day after every other. */
export const EVERY_DAY = '9999-12-31';
/** The test law these lives are under. */
export const LAW = 'ZX';
/**
 * A law with everything that makes a month depend on another: a yearly ceiling, a tax on the year so far, a mean of three
 * months, a charge on what was handed over, a charge by age, and a yearly limit on claims. One more charge reads what the
 * others do not: the family, what the law is told of a person, and the days of an event.
 */
export const HARD_LAW = {
	conversions: { paid_holidays_on_approved_unpaid_leave: true },
	statutory_contribution_catalog: {
		FUND: {
			employee_amount:
				'return ctx.subtotals.ORDINARY_WAGES * (age_on(ctx.subject.employment.payroll.date_of_birth, ctx.run.salary_coverage.from) >= 35 ? 0.03 : ctx.lookup.rate);'
		},
		TAX: {
			employee_amount:
				"const so_far = (Object.hasOwn(ctx.balances.ytd, 'ORDINARY_WAGES') ? ctx.balances.ytd.ORDINARY_WAGES : 0);\nconst charged = (Object.hasOwn(ctx.balances.statutory_contribution, 'TAX.employee') ? ctx.balances.statutory_contribution['TAX.employee'] : 0);\nconst tax = (wages) => Math.max(0, wages - 5000) * 0.1 + Math.max(0, wages - 12000) * 0.1;\nreturn tax(so_far + ctx.subtotals.ORDINARY_WAGES) - charged;"
		},
		CEILING: {
			kind: 'CONTRIBUTION',
			depends_on: [],
			subtotal: 'NET',
			employer_cost_subtotal: 'NET',
			lookup: { rate: 0.1, yearly: 15000 },
			employee_amount:
				"const so_far = (Object.hasOwn(ctx.balances.ytd, 'ADDITIONAL_WAGES') ? ctx.balances.ytd.ADDITIONAL_WAGES : 0);\nconst left = Math.max(0, ctx.lookup.yearly - so_far);\nreturn Math.min(left, ctx.subtotals.ADDITIONAL_WAGES) * ctx.lookup.rate;",
			employer_amount: 'return 0;',
			balance_window: 'YEAR',
			description: 'A share of the first wages of the year.'
		},
		MEAN: {
			kind: 'CONTRIBUTION',
			depends_on: [],
			subtotal: 'NET',
			employer_cost_subtotal: 'NET',
			lookup: { rate: 0.03 },
			employee_amount:
				"const held = get(ctx.balances, 'month', {});\nconst now = String(ctx.run.pay_date).slice(0, 7);\nconst before = [1, 2].map((back) => String(add_months(now + '-01', -back)).slice(0, 7) + '.ORDINARY_WAGES').map((key) => (Object.hasOwn(held, key) ? held[key] : 0));\nreturn (sum([...before, ctx.subtotals.ORDINARY_WAGES]) / 3) * ctx.lookup.rate;",
			employer_amount: 'return 0;',
			balance_window: 'MONTH',
			description: 'A share of the mean of three months.'
		},
		HANDED_OVER: {
			kind: 'CONTRIBUTION',
			depends_on: [],
			assessed: 'PAID',
			subtotal: 'NET',
			employer_cost_subtotal: 'NET',
			lookup: { rate: 0.04 },
			employee_amount: 'return Math.max(0, ctx.subtotals.ORDINARY_WAGES) * ctx.lookup.rate;',
			employer_amount: 'return Math.max(0, ctx.subtotals.ORDINARY_WAGES);',
			balance_window: 'MONTH',
			description: 'A share of the wages handed over in the month.'
		},
		HOUSEHOLD: {
			kind: 'CONTRIBUTION',
			depends_on: [],
			subtotal: 'NET',
			employer_cost_subtotal: 'NET',
			lookup: { a_member: 10, married: 3, a_hot_day: 7 },
			employee_amount:
				"const own = ctx.subject.employment;\nconst kept = own.family.filter((one) => get(one, 'has_income', false) !== true);\nconst parts = kept.map((one) => get(one, 'disabled', false) === true ? 2 : 1);\nconst married = get(own.payroll, 'marital_status', 'SINGLE') === 'MARRIED';\nreturn sum(parts) * ctx.lookup.a_member + (married ? ctx.lookup.married : 0) + ctx.work_events.length * ctx.lookup.a_hot_day;",
			employer_amount: 'return 0;',
			balance_window: 'MONTH',
			description: 'A charge by household, and by the events of the month.'
		}
	},
	work_event_catalog: { HEAT: { description: 'A heat wave.' } },
	adhoc_catalog: {
		RECOVER: {
			lookup: {},
			subtotal: 'NET',
			direction: 'DEDUCT',
			party: 'EMPLOYEE',
			conversion: 'return ctx.entry.quantity;',
			description: 'Money taken back.'
		}
	}
} as const satisfies JsonObject;

const schedule = (pay_cutoff_day: number) => ({
	frequency: 'MONTHLY',
	business_day: 'PREVIOUS',
	non_working_weekdays: [0, 6],
	pay_cutoff_day,
	pay_days: [25]
});
/** Two companies under one law, their pay groups and shifts; nobody works there yet. */
export const world = (payroll: Payroll): World => {
	const shifts = (entity_id: string, offset: number) =>
		(
			[
				[
					WORK,
					'DAY',
					{
						day_type: 'WORK',
						start_time: '08:00',
						end_time: '16:00'
					}
				],
				[REST, 'REST', { day_type: 'REST' }],
				[OFF, 'OFF', { day_type: 'OFF' }]
			] as const
		).map(([id, name, variant]) => ({
			id: offset === 0 ? id : `${id.slice(0, -6)}9000${id.slice(-2)}`,
			entity_id,
			code: name,
			name,
			effective_range: { from: '2025-01-01', to: null },
			variant: { ...variant, ends_next_day: false, breaks: [] }
		}));
	const companies = [COMPANY, SISTER];
	return {
		payroll,
		today: EVERY_DAY,
		drafts: [],
		rows: {
			...lawWith(ruleFixture(LAW), HARD_LAW),
			entity: companies.map((id, n) => ({
				id,
				code: `E${n + 1}`,
				name: `Company ${n + 1}`,
				true_as_of: ALWAYS,
				settings_code: LAW,
				time_zone: 'Asia/Kuala_Lumpur'
			})),
			entity_change: companies.map((entity_id, n) => ({
				id: uuid(2 + n * 900),
				entity_id,
				effective_from: '2025-01-01'
			})),
			pay_group: GROUPS.map((id, n) => ({
				id,
				entity_id: n === 2 ? SISTER : COMPANY,
				name: `Group ${n + 1}`,
				true_as_of: ALWAYS,
				payment_schedule: schedule(n === 1 ? 21 : 1)
			})),
			shift_definition: companies.flatMap(shifts)
		}
	};
};
/** The writes a test makes of payroll's inputs, as rows the workspace itself checks. */
type Rowed = Exclude<InputModel, 'leave_catalog_entry_day' | 'ledger_entry'>;
type Kept =
	| 'entity'
	| 'pay_group'
	| 'jurisdiction'
	| 'statutory_finding'
	| 'obligation'
	| 'employee_profile'
	| 'employee_balance';
export type Writes = {
	[
		N in
			| 'ledger_entry.create'
			| `${Exclude<Rowed, 'loan_catalog_entry_repayment' | 'employee_balance'>}.create`
			| `${Rowed}.update`
			| `${Exclude<Rowed, Kept>}.delete`
	]?: ActInput<N>;
};
export const asWrites = Schema.decodeUnknownSync(
	Schema.declare<Writes>((input): input is Writes => isJsonObject(input))
);

export const companyOf = (group: string) => (group === GROUPS[2] ? SISTER : COMPANY);
export const shiftOf = (company: string, shift: string) =>
	company === COMPANY ? shift : `${shift.slice(0, -6)}9000${shift.slice(-2)}`;

/** A day on the roster: hours worked, the last of them overtime. */
export const rosterDay = (
	id: string,
	stint: { readonly id: string; readonly company: string },
	day: string,
	hours: number,
	overtime = 0
): JsonObject => ({
	id,
	employment_id: stint.id,
	work_date: day,
	shift_definition_id: shiftOf(stint.company, WORK),
	actual_worked_intervals:
		hours === 0 ? [] : [{ start: instant(day, 0), end: instant(day, hours) }],
	planned_overtime_intervals:
		overtime === 0 ? null : [{ start: instant(day, hours - overtime), end: instant(day, hours) }],
	overtime_as_time_off: false
});

/** The people of this world as a run reads them. */
const peopleOf = (rows: Rows): Rows => {
	const entityOf = new Map(
		(rows.entity ?? []).map((row) => [
			text(row.id),
			{ id: text(row.id), settings_code: row.settings_code ?? null }
		])
	);
	const holder = new Map((rows.employee_balance ?? []).map((row) => [row.id, row.employee_id]));
	return {
		...rows,
		employee_profile: (rows.employee_profile ?? []).map((row) => ({
			...row,
			employment: (rows.employment ?? [])
				.filter((stint) => stint.employee_id === row.id)
				.map((stint) => ({ ...stint, entity_id: entityOf.get(text(stint.entity_id)) ?? null }))
		})),
		// a run reads the movements HR keyed itself, each with whose balance it is
		ledger_entry: (rows.ledger_entry ?? [])
			.filter((row) => text(row.source).startsWith('manual:'))
			.map((row) =>
				typeof row.balance_id === 'string'
					? { ...row, balance_id: { employee_id: holder.get(row.balance_id) ?? null } }
					: row
			)
	};
};
const laws = new WeakMap<readonly JsonObject[], ReturnType<typeof lawsOf>>();
const lawIn = ({ rows }: World, code: string): Stored['law'] => {
	const changes = rows.jurisdiction_change ?? [];
	const held =
		laws.get(changes) ??
		lawsOf({ jurisdiction: rows.jurisdiction ?? [], jurisdiction_change: changes });
	laws.set(changes, held);
	return (day) => held(code, day);
};
/** What a run of a company reads of the companies under its law, whichever they are. */
const readBy = (world: World, run: JsonObject): Stored => {
	const lawOf = new Map((world.rows.entity ?? []).map((row) => [row.id, text(row.settings_code)]));
	const code = lawOf.get(run.entity_id) ?? '';
	const theirs = (name: string, rows: readonly JsonObject[] = []) =>
		rows.filter((row) => lawOf.get(name === 'entity' ? row.id : row.entity_id) === code);
	return {
		law: lawIn(world, code),
		today: world.today,
		data: {
			...Object.fromEntries(COMPANY_MODELS.map((name) => [name, theirs(name, world.rows[name])])),
			payroll_run: theirs('payroll_run', [...(world.rows.payroll_run ?? []), ...world.drafts])
		}
	};
};

/** A draft worked out on the records as they stand. */
export const slipsOf = (world: World, run: JsonObject) =>
	world.payroll(readBy(world, run), peopleOf(world.rows), run);
/** The calculation the workspace runs, on rows read as a run reads them: what it refuses is thrown. */
export const real: Payroll = (companies, data, run) =>
	Result.getOrThrow(
		Result.gen(function* () {
			return yield* workOut(
				yield* companiesOf(companies.data, companies.law),
				yield* peopleRead(data),
				yield* runRead(run),
				companies.today
			);
		})
	);

const runOf = (world: World, act: Extract<Act, { act: 'draft' }>): JsonObject => {
	const group = world.rows.pay_group?.find((row) => row.id === act.group);
	const plan = objectValue(group?.payment_schedule);
	const cycle = cycleOf(plan, act.period);
	assert.ok(cycle !== undefined);
	return {
		id: act.id,
		entity_id: group?.entity_id ?? null,
		pay_group_id: act.group,
		period: act.period,
		kind: act.off === undefined ? 'ON_CYCLE' : 'OFF_CYCLE',
		salary_coverage: { ...cycle },
		pay_date: act.off?.on ?? payDateOf(plan, act.period) ?? null,
		state: 'DRAFT',
		run_number: 0,
		// the people an off-cycle run names
		people: [...(act.off?.people ?? [])]
	};
};

/** A row as the database holds it: a field nobody filled is there, and empty. */
const { tables } = Schema.decodeUnknownSync(
	Schema.Struct({
		tables: Schema.Record(
			Schema.String,
			Schema.Struct({ fields: Schema.Record(Schema.String, JsonObject) })
		)
	})
)(JSON.parse(readFileSync('migrations/snapshot.json', 'utf8')));
const empty = new Map(
	Object.entries(tables).map(([model, { fields }]) => [
		model,
		Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.default ?? null]))
	])
);
export const put = (rows: Rows, model: string, set: JsonObject) => {
	const row = { ...empty.get(model), ...set };
	const held = rows[model] ?? [];
	rows[model] = held.some((one) => one.id === row.id)
		? held.map((one) => (one.id === row.id ? row : one))
		: [...held, row];
};

/** A payslip that could not take back all it should. */
export const owes = (slip: CalculatedPayslip) =>
	slip.breakdown.lines.some((line) => line.code === RECOVERY && line.period === undefined);
/** Nobody will pay them again: every stint of theirs in the run's company ended by the end of its month. */
export const hasLeft = (
	{ rows }: { readonly rows: Readonly<Record<string, readonly JsonObject[]>> },
	run: JsonObject,
	person: string
) =>
	(rows.employment ?? [])
		.filter((stint) => stint.employee_id === person && stint.entity_id === run.entity_id)
		.every((stint) => {
			const end = rangeOf(stint).to;
			return end !== null && end <= text(objectValue(run.salary_coverage).to);
		});

/** What a run is shown on once it has paid it. */
const ENTRIES = [
	'leave_catalog_entry',
	'claim_catalog_entry',
	'adhoc_catalog_entry',
	'loan_catalog_entry_repayment'
];
const recoveryKeyOf = (run: JsonObject, employment: string) =>
	recoveryKey({ id: text(run.id), period: text(run.period), kind: text(run.kind) }, employment);
/** What a closed run pays, and what closing it writes: the payslips, and a task for what a leaver still owes. */
export const close = (world: World, run: JsonObject, slips = paidBy(world, run)) => {
	const { rows } = world;
	put(rows, 'payroll_run', {
		...run,
		state: 'CLOSED',
		run_number: Math.max(0, ...(rows.payroll_run ?? []).map((held) => Number(held.run_number))) + 1
	});
	const period = text(run.period);
	// as closing does: an entry a payslip paid shows the run, and no off-cycle run can name it again
	const paid = new Set(slips.flatMap((slip) => slip.breakdown.entries ?? []));
	for (const model of ENTRIES)
		for (const entry of rows[model] ?? [])
			if (paid.has(text(entry.id))) put(rows, model, { ...entry, payroll_run_id: text(run.id) });
	for (const slip of slips) {
		put(rows, 'payslip', {
			id: `${text(run.id)}/${slip.employee_id}`,
			payroll_run_id: text(run.id),
			...jsonObject(slip)
		});
		const occurrence_key = recoveryKeyOf(run, slip.employment_id);
		if (owes(slip) && hasLeft(world, run, slip.employee_id))
			put(rows, 'obligation', {
				id: occurrence_key,
				kind: 'RECOVERY',
				occurrence_key,
				state: 'OPEN',
				cases: null
			});
	}
};
/**
 * Takes a closing back, where the workspace would: no later month of its pay group is closed, no run closed since pays
 * the same people, and what a leaver owes is not recovered yet.
 */
const reopen = (world: World, id: string) => {
	const { rows, drafts } = world;
	const run = rows.payroll_run?.find((row) => row.id === id);
	if (run === undefined) return;
	const slipsIn = (held: JsonObject) =>
		(rows.payslip ?? []).filter((slip) => slip.payroll_run_id === held.id);
	const mine = new Set(slipsIn(run).map((slip) => slip.employee_id));
	const tasks = new Set(slipsIn(run).map((slip) => recoveryKeyOf(run, text(slip.employment_id))));
	const later = (rows.payroll_run ?? []).some(
		(other) =>
			Number(other.run_number) > Number(run.run_number) &&
			((run.kind === 'ON_CYCLE' &&
				other.kind === 'ON_CYCLE' &&
				other.pay_group_id === run.pay_group_id) ||
				slipsIn(other).some((slip) => mine.has(slip.employee_id)))
	);
	const raised = (task: JsonObject) => tasks.has(text(task.occurrence_key));
	if (later || rows.obligation?.some((task) => raised(task) && task.state !== 'OPEN')) return;
	rows.payroll_run = (rows.payroll_run ?? []).filter((row) => row.id !== id);
	rows.payslip = (rows.payslip ?? []).filter((slip) => slip.payroll_run_id !== id);
	rows.obligation = (rows.obligation ?? []).filter((task) => !raised(task));
	for (const model of ENTRIES)
		for (const entry of rows[model] ?? [])
			// an off-cycle run keeps the entries it names
			if (
				entry.payroll_run_id === id &&
				(run.kind === 'ON_CYCLE' || model !== 'adhoc_catalog_entry')
			)
				put(rows, model, { ...entry, payroll_run_id: null });
	drafts.push({ ...run, state: 'DRAFT' });
};
/** Whom a run pays: off cycle, the people it names and those whose entries it pays. */
export const paidBy = (world: World, run: JsonObject) => {
	const slips = slipsOf(world, run);
	if (run.kind === 'ON_CYCLE') return slips;
	const named = new Set(Array.isArray(run.people) ? run.people : []);
	const stints = new Map((world.rows.employment ?? []).map((row) => [row.id, row.employee_id]));
	for (const entry of world.rows.adhoc_catalog_entry ?? [])
		if (entry.payroll_run_id === run.id) named.add(stints.get(entry.employment_id ?? null) ?? null);
	return slips.filter((slip) => named.has(slip.employee_id));
};

/** Does one thing to a world. */
export const apply = (world: World, act: Act) => {
	const { rows, drafts } = world;
	if (act.act === 'edit') {
		for (const edit of act.edits) {
			if ('put' in edit) put(rows, edit.model, edit.put);
			else rows[edit.model] = (rows[edit.model] ?? []).filter((row) => row.id !== edit.remove);
		}
		return;
	}
	if (act.act === 'draft') {
		drafts.push(runOf(world, act));
		for (const id of act.off?.entries ?? []) {
			const entry = rows.adhoc_catalog_entry?.find((row) => row.id === id);
			if (entry === undefined) continue;
			put(rows, 'adhoc_catalog_entry', { ...entry, payroll_run_id: act.id });
		}
		return;
	}
	if (act.act === 'reopen') return reopen(world, act.id);
	const at = drafts.findIndex((run) => run.id === act.id);
	const [run] = drafts.splice(at, 1);
	assert.ok(at >= 0 && run !== undefined);
	if (act.act === 'close') return close(world, run);
	for (const entry of rows.adhoc_catalog_entry ?? [])
		if (entry.payroll_run_id === act.id)
			put(rows, 'adhoc_catalog_entry', { ...entry, payroll_run_id: null });
};

/** What closed payslips paid, by person, company and the period it was for: a figure an item. */
export const paidFor = (world: World) => {
	const totals = new Map<string, Map<string, number>>();
	const runs = new Map((world.rows.payroll_run ?? []).map((run) => [text(run.id), run]));
	for (const slip of world.rows.payslip ?? []) {
		const run = runs.get(text(slip.payroll_run_id));
		for (const line of linesIn(slip)) {
			if (line.code === RECOVERY) continue;
			const at = [slip.employee_id, slip.entity_id, line.period ?? run?.period].join(' ');
			const month = totals.get(at) ?? new Map<string, number>();
			totals.set(at, month);
			const item = [line.code, line.party, line.back_pay_period ?? ''].join(' ');
			month.set(
				item,
				(month.get(item) ?? 0) + (line.direction === 'DEDUCT' ? -1 : 1) * Number(line.amount)
			);
		}
	}
	return totals;
};
export const linesIn = (slip: JsonObject): readonly JsonObject[] => {
	const { lines } = objectValue(slip.breakdown);
	return Array.isArray(lines) ? lines.filter(isJsonObject) : [];
};

/** The same records and closed months, had every record been right from the start: each month closed once, in order. */
export const neverWrong = (world: World): World => {
	const { payroll_run: runs = [], payslip: _, obligation: __, ...records } = world.rows;
	const right: World = { ...world, payroll: real, rows: records };
	const months = runs
		.filter((run) => run.kind === 'ON_CYCLE')
		.toSorted((a, b) =>
			`${text(a.pay_date)}/${text(a.pay_group_id)}`.localeCompare(
				`${text(b.pay_date)}/${text(b.pay_group_id)}`
			)
		);
	for (const run of months) close(right, run);
	return right;
};
