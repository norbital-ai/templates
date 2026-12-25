import { PlainDate } from '@norbital-ai/fuselage';
import { Effect, Result, Schema, SchemaIssue } from 'effect';
import {
	LawBlocks,
	LawRows,
	settingsConstants,
	type JsonObject,
	type Lookup,
	type Rounding
} from '../../../../lib/contracts.js';
import { byCompany, byRun, byStint, idsOf, queryRows, type Reader } from '../../../../lib/reads.js';
import { isJsonObject } from '../../../../lib/foundation.js';
import { PayslipBreakdown } from './payslip_breakdown.js';
import { statutoryOrder, subtotalChain } from './rates.js';
import { InputMissing, LawInvalid } from './refusals.js';
import { lawsWith, type Law } from '../../jurisdiction/service/law.js';
import { totalsScope } from '../../employee_profile/employee_balance/service/core.js';
import {
	chainOf,
	employmentOn,
	familyDays,
	isExit,
	partsIn,
	segmentsOf,
	startsOf
} from '../../employee_profile/service/person.js';

/** One person's payslip as a run works it out. */
export interface CalculatedPayslip {
	readonly employee_id: string;
	readonly employment_id: string;
	readonly basic_earnings: number;
	readonly gross_earnings: number;
	readonly net_pay: number;
	readonly total_deductions: number;
	readonly employer_cost: number;
	readonly employee_statutory: number;
	readonly tax_withheld: number;
	readonly breakdown: PayslipBreakdown;
}

// What a run reads, said once. A record is read as its shape here, where it is loaded, and nowhere after: the
// calculation works on these types. A shape names what the calculation itself reads of a record. A formula reads the
// record whole, so a record is proven and handed on as it is, never copied.

/** A field a record may leave empty, or a hand-made one leave out. */
const maybe = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

/** The cycle a month is worked out for: a run's, or that of a month no run has been made for yet. */
const Cycle = Schema.Struct({
	entity_id: Schema.String,
	pay_group_id: Schema.String,
	period: Schema.String,
	kind: Schema.Literals(['ON_CYCLE', 'OFF_CYCLE']),
	salary_coverage: Schema.Struct({ from: Schema.String, to: Schema.String }),
	pay_date: Schema.String
});
export type Cycle = typeof Cycle.Type;
/** A run as it is stored. */
const Run = Schema.Struct({ ...Cycle.fields, id: Schema.String });
export type Run = typeof Run.Type;

const Schedule = Schema.Struct({ frequency: Schema.String });
/** The company as a month reads it: its pay group's schedule and the pay methods in force. */
const Employer = Schema.Struct({
	payment_schedule: Schema.optionalKey(Schedule),
	pay_methods: maybe(
		Schema.Struct({
			overtime_hour_basis: maybe(Schema.String),
			paid_leave: maybe(Schema.Array(Schema.String))
		})
	)
});
export type Employer = typeof Employer.Type;

/** What was agreed, as it stands on a day: a term no row has set is absent. */
const Terms = Schema.Struct({
	rate: Schema.optionalKey(
		Schema.Struct({
			amount: Schema.Number,
			unit: Schema.Literals(['MONTHLY', 'DAILY', 'HOURLY'])
		})
	),
	normal_hours_per_day: Schema.optionalKey(Schema.Number),
	normal_hours_per_week: Schema.optionalKey(Schema.Number),
	normal_days_per_week: Schema.optionalKey(Schema.Number),
	allowances: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.Struct({ amount: Schema.optionalKey(Schema.Number) }))
	),
	shift_pattern_id: Schema.optionalKey(Schema.String),
	dock_undertime: Schema.optionalKey(Schema.Boolean),
	signed_on: Schema.optionalKey(Schema.String)
});
export type Terms = typeof Terms.Type;

/** A day as `attended` reads one, or an absence a month found: what a payslip itself reads of it. */
const WorkDay = Schema.Struct({
	date: Schema.String,
	day_type: Schema.String,
	undertime_minutes: Schema.optionalKey(Schema.Number),
	scheduled_shift_minutes: Schema.optionalKey(Schema.Number),
	time_off_hours: Schema.optionalKey(Schema.Number)
});
export type WorkDay = typeof WorkDay.Type;

/** A stretch of a stint between its changes, as `withStints` makes one. */
const Stretch = Schema.Struct({
	id: Schema.String,
	employee_id: Schema.String,
	entity_id: Schema.String,
	pay_group_id: Schema.NullOr(Schema.String),
	effective_range: Schema.Struct({ from: Schema.String, to: Schema.NullOr(Schema.String) }),
	service_started_on: Schema.String,
	/** The first day of the employment the stint is part of: its own, or that of the first of those transferred to it. */
	employment_started_on: Schema.String,
	/** The employment before it, where they had one: its last day, and whether it paid out the leave that was left. */
	previous: Schema.NullOr(Schema.Struct({ ended_on: Schema.String, paid_out: Schema.Boolean })),
	/** Whether the employment ends with this stretch: the stint's last, where its `ending` is an exit (`isExit`). */
	exit: Schema.Boolean,
	/** How the stint ended, as HR recorded it: none while it is open. Of an exit, what its last payslip reads. */
	ending: maybe(
		Schema.Union([
			Schema.Struct({
				kind: Schema.Literal('exit'),
				ground: maybe(Schema.String),
				encash_leave: maybe(Schema.Boolean)
			}),
			Schema.Struct({ kind: Schema.Literal('transfer') })
		])
	),
	terms: Terms
});
export type Stretch = typeof Stretch.Type;

/** A claim or an ad hoc entry. */
const Entry = Schema.Struct({
	id: Schema.String,
	employment_id: Schema.String,
	catalog_code: Schema.String,
	incurred_on: Schema.String,
	quantity: Schema.Number,
	unit: maybe(Schema.String),
	payroll_run_id: maybe(Schema.String)
});
/** A shift or a pattern, and the days it holds. */
const Dated = Schema.Struct({
	id: Schema.String,
	entity_id: Schema.String,
	code: Schema.String,
	effective_range: Schema.Struct({ from: Schema.String, to: Schema.NullOr(Schema.String) })
});
/** The roots a run reads of the companies under its law. */
const CompanyRows = Schema.Struct({
	entity: Schema.Array(
		Schema.Struct({ id: Schema.String, true_as_of: Schema.String, time_zone: Schema.String })
	),
	entity_change: Schema.Array(Schema.Struct({ entity_id: Schema.String })),
	pay_group: Schema.Array(
		Schema.Struct({ id: Schema.String, true_as_of: Schema.String, payment_schedule: Schedule })
	),
	payroll_run: Schema.Array(
		Schema.Struct({
			...Run.fields,
			state: Schema.String,
			run_number: Schema.Number,
			updated_at: Schema.optionalKey(Schema.String)
		})
	),
	work_event: Schema.Array(
		Schema.Struct({ entity_id: Schema.String, employment_id: maybe(Schema.String) })
	),
	shift_definition: Schema.Array(
		Schema.Struct({
			...Dated.fields,
			variant: Schema.Struct({ day_type: Schema.optionalKey(Schema.String) })
		})
	),
	shift_pattern: Schema.Array(Dated),
	holiday: Schema.Array(Schema.Struct({ entity_id: Schema.String, date: Schema.String }))
});
/** The roots a run reads of the people it works out, their stints in stretches (`withStints`). */
const PeopleRows = Schema.Struct({
	employee_profile: Schema.Array(Schema.Struct({ id: Schema.String, true_as_of: Schema.String })),
	employment: Schema.Array(Stretch),
	contract_terms: Schema.Array(
		Schema.Struct({
			employment_id: Schema.String,
			effective_from: Schema.String,
			signed_on: maybe(Schema.String)
		})
	),
	statutory_parameters: Schema.Array(Schema.Struct({ employment_id: Schema.String })),
	dependant: Schema.Array(Schema.Struct({ employee_id: Schema.String })),
	roster_entry: Schema.Array(
		Schema.Struct({
			employment_id: Schema.String,
			work_date: Schema.String,
			shift_definition_id: maybe(Schema.String),
			actual_worked_intervals: maybe(Schema.Array(Schema.Json)),
			planned_overtime_intervals: maybe(Schema.Array(Schema.Json)),
			overtime_as_time_off: maybe(Schema.Boolean)
		})
	),
	leave_catalog_entry: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			employment_id: Schema.String,
			catalog_code: Schema.String,
			encashment: maybe(Schema.Boolean),
			payroll_run_id: maybe(Schema.String),
			leave_catalog_entry_day: Schema.Array(
				Schema.Struct({ id: Schema.String, incurred_on: Schema.String, part: Schema.String })
			)
		})
	),
	claim_catalog_entry: Schema.Array(Entry),
	adhoc_catalog_entry: Schema.Array(Entry),
	loan_catalog_entry: Schema.Array(
		Schema.Struct({ id: Schema.String, employment_id: Schema.String, catalog_code: Schema.String })
	),
	loan_catalog_entry_repayment: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			employment_id: Schema.String,
			loan_id: Schema.String,
			paid_on: maybe(Schema.String),
			amount: Schema.Number,
			payroll_run_id: maybe(Schema.String)
		})
	),
	employee_balance: Schema.Array(
		Schema.Struct({ employee_id: Schema.String, kept_from: maybe(Schema.String) })
	),
	/** What HR moved by hand. */
	ledger_entry: Schema.Array(
		Schema.Struct({
			balance_id: Schema.Struct({ employee_id: Schema.String }),
			operation: Schema.String,
			account: Schema.String,
			code: Schema.String,
			period: Schema.String,
			measure: Schema.String,
			amount: Schema.Number,
			effective_on: Schema.String
		})
	),
	obligation: Schema.Array(
		Schema.Struct({
			occurrence_key: Schema.String,
			state: Schema.String,
			cases: maybe(Schema.Array(Schema.Struct({ occurrence_key: Schema.String })))
		})
	)
});
/** Closed payslips as a run counts them. No formula reads one, so each is decoded: its breakdown is a breakdown's own. */
const Payslips = Schema.Struct({
	payslip: Schema.Array(
		Schema.Struct({
			employee_id: Schema.String,
			employment_id: Schema.String,
			payroll_run_id: Schema.String,
			breakdown: PayslipBreakdown
		})
	)
});

/** What a row of the law says that no figure depends on: read whatever it holds. */
const unread = {
	code: Schema.String,
	description: Schema.optional(Schema.Json),
	references: Schema.optional(Schema.Json)
};
/** The law's own blocks a calculation reads, with the jurisdiction's own fields. */
const Settings = Schema.Struct({
	code: Schema.String,
	true_as_of: Schema.String,
	tax_year_start_month: Schema.Number,
	conversions: LawBlocks.fields.conversions,
	ledger: LawBlocks.fields.ledger,
	lookup: LawBlocks.fields.lookup
});
/** The families a calculation reads, each row with its code: a row of any other family stops no run. */
const PayRows = Schema.Struct({
	subtotal: Schema.Array(
		Schema.Struct({ ...LawRows.subtotal.fields, ...unread, name: Schema.NonEmptyString })
	),
	allowance_catalog: Schema.Array(
		Schema.Struct({ ...LawRows.allowance_catalog.fields, ...unread })
	),
	overtime_catalog: Schema.Array(Schema.Struct({ ...LawRows.overtime_catalog.fields, ...unread })),
	statutory_contribution_catalog: Schema.Array(
		Schema.Struct({ ...LawRows.statutory_contribution_catalog.fields, ...unread })
	),
	leave_catalog: Schema.Array(Schema.Struct({ ...LawRows.leave_catalog.fields, ...unread })),
	claim_catalog: Schema.Array(Schema.Struct({ ...LawRows.claim_catalog.fields, ...unread })),
	adhoc_catalog: Schema.Array(Schema.Struct({ ...LawRows.adhoc_catalog.fields, ...unread })),
	loan_catalog: Schema.Array(Schema.Struct({ ...LawRows.loan_catalog.fields, ...unread })),
	work_event_catalog: Schema.Array(Schema.Struct({ code: Schema.String }))
});
type PayRows = typeof PayRows.Type;

/**
 * A law as a run reads it, read as the law's one shape (`LawBlocks`, `LawRows`) once for each stretch between two
 * changes. A key the shape does not name stops no run; a key it names, holding what it does not allow, stops it. What
 * every payslip under the law would work out again is worked out here: the constants formulas read, the rounding rule,
 * the subtotals in the order of their chain and the schemes in the order their `depends_on` gives.
 */
export interface PayLaw {
	readonly settings: typeof Settings.Type;
	/** `ctx.lookup` before a row's own: the shared tables, and the typed conversions under the names formulas use. */
	readonly constants: Lookup;
	readonly rounding: Rounding;
	readonly rows: PayRows;
	/** The subtotals in the order of their chain, and where each stands in it. */
	readonly chain: PayRows['subtotal'];
	readonly places: ReadonlyMap<string, number>;
	/** The schemes in the order their `depends_on` gives. */
	readonly schemes: PayRows['statutory_contribution_catalog'];
	/** The allowance and overtime rows that post to each subtotal, allowances first. */
	readonly producers: ReadonlyMap<string | undefined, readonly Producer[]>;
	/** The allowances the law counts in the wage a day or hour rate divides. */
	readonly rated: ReadonlySet<string>;
	/** The rows entries name, by code. */
	readonly leave: ReadonlyMap<string, PayRows['leave_catalog'][number]>;
	readonly claim: ReadonlyMap<string, PayRows['claim_catalog'][number]>;
	readonly adhoc: ReadonlyMap<string, PayRows['adhoc_catalog'][number]>;
	readonly loan: ReadonlyMap<string, PayRows['loan_catalog'][number]>;
	/**
	 * The ad hoc rows that post to an employee's share no contribution scheme of this law holds: tax the employee pays
	 * outside the schemes.
	 */
	readonly taxedOutside: ReadonlySet<string>;
	/** The totals kept a month at a time: each such subtotal, and both shares of each such scheme. */
	readonly monthly: readonly string[];
	/** Whose pay totals a company's are under this law. */
	readonly totalsScope: (entity: string) => string;
}

/** A row that prices a line on its own, with no entry: an allowance, or overtime on the days worked. */
type Producer =
	| { readonly model: 'allowance_catalog'; readonly row: PayRows['allowance_catalog'][number] }
	| { readonly model: 'overtime_catalog'; readonly row: PayRows['overtime_catalog'][number] };

/** The companies under one law as a run reads them, and the law on a day. */
export interface Companies {
	readonly data: typeof CompanyRows.Type;
	/** The law in force on a day; none where the jurisdiction holds no change. */
	readonly law: (day: string) => Result.Result<PayLaw, LawInvalid> | undefined;
}
/** Everything on record about the people of one step, and every payslip closed for them. */
export type People = typeof PeopleRows.Type & typeof Payslips.Type;

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1({
	leafHook: (issue) =>
		issue._tag === 'MissingKey' ? 'is missing' : SchemaIssue.defaultLeafHook(issue)
});
/** The first thing of a value that could not be read as its shape: the keys that lead to it, and why. */
interface Unread {
	readonly at: readonly string[];
	readonly why: string;
}
const unreadOf = ({ issue }: Schema.SchemaError): Unread => {
	const [first] = issuesOf(issue).issues;
	return {
		at: (first?.path ?? []).map((key) => String(typeof key === 'object' ? key.key : key)),
		why: (first?.message ?? 'cannot be read').replace(/^Expected /, 'must be ')
	};
};
/** A value read as a shape: the value itself, once the shape has proven it. */
const shaped = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
	const fits = Schema.is(schema);
	const read = Schema.decodeUnknownResult(schema);
	return (value: unknown): Result.Result<S['Type'], Unread> =>
		fits(value)
			? Result.succeed(value)
			: Result.match(read(value), {
					onSuccess: () => Result.fail({ at: [], why: 'cannot be read' }),
					onFailure: (error) => Result.fail(unreadOf(error))
				});
};
const readSettings = shaped(Settings);
const readRows = shaped(PayRows);
const readCompanies = shaped(CompanyRows);
const readPeople = shaped(PeopleRows);
const readPayslips = Schema.decodeUnknownResult(Payslips);
const readRun = shaped(Run);
export const readEmployer = shaped(Employer);
const fitsDays = Schema.is(Schema.Array(WorkDay));
/** The days `attended` made, read as days. They are ours: one that is no day is a fault of ours, never the law's. */
export const daysOf = (days: readonly unknown[]): readonly WorkDay[] => {
	if (!fitsDays(days)) throw new TypeError('A day of attendance holds no date or no day type.');
	return days;
};
export const readTerms = shaped(Terms);

/** A row of a root a run read that could not be read as its model's shape: the model, the row and the key. */
const missing =
	(rows: Readonly<Record<string, readonly unknown[]>>) =>
	({ at: [model = '', index = '', ...key], why }: Unread) => {
		const row = rows[model]?.[Number(index)];
		const id = isJsonObject(row) && typeof row.id === 'string' ? row.id : index;
		return new InputMissing({ message: `${model} ${id}: ${key.join('.')} ${why}.` });
	};

/** The roots a shape names, as read: one nothing was read of holds no row. */
const rootsOf = (read: Read, roots: object): Readonly<Record<string, readonly unknown[]>> =>
	Object.fromEntries(Object.keys(roots).map((root) => [root, read[root] ?? []]));

/** A run's own row, as its month is worked out for it. */
export const runOf = (row: unknown): Result.Result<Run, InputMissing> =>
	Result.mapError(
		readRun(row),
		({ at, why }) => new InputMissing({ message: `payroll_run: ${at.join('.')} ${why}.` })
	);

/** A law read as a run reads it (`PayLaw`), or the first of its rows and keys that cannot be. */
const payLaw = (law: Law): Result.Result<PayLaw, LawInvalid> =>
	Result.gen(function* () {
		const settings = yield* Result.mapError(
			readSettings(law.settings),
			({ at, why }) => new LawInvalid({ message: `${law.code}: ${at.join('.')} ${why}.` })
		);
		const families: Readonly<Record<string, readonly JsonObject[] | undefined>> = law.rows;
		const rows = yield* Result.mapError(
			readRows(law.rows),
			({ at: [family = '', index = '', ...key], why }) =>
				new LawInvalid({
					message: `${family}: ${String(families[family]?.[Number(index)]?.code ?? index)}.${key.join('.')} ${why}.`
				})
		);
		// a chain that branches and a dependency that names no scheme are the law's fault, said in their own words
		const { chain, schemes } = yield* Result.try({
			try: () => ({
				chain: subtotalChain(rows.subtotal),
				schemes: statutoryOrder(rows.statutory_contribution_catalog)
			}),
			catch: (cause) => {
				if (cause instanceof LawInvalid) return cause;
				throw cause;
			}
		});
		const contributions = new Set(
			rows.statutory_contribution_catalog.flatMap((row) =>
				row.kind === 'CONTRIBUTION' ? [row.code] : []
			)
		);
		const byCode = <Row extends { readonly code: string }>(family: readonly Row[]) =>
			new Map(family.map((row) => [row.code, row]));
		return {
			settings,
			constants: settingsConstants(law.settings),
			rounding: settings.conversions?.rounding ?? { mode: 'HALF_UP', scale: 2 },
			rows,
			chain,
			places: new Map(chain.map((row, index) => [row.code, index])),
			schemes,
			producers: Map.groupBy(
				[
					...rows.allowance_catalog.map((row): Producer => ({ model: 'allowance_catalog', row })),
					...rows.overtime_catalog.map((row): Producer => ({ model: 'overtime_catalog', row }))
				],
				({ row }) => row.subtotal
			),
			rated: new Set(
				rows.allowance_catalog.flatMap((row) => (row.include_in_rate === true ? [row.code] : []))
			),
			leave: byCode(rows.leave_catalog),
			claim: byCode(rows.claim_catalog),
			adhoc: byCode(rows.adhoc_catalog),
			loan: byCode(rows.loan_catalog),
			taxedOutside: new Set(
				rows.adhoc_catalog.flatMap((row) =>
					(row.lookup?.accounts ?? []).some(
						(account) =>
							account.account === 'statutory' &&
							account.code.endsWith('.employee') &&
							!contributions.has(account.code.split('.')[0] ?? '')
					)
						? [row.code]
						: []
				)
			),
			monthly: [
				...rows.subtotal.flatMap((row) => (row.balance_window === 'MONTH' ? [row.code] : [])),
				...rows.statutory_contribution_catalog.flatMap((row) =>
					row.balance_window === 'MONTH' ? [`${row.code}.employee`, `${row.code}.employer`] : []
				)
			],
			totalsScope: (entity) => totalsScope(law.settings, entity)
		};
	});

/**
 * A run pays what is approved: a row waiting for approval is read as it stood before its request, and one its request
 * created is not read.
 */
const APPROVED = { as_of: 'approved' } as const;

export type RunData = Readonly<Record<string, readonly JsonObject[]>>;
type Read = Readonly<Record<string, readonly unknown[] | undefined>>;

/**
 * The companies' rows as read, with their law, as a run reads them. Each stretch of the law between two changes is read
 * once, however many months ask for it.
 */
export const companiesOf = (
	read: Read,
	law: (day: string) => Law | undefined
): Result.Result<Companies, InputMissing> => {
	const rows = rootsOf(read, CompanyRows.fields);
	const laws = new Map<Law['rows'], Result.Result<PayLaw, LawInvalid>>();
	return Result.map(Result.mapError(readCompanies(rows), missing(rows)), (data) => ({
		data,
		law: (day) => {
			const held = law(day);
			if (held === undefined) return undefined;
			const known = laws.get(held.rows) ?? payLaw(held);
			laws.set(held.rows, known);
			return known;
		}
	}));
};

/**
 * The companies under one law, with everything of theirs a run reads: their dated facts, shifts, holidays and pay groups,
 * every run they made, and the law itself. A person may have worked for more than one of them, and their year-to-date
 * figures run on.
 */
export const loadCompanies = Effect.fn('payroll.loadCompanies')(function* (
	read: Reader,
	code: string
) {
	const theirs = {
		name: 'payroll',
		where: { entity_id: { is: { settings_code: { eq: code } } } },
		omit: ['entity_id.settings_code'],
		limit: 10000
	} as const;
	const { got, laws } = yield* lawsWith(read, [code], (law) =>
		queryRows({
			...law,
			entity: read.entity({
				name: 'payroll',
				where: { settings_code: { eq: code } },
				limit: 10000
			}),
			entity_change: read.entity_change(theirs),
			pay_group: read.pay_group(theirs),
			// a run whose closing waits for approval is still a draft
			payroll_run: read.payroll_run({ ...APPROVED, ...theirs }),
			work_event: read.work_event(theirs),
			shift_definition: read.shift_definition(theirs),
			shift_pattern: read.shift_pattern(theirs),
			holiday: read.holiday(theirs)
		})
	);
	return yield* Effect.fromResult(
		companiesOf(
			{
				...got,
				entity_change: got.entity_change.map(byCompany),
				pay_group: got.pay_group.map(byCompany),
				payroll_run: got.payroll_run.map(byCompany),
				work_event: got.work_event.map(byCompany),
				shift_definition: got.shift_definition.map(byCompany),
				shift_pattern: got.shift_pattern.map(byCompany),
				holiday: got.holiday.map(byCompany)
			},
			(day) => laws(code, day)
		)
	);
});

/**
 * Everything on record about these people that a month is worked out from (`INPUTS`), and every payslip closed for them,
 * in one request.
 */
export const loadPeople = Effect.fn('payroll.loadPeople')(function* (
	read: Reader,
	people: readonly string[],
	/** The roster days read: from the first month worked out to the last. */
	days: { readonly from: string; readonly to: string }
) {
	const who = idsOf('employee_profile', people);
	const own = { name: 'payroll', where: { employee_id: { in: who } }, limit: 10000 } as const;
	const ofStint = { employment_id: { is: { employee_id: { in: who } } } } as const;
	const theirs = {
		name: 'payroll',
		where: ofStint,
		omit: ['employment_id.employee_id'],
		limit: 10000
	} as const;
	const data = yield* queryRows({
		employment: read.employment(own),
		contract_terms: read.contract_terms(theirs),
		statutory_parameters: read.statutory_parameters(theirs),
		dependant: read.dependant(own),
		employee_profile: read.employee_profile({
			name: 'payroll',
			where: { id: { in: who } },
			limit: 10000
		}),
		// their days may outgrow a page
		roster_entry: (from) =>
			read.roster_entry({
				...APPROVED,
				...theirs,
				where: {
					...ofStint,
					work_date: { gte: PlainDate.unsafe(days.from), lte: PlainDate.unsafe(days.to) }
				},
				...from
			}),
		leave_catalog_entry: read.leave_catalog_entry({ ...APPROVED, ...theirs }),
		claim_catalog_entry: read.claim_catalog_entry({ ...APPROVED, ...theirs }),
		adhoc_catalog_entry: read.adhoc_catalog_entry({ ...APPROVED, ...theirs }),
		loan_catalog_entry: read.loan_catalog_entry(theirs),
		loan_catalog_entry_repayment: read.loan_catalog_entry_repayment(theirs),
		employee_balance: read.employee_balance(own),
		ledger_entry: read.ledger_entry({
			name: 'payroll',
			where: { balance_id: { is: { employee_id: { in: who } } }, source: { like: 'manual:%' } },
			omit: ['source'],
			limit: 10000
		}),
		// what a run paid stands while its reopening waits for approval
		payslip: read.payslip({
			...APPROVED,
			name: 'payroll',
			where: { employee_id: { in: who }, payroll_run_id: { is: { state: { eq: 'CLOSED' } } } },
			omit: ['payroll_run_id.kind', 'payroll_run_id.period', 'payroll_run_id.state'],
			limit: 10000
		}),
		// what someone who has left owed a run, as HR's task for it stands
		obligation: read.obligation({
			name: 'payroll',
			where: {
				kind: { eq: 'RECOVERY' },
				// one for several people names them in its cases
				or: [{ employee_id: { in: who } }, { employee_id: { is_null: true } }]
			},
			omit: ['kind', 'employee_id', 'entity_id'],
			limit: 10000
		})
	});
	return yield* Effect.fromResult(
		peopleOf({
			...data,
			contract_terms: data.contract_terms.map(byStint),
			statutory_parameters: data.statutory_parameters.map(byStint),
			roster_entry: data.roster_entry.map(byStint),
			leave_catalog_entry: data.leave_catalog_entry.map(byStint),
			claim_catalog_entry: data.claim_catalog_entry.map(byStint),
			adhoc_catalog_entry: data.adhoc_catalog_entry.map(byStint),
			loan_catalog_entry: data.loan_catalog_entry.map(byStint),
			loan_catalog_entry_repayment: data.loan_catalog_entry_repayment.map(byStint),
			payslip: data.payslip.map(byRun)
		})
	);
});

/**
 * The people's rows as read, as a run reads them: each stint in its stretches (`withStints`), and every closed payslip's
 * breakdown read as a breakdown.
 */
export const peopleOf = (read: RunData): Result.Result<People, InputMissing> => {
	const data = withStints(read);
	const rows = rootsOf(data, PeopleRows.fields);
	const slips = rootsOf(data, Payslips.fields);
	return Result.gen(function* () {
		const people = yield* Result.mapError(readPeople(rows), missing(rows));
		const { payslip } = yield* Result.mapError(readPayslips(slips), (error) =>
			missing(slips)(unreadOf(error))
		);
		return { ...people, payslip };
	});
};

/**
 * The stints a run read, as it prices them: one row for each stretch of a stint between its changes, the stint as it
 * stands in that stretch, `effective_range` the stretch. Each carries the service start worked out from the person's
 * stints, as windows and expressions read it.
 */
export const withStints = (data: RunData): RunData => {
	const { chain, lineage } = chainOf(
		(data.employee_profile ?? []).flatMap((row) =>
			Array.isArray(row.employment) ? row.employment.filter(isJsonObject) : []
		)
	);
	const profiles = (data.employee_profile ?? []).map((row) =>
		Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'employment'))
	);
	return {
		...data,
		employee_profile: profiles,
		employment: partsIn({ ...data, employee_profile: profiles }).flatMap((parts) => {
			const exit = isExit(parts.stint);
			return segmentsOf(parts, familyDays(parts.dependants)).map((segment, index, segments) => {
				const contract = employmentOn(parts, segment.from);
				return {
					...contract,
					...startsOf(contract, chain, lineage),
					effective_range: segment,
					// the employment ends only at an exit, with the stint's last stretch
					exit: exit && index === segments.length - 1
				};
			});
		})
	};
};
