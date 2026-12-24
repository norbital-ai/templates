import { type BigDecimal, Result, Schema } from 'effect';
import { DeductionCap } from './deduction_cap.js';
import { isJsonObject } from './foundation.js';

/** Shared runtime contracts: plain JSON, money units, parties and expression context roots. */
export const JsonObject = Schema.Record(Schema.String, Schema.Json);
export type JsonObject = typeof JsonObject.Type;
export const UNITS = ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'] as const;
export type Unit = (typeof UNITS)[number];
export type Party = 'EMPLOYEE' | 'EMPLOYER';
export type Direction = 'ADD' | 'DEDUCT';

export const Lookup = Schema.Record(Schema.String, Schema.Json);
export type Lookup = typeof Lookup.Type;
/** Constants belong to their expression owner; no inherited or merged lookup. */
const lookups = new WeakMap<object, Lookup>();
export const lookupOf = (owner: { readonly lookup?: unknown }): Lookup => {
	const raw = owner.lookup;
	// a row's lookup is decoded once, not once for every person it prices
	const held = typeof raw === 'object' && raw !== null ? lookups.get(raw) : undefined;
	if (held !== undefined) return held;
	const decoded = Schema.decodeUnknownSync(Lookup)(raw ?? {});
	if (typeof raw === 'object' && raw !== null) lookups.set(raw, decoded);
	return decoded;
};

const RoundingMode = Schema.Literals(['HALF_UP', 'HALF_EVEN', 'UP', 'DOWN', 'TRUNCATE']);
const RoundingScale = Schema.Number.check(
	Schema.isInt(),
	Schema.isBetween({ minimum: 0, maximum: 12 })
);
const Rounding = Schema.Struct({
	mode: RoundingMode,
	scale: RoundingScale
});
const RoundingConfig = Schema.Struct({
	mode: RoundingMode,
	scale: RoundingScale,
	day_rate: Schema.optional(Schema.NullOr(Schema.Literals(['RATE', 'AMOUNT'])))
});
export type Rounding = typeof Rounding.Type;
/** HR's rounding modes as `BigDecimal.round` names them; TRUNCATE and DOWN both go toward zero. */
export const ROUNDING_MODES = {
	HALF_UP: 'half-from-zero',
	HALF_EVEN: 'half-even',
	UP: 'from-zero',
	DOWN: 'to-zero',
	TRUNCATE: 'to-zero'
} as const satisfies Record<Rounding['mode'], BigDecimal.RoundingMode>;

/** Parse-time and run-time expression access is limited to these actual PIT inputs. */
export const CALCULATION_ROOTS: readonly string[] = [
	'subject',
	'entry',
	'lookup',
	'balances',
	'base_pay',
	'calendar_days',
	'working_days',
	'month_wage',
	'day_rate',
	'hour_rate',
	'paid_share',
	'proration_amount',
	'abs_amount',
	'used',
	'subtotals',
	'back_pay',
	'overtime',
	'statutory',
	'posted',
	'encashment',
	'allowance',
	'run',
	'references',
	'components',
	'configuration',
	'work',
	'event',
	'reads',
	'as_of',
	// an effect compares the row before and after the write; the dispatch context already carries both
	'before',
	'after'
];

/**
 * The constants one settings row gives an expression: its shared rate tables plus the typed conversions under the names
 * the stored formulas already use. `ctx.lookup` is this view.
 */
const constantsOf = new WeakMap<object, Lookup>();
export const settingsConstants = (settings: JsonObject): Lookup => {
	const held = constantsOf.get(settings);
	if (held !== undefined) return held;
	const view = settingsView(settings);
	constantsOf.set(settings, view);
	return view;
};
const settingsView = (settings: JsonObject): Lookup => {
	const lookup = lookupOf(settings);
	const constants = isJsonObject(lookup.constants) ? lookup.constants : {};
	const conversions = isJsonObject(settings.conversions) ? settings.conversions : {};
	const day = isJsonObject(conversions.day) ? conversions.day : null;
	const hour = isJsonObject(conversions.hour) ? conversions.hour : null;
	const rounding =
		conversions.rounding == null
			? ({ mode: 'HALF_UP', scale: 2, day_rate: 'RATE' } as const)
			: Schema.decodeUnknownSync(RoundingConfig)(conversions.rounding);
	const ledger = isJsonObject(settings.ledger) ? settings.ledger : {};
	return {
		...lookup,
		...constants,
		day_basis: day,
		hour_basis: hour,
		proration_basis: conversions.proration ?? null,
		rounding: rounding.mode,
		rounding_scale: rounding.scale,
		day_rate_rounding: rounding.day_rate === 'AMOUNT' ? 'AMOUNT' : 'RATE',
		ytd_scope: ledger.ytd_scope === 'EMPLOYER' ? 'EMPLOYER' : 'JURISDICTION',
		// the jurisdiction's monthly deduction cap (`DeductionCap`, deduction_cap.ts), as the rules that enforce it read it
		deduction_cap: isJsonObject(settings.deduction_cap) ? settings.deduction_cap : null
	};
};

const DECLARED_TYPES = [
	'string',
	'number',
	'integer',
	'boolean',
	'object',
	'array',
	'null'
] as const;
type DeclaredType = (typeof DECLARED_TYPES)[number];
/** A pattern a text is held to: one that reads as a regular expression. */
const Pattern = Schema.String.check(
	Schema.makeFilter((text) => Result.isSuccess(Result.try(() => new RegExp(text))), {
		expected: 'a regular expression'
	})
);
/**
 * What a law declares of one statutory parameter, or of a value inside one: the part of JSON Schema the laws are
 * written in, and no other keyword. `title`, `description` and `default` are for the form; the write of a value checks
 * the rest.
 */
export interface Declared {
	readonly $schema?: string | undefined;
	readonly title?: string | undefined;
	readonly description?: string | undefined;
	readonly default?: Schema.Json | undefined;
	readonly type?: DeclaredType | readonly DeclaredType[] | undefined;
	readonly enum?: readonly Schema.Json[] | undefined;
	readonly format?: 'date' | undefined;
	readonly minimum?: number | undefined;
	readonly maximum?: number | undefined;
	readonly exclusiveMinimum?: number | undefined;
	readonly minLength?: number | undefined;
	readonly maxLength?: number | undefined;
	readonly pattern?: string | undefined;
	readonly items?: Declared | undefined;
	readonly properties?: { readonly [name: string]: Declared } | undefined;
	readonly required?: readonly string[] | undefined;
	readonly additionalProperties?: boolean | Declared | undefined;
	readonly propertyNames?: { readonly pattern: string } | undefined;
}
export const Declared: Schema.Codec<Declared> = Schema.Struct({
	$schema: Schema.optional(Schema.String),
	title: Schema.optional(Schema.String),
	description: Schema.optional(Schema.String),
	default: Schema.optional(Schema.Json),
	type: Schema.optional(
		Schema.Union([Schema.Literals(DECLARED_TYPES), Schema.Array(Schema.Literals(DECLARED_TYPES))])
	),
	enum: Schema.optional(Schema.Array(Schema.Json)),
	format: Schema.optional(Schema.Literal('date')),
	minimum: Schema.optional(Schema.Number),
	maximum: Schema.optional(Schema.Number),
	exclusiveMinimum: Schema.optional(Schema.Number),
	minLength: Schema.optional(Schema.Number),
	maxLength: Schema.optional(Schema.Number),
	pattern: Schema.optional(Pattern),
	items: Schema.optional(Schema.suspend(() => Declared)),
	properties: Schema.optional(
		Schema.Record(
			Schema.String,
			Schema.suspend(() => Declared)
		)
	),
	required: Schema.optional(Schema.Array(Schema.String)),
	additionalProperties: Schema.optional(
		Schema.Union([Schema.Boolean, Schema.suspend(() => Declared)])
	),
	propertyNames: Schema.optional(Schema.Struct({ pattern: Pattern }))
});

const Positive = Schema.Number.check(Schema.isGreaterThan(0));
const DAY_BASES = ['CALENDAR_DAYS', 'WORKING_DAYS', 'YEAR', 'YEAR_REST_DAYS', 'HOUR'] as const;
const HOUR_BASES = ['CONTRACT_HOURS', 'CONTRACT_WEEKLY'] as const;
const BalanceWindow = Schema.Literals(['MONTH', 'YEAR']);
const Side = Schema.Literals(['ADD', 'DEDUCT']);
/** A balance a row posts to: the tax year's, or the month's with `period`. */
const Account = Schema.Struct({
	account: Schema.String,
	code: Schema.String,
	measure: Schema.String,
	operation: Schema.optional(Side),
	period: Schema.optional(Schema.Literal('MONTH'))
});
/** A row's citations. */
const Reference = Schema.Struct({
	title: Schema.String,
	locator: Schema.optional(Schema.String),
	url: Schema.optional(Schema.String),
	quote: Schema.optional(Schema.String),
	effective_from: Schema.optional(Schema.String)
});
/** The rows a rule or an effect reads before it runs: a layer per model. */
const Reads = Schema.Record(
	Schema.String,
	Schema.Struct({
		where: Schema.optional(JsonObject),
		limit: Schema.optional(Positive),
		fields: Schema.optional(Schema.Array(Schema.String))
	})
);
/** What every row but a subtotal says of itself. Its `lookup` is the constants its own formulas read. */
const described = {
	description: Schema.optional(Schema.String),
	lookup: Schema.optional(Lookup),
	references: Schema.optional(Schema.Array(Reference))
};

/**
 * A law's shape, written once: its blocks (`LawBlocks`) and a row of each family (`LawRows`). Saving a law reads the
 * folded law by it with `onExcessProperty: 'error'`, so a key it does not name and a value outside a closed set are
 * refused; a run reads its law as these types. A `lookup` stays open, the constants its own formulas read, but for the
 * keys the code reads by name against a closed set.
 *
 * The blocks: `lookup` holds the shared tables and constants formulas read, and the two declarations are what the law
 * asks of a person and of a company.
 */
export const LawBlocks = Schema.Struct({
	conversions: Schema.optional(
		Schema.Struct({
			// one arm a basis, so a value is read as its own arm alone: only the FIXED arm owns its divisor
			day: Schema.optional(
				Schema.Union([
					Schema.Struct({ basis: Schema.Literal('FIXED'), days: Positive }),
					...DAY_BASES.map((basis) => Schema.Struct({ basis: Schema.Literal(basis) }))
				]).annotate({ expected: `a basis of FIXED with its days, ${DAY_BASES.join(', ')}` })
			),
			hour: Schema.optional(
				Schema.Union([
					Schema.Struct({ basis: Schema.Literal('FIXED'), hours: Positive }),
					...HOUR_BASES.map((basis) => Schema.Struct({ basis: Schema.Literal(basis) }))
				]).annotate({ expected: `a basis of FIXED with its hours, ${HOUR_BASES.join(', ')}` })
			),
			proration: Schema.optional(Schema.Literals(['DAY_RATE', 'WORKING_DAYS', 'CALENDAR_DAYS'])),
			rounding: Schema.optional(RoundingConfig),
			/** `true` keeps each line's own subtotal; a subtotal's code posts every earlier period's arrears there. */
			back_pay: Schema.optional(Schema.Union([Schema.Literal(true), Schema.String])),
			paid_holidays_on_approved_unpaid_leave: Schema.optional(Schema.Boolean)
		})
	),
	ledger: Schema.optional(
		Schema.Struct({ ytd_scope: Schema.optional(Schema.Literals(['JURISDICTION', 'EMPLOYER'])) })
	),
	deduction_cap: Schema.optional(DeductionCap),
	lookup: Schema.optional(
		Schema.StructWithRest(
			Schema.Struct({
				constants: Schema.optional(Lookup),
				event_kinds: Schema.optional(Schema.Array(Schema.String))
			}),
			[Lookup]
		)
	),
	work_regions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
	employee_statutory_parameters: Schema.optional(Declared),
	entity_statutory_parameters: Schema.optional(Declared)
});
export type LawBlocks = typeof LawBlocks.Type;

/** A row of each family of a law, without its code: the code is the key it is held under. */
export const LawRows = {
	subtotal: Schema.Struct({
		name: Schema.optional(Schema.String),
		previous: Schema.optional(Schema.String),
		balance_window: Schema.optional(BalanceWindow),
		calculation: Schema.optional(Schema.String)
	}),
	allowance_catalog: Schema.Struct({
		...described,
		eligibility: Schema.optional(Schema.String),
		conversion: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String),
		include_in_rate: Schema.optional(Schema.Boolean)
	}),
	overtime_catalog: Schema.Struct({
		...described,
		eligibility: Schema.optional(Schema.String),
		conversion: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String),
		direction: Schema.optional(Side)
	}),
	statutory_contribution_catalog: Schema.Struct({
		...described,
		lookup: Schema.optional(
			Schema.StructWithRest(
				Schema.Struct({ below_zero: Schema.optional(Schema.Literal('REFUND')) }),
				[Lookup]
			)
		),
		kind: Schema.optional(Schema.Literals(['CONTRIBUTION', 'TAX'])),
		eligibility: Schema.optional(Schema.String),
		employee_amount: Schema.optional(Schema.String),
		employer_amount: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String),
		employer_cost_subtotal: Schema.optional(Schema.String),
		depends_on: Schema.optional(Schema.Array(Schema.String)),
		balance_window: Schema.optional(BalanceWindow),
		assessed: Schema.optional(Schema.Literals(['EARNED', 'PAID']))
	}),
	leave_catalog: Schema.Struct({
		...described,
		lookup: Schema.optional(
			Schema.StructWithRest(
				Schema.Struct({
					/** Left out, the row counts by the year: the calendar's, or the one `fiscal_year_start_month` opens. */
					window: Schema.optional(Schema.Literals(['SERVICE_YEAR', 'LIFETIME', 'EVENT'])),
					unit: Schema.optional(Schema.Literals(['DAY', 'CALENDAR_DAY', 'HOUR'])),
					proration: Schema.optional(Schema.Literal('COMPLETED_MONTHS')),
					eligibility: Schema.optional(
						Schema.StructWithRest(
							Schema.Struct({
								gender: Schema.optional(Schema.Literals(['MALE', 'FEMALE'])),
								/** One of the values the law's `marital_status` parameter declares. */
								marital_status: Schema.optional(Schema.String),
								engagement: Schema.optional(Schema.Literals(['PART_TIME', 'FULL_TIME']))
							}),
							[Lookup]
						)
					),
					accounts: Schema.optional(Schema.Array(Account))
				}),
				[Lookup]
			)
		),
		eligibility: Schema.optional(Schema.String),
		paid_share: Schema.optional(Schema.String),
		payout: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String)
	}),
	claim_catalog: Schema.Struct({
		...described,
		lookup: Schema.optional(
			Schema.StructWithRest(
				Schema.Struct({ window: Schema.optional(Schema.Literals(['SERVICE_YEAR', 'LIFETIME'])) }),
				[Lookup]
			)
		),
		eligibility: Schema.optional(Schema.String),
		conversion: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String)
	}),
	adhoc_catalog: Schema.Struct({
		...described,
		lookup: Schema.optional(
			Schema.StructWithRest(Schema.Struct({ accounts: Schema.optional(Schema.Array(Account)) }), [
				Lookup
			])
		),
		eligibility: Schema.optional(Schema.String),
		conversion: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String),
		direction: Schema.optional(Side),
		party: Schema.optional(Schema.Literals(['EMPLOYEE', 'EMPLOYER'])),
		off_cycle_eligible: Schema.optional(Schema.Boolean)
	}),
	loan_catalog: Schema.Struct({
		...described,
		eligibility: Schema.optional(Schema.String),
		subtotal: Schema.optional(Schema.String)
	}),
	work_event_catalog: Schema.Struct(described),
	workplace_case_catalog: Schema.Struct({ ...described, events: Schema.optional(Lookup) }),
	registered_rule: Schema.Struct({
		...described,
		target_collection: Schema.optional(Schema.String),
		events: Schema.optional(Schema.Array(Schema.Literals(['create', 'update', 'delete']))),
		order: Schema.optional(Schema.Number),
		reads: Schema.optional(Reads),
		condition: Schema.optional(Schema.String),
		validate: Schema.optional(Schema.String)
	}),
	registered_effect: Schema.Struct({
		...described,
		name: Schema.optional(Schema.String),
		source_collection: Schema.optional(Schema.String),
		events: Schema.optional(Schema.Array(Schema.Literals(['create', 'update', 'delete', 'exit']))),
		// an effect writes its records with one verb to one model: one that names neither would never write them
		target_collection: Schema.String.check(Schema.isNonEmpty()),
		target_action: Schema.Literals(['create', 'update', 'delete']),
		reads: Schema.optional(Reads),
		condition: Schema.optional(Schema.String),
		effects: Schema.optional(Schema.String)
	})
};
/** A row of a family as a law holds it. */
export type LawRow<F extends keyof typeof LawRows> = (typeof LawRows)[F]['Type'];
