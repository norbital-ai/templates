// Thin CEL expression evaluator, monthly commission DB reader, and commission rule write-guard I/O adapter.
import { BigDecimal, Context, Effect, Layer, Predicate, Result } from 'effect';
import {
	compile,
	context,
	evaluate,
	formula,
	type BodyError,
	type Id,
	type PlainDate,
	type WriteCtx
} from '@norbital-ai/fuselage';
import {
	DECIMAL_ZERO,
	formatDecimalFixed,
	formatDecimalPlain,
	parseDecimalUnsafe
} from '@norbital-ai/fuselage/pure';
import type { Reader } from '../reads/io.js';
import type { Floor } from '../commercial/+service.js';
import { readAllPages, readNamed, type ReportRowsChanged } from '../trade_reports/io.js';
import {
	commissionExpressionLengthFault,
	commissionReceipts,
	commissionRows,
	computeBasisQuantity,
	computeCommissionSpread,
	matchedPaymentsWhere,
	orderFloorScope,
	sellersOf,
	validateCommissionRuleBatch,
	type CommissionBook,
	type CommissionEvalResult,
	type CommissionFacts,
	type DatedCommissionRule,
	type MonthCommission,
	type ReportOrder
} from './+service.js';

// ── CEL expression compilation & evaluation ──

const toBigDecimal = (value: unknown): BigDecimal.BigDecimal =>
	Predicate.hasProperty(value, 'value') && BigDecimal.isBigDecimal(value.value)
		? value.value
		: typeof value === 'bigint'
			? BigDecimal.fromBigInt(value)
			: typeof value === 'number'
				? BigDecimal.fromNumberUnsafe(value)
				: BigDecimal.fromStringUnsafe(String(value));

const numeric = { kind: 'decimal' } as const;
const optionalNumeric = { kind: 'decimal', optional: true } as const;
const textKind = { kind: 'text' } as const;

const commissionCelContext = context(
	{
		quantity: numeric,
		net: numeric,
		floor_net: optionalNumeric,
		basis_quantity: optionalNumeric,
		spread: optionalNumeric,
		product: { kind: 'object', fields: { code: textKind, name: textKind, unit: textKind } },
		order: {
			kind: 'object',
			fields: { currency: textKind, ordered_on: textKind, party_code: textKind }
		},
		rule: { kind: 'object', fields: { fixed_rate: numeric, spread_pct: numeric } },
		params: { kind: 'record', of: numeric }
	},
	{
		functions: {
			min: {
				signature: 'min(dyn, dyn): Decimal',
				fn: (a: unknown, b: unknown) =>
					BigDecimal.isLessThanOrEqualTo(toBigDecimal(a), toBigDecimal(b)) ? a : b
			},
			max: {
				signature: 'max(dyn, dyn): Decimal',
				fn: (a: unknown, b: unknown) =>
					BigDecimal.isGreaterThanOrEqualTo(toBigDecimal(a), toBigDecimal(b)) ? a : b
			}
		}
	}
);

export function commissionContext(values: CommissionFacts) {
	const basisQty = computeBasisQuantity(values.quantity, values.factor);
	const spread = computeCommissionSpread(
		values.net,
		values.quantity,
		values.floor_net,
		values.factor,
		18
	);
	return {
		quantity: BigDecimal.fromStringUnsafe(values.quantity),
		net: BigDecimal.fromStringUnsafe(values.net),
		floor_net: values.floor_net === null ? null : BigDecimal.fromStringUnsafe(values.floor_net),
		basis_quantity:
			basisQty === null ? null : BigDecimal.fromStringUnsafe(formatDecimalPlain(basisQty)),
		spread: spread === null ? null : BigDecimal.fromStringUnsafe(formatDecimalFixed(spread, 18)),
		product: { code: values.product_code, name: values.product_name, unit: values.unit },
		order: {
			currency: values.currency,
			ordered_on: values.ordered_on,
			party_code: values.party_code
		},
		rule: {
			fixed_rate: BigDecimal.fromStringUnsafe(values.fixed_rate),
			spread_pct: BigDecimal.fromStringUnsafe(values.spread_pct)
		},
		params: Object.fromEntries(
			values.parameters.map((p): [string, BigDecimal.BigDecimal] => [
				p.name,
				BigDecimal.fromStringUnsafe(p.value)
			])
		)
	};
}

export const commissionFault = (source: string, result: 'bool' | 'money') =>
	commissionExpressionLengthFault(source) ?? formula(commissionCelContext, result)(source);

function evalBoolCel(
	source: string,
	values: ReturnType<typeof commissionContext>
):
	| { readonly ok: true; readonly value: boolean }
	| {
			readonly ok: false;
			readonly phase: 'eligibility_compile' | 'eligibility_eval';
			readonly error: string;
	  } {
	const compiled = compile(commissionCelContext, source, 'bool');
	if ('error' in compiled)
		return { ok: false, phase: 'eligibility_compile', error: compiled.error };
	const evaluated = Result.try({
		try: () => evaluate(compiled, values),
		catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
	});
	if (Result.isFailure(evaluated))
		return { ok: false, phase: 'eligibility_eval', error: evaluated.failure };
	return { ok: true, value: evaluated.success };
}

function evalMoneyCel(
	source: string,
	values: ReturnType<typeof commissionContext>
):
	| { readonly ok: true; readonly value: BigDecimal.BigDecimal }
	| {
			readonly ok: false;
			readonly phase: 'amount_compile' | 'amount_eval';
			readonly error: string;
	  } {
	const compiled = compile(commissionCelContext, source, 'money');
	if ('error' in compiled) return { ok: false, phase: 'amount_compile', error: compiled.error };
	const evaluated = Result.try({
		try: () => evaluate(compiled, values),
		catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
	});
	if (Result.isFailure(evaluated))
		return { ok: false, phase: 'amount_eval', error: evaluated.failure };
	return { ok: true, value: evaluated.success };
}

export function evaluateCommission(
	eligibility: string,
	amount: string,
	facts: CommissionFacts
): CommissionEvalResult {
	const values = commissionContext(facts);
	const eligible = evalBoolCel(eligibility, values);
	if (!eligible.ok) return eligible;
	if (!eligible.value) return { ok: true, eligible: false, amount: DECIMAL_ZERO };
	const computed = evalMoneyCel(amount, values);
	if (!computed.ok) return computed;
	return {
		ok: true,
		eligible: true,
		amount: parseDecimalUnsafe(BigDecimal.format(computed.value))
	};
}

// ── Monthly commission DB reader ──

const orderFloors = <E>(
	reader: Reader<E>,
	orders: readonly ReportOrder[],
	warehouses: CommissionBook['warehouses'],
	pageLimit: number
): Effect.Effect<readonly Floor[], E | ReportRowsChanged> => {
	const scope = orderFloorScope(orders, warehouses);
	if (scope === null) return Effect.succeed([]);
	return readNamed(scope.products, (batch, page) =>
		reader.query.pricing_floors({
			name: 'book',
			where: {
				product: { in: batch },
				currency: { in: [...scope.currencies] },
				group_code: { in: [...scope.groups] },
				effective_on: { lte: scope.latest }
			},
			limit: Math.max(pageLimit, 1),
			...page
		})
	);
};

export const readCommission = <E>(
	reader: Reader<E>,
	period: PlainDate,
	{ owner, limit = 500 }: { readonly owner?: Id<'sys_user'> | null; readonly limit?: number } = {}
) =>
	Effect.gen(function* () {
		const { query } = reader;
		const [rules, profiles, users, warehouses, matched] = yield* Effect.all(
			[
				readAllPages((after) =>
					query.commission_rules({ name: 'default', limit, ...(after ? { after } : {}) })
				),
				readAllPages((after) =>
					query.user_profiles({
						name: 'employees',
						where: { kingdee_employee_id: { is_null: false } },
						limit,
						...(after ? { after } : {})
					})
				),
				readAllPages((after) =>
					query.sys_user({ name: 'directory', limit, ...(after ? { after } : {}) })
				),
				readAllPages((after) =>
					query.warehouses({ name: 'row', limit, ...(after ? { after } : {}) })
				),
				readAllPages((after) =>
					query.source_payments({
						name: 'matched',
						as_of: 'approved',
						where: matchedPaymentsWhere(period),
						limit,
						...(after ? { after } : {})
					})
				)
			],
			{ concurrency: 'unbounded' }
		);
		const ids = [...new Set(matched.flatMap((payment) => payment.invoice ?? []))];
		const owing = [...new Set(matched.flatMap((payment) => payment.order?.id ?? []))];
		const [orders, invoices, payments, facts] = yield* Effect.all(
			[
				readNamed(owing, (batch, page) =>
					query.orders({
						name: 'commission',
						as_of: 'approved',
						where: { id: { in: batch } },
						limit,
						...page
					})
				),
				readNamed(ids, (batch, page) =>
					query.transactions({
						name: 'commission',
						where: { id: { in: batch }, kind: { eq: 'invoice' }, status: { eq: 'issued' } },
						limit,
						...page
					})
				),
				readNamed(ids, (batch, page) =>
					query.source_payments({
						name: 'row',
						where: {
							active: { eq: true },
							kind: { in: ['receipt', 'refund'] },
							invoice: { in: batch }
						},
						limit,
						...page
					})
				),
				readNamed(owing, (batch, page) =>
					query.trade_lines({
						name: 'commission',
						where: {
							direction: { eq: 'sales' },
							kind: { eq: 'invoice' },
							order: { in: batch }
						},
						limit,
						...page
					})
				)
			],
			{ concurrency: 4 }
		);
		const receipts = commissionReceipts(
			{
				invoices,
				payments,
				facts,
				orders,
				sellers: sellersOf(profiles),
				book: {
					rules,
					warehouses,
					floors: yield* orderFloors(reader, orders, warehouses, limit)
				}
			},
			evaluateCommission
		).filter((receipt) => receipt.period === period && (!owner || receipt.owner === owner));
		const book: MonthCommission = { receipts, rows: commissionRows(receipts, users) };
		return book;
	});

// ── Commission rule non-overlap write guard ──

export type CommissionRuleWriteCtx = Pick<WriteCtx<'commission_rules'>, 'query' | 'refuse'>;

export interface CommissionRuleServiceShape {
	readonly assertNonOverlapping: (
		batch: readonly { readonly row: number; readonly rule: DatedCommissionRule }[]
	) => Effect.Effect<void, BodyError>;
}

export class CommissionRuleService extends Context.Service<
	CommissionRuleService,
	CommissionRuleServiceShape
>()('trade/CommissionRuleService') {}

export const CommissionRuleServiceLive = (ctx: CommissionRuleWriteCtx) =>
	Layer.succeed(CommissionRuleService, {
		assertNonOverlapping: Effect.fnUntraced(function* (
			batch: readonly { readonly row: number; readonly rule: DatedCommissionRule }[]
		) {
			const currencies = [...new Set(batch.map(({ rule }) => rule.currency))];
			if (currencies.length === 0) return;
			const existing = yield* ctx.query.commission_rules({
				name: 'default',
				where: { currency: { in: currencies } },
				as_of: 'write',
				limit: 2000
			});
			const check = validateCommissionRuleBatch(existing.rows, batch);
			if (check === null) return;
			if (check.fault.kind === 'date_order') {
				return yield* ctx.refuse('errors.commission_date_order', {
					row: check.row,
					field: 'effective_until'
				});
			}
			return yield* ctx.refuse('errors.commission_overlap', {
				row: check.row,
				field: 'effective_on',
				values: { from: check.fault.from, to: check.fault.to, other: check.fault.other }
			});
		})
	});

export const withCommissionRules = <A, E>(
	ctx: CommissionRuleWriteCtx,
	program: Effect.Effect<A, E, CommissionRuleService>
) => Effect.provide(program, CommissionRuleServiceLive(ctx));
