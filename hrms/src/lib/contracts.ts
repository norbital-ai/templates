import { type BigDecimal, Schema } from 'effect';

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

export type Phase = 'CALCULATION' | 'EXPORT';
const CALCULATION_ROOTS = [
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
] as const;
/** Parse-time and run-time expression access is limited to these actual PIT inputs. */
export const PHASE_ROOTS: Readonly<Record<Phase, readonly string[]>> = {
	CALCULATION: CALCULATION_ROOTS,
	EXPORT: [
		'company',
		'employee',
		'contract',
		'slips',
		'entries',
		'totals',
		'rows',
		'items',
		'item',
		'index',
		'count',
		'key',
		'generated_at',
		'currency',
		'lookup'
	]
};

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
	const constants = isPlainObject(lookup.constants) ? lookup.constants : {};
	const conversions = isPlainObject(settings.conversions) ? settings.conversions : {};
	const day = isPlainObject(conversions.day) ? conversions.day : null;
	const hour = isPlainObject(conversions.hour) ? conversions.hour : null;
	const rounding =
		conversions.rounding == null
			? ({ mode: 'HALF_UP', scale: 2, day_rate: 'RATE' } as const)
			: Schema.decodeUnknownSync(RoundingConfig)(conversions.rounding);
	const ledger = isPlainObject(settings.ledger) ? settings.ledger : {};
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
		deduction_cap: isPlainObject(settings.deduction_cap) ? settings.deduction_cap : null
	};
};
const isPlainObject = (value: unknown): value is Lookup =>
	value !== null && typeof value === 'object' && !Array.isArray(value);
