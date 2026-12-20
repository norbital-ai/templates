// What a confirmed sale earns its salesperson.
import { BigDecimal, Option } from 'effect';
import { type Row } from '@norbital-ai/fuselage';
import { cashPortion, type CashShare } from '../commission-cash.js';
import {
	commissionContext,
	evaluateCommission,
	DEFAULT_COMMISSION_EXPRESSION,
	COMMISSION_ENGINE
} from '../commission-expressions.js';
import { floorFor, floorNetInUnit, unitRatio } from '../commercial.js';
import { currencyDigits } from '../purchase-listing.js';

/** The order fields the commission and report helpers read. */
export const reportFields = [
	'number',
	'direction',
	'linked',
	'owner',
	'warehouse',
	'currency',
	'ordered_on',
	'commission'
] as const;
const reportLineFields = [
	'product',
	'product_code',
	'product_name',
	'unit',
	'quantity',
	'net',
	'floor_net'
] as const;
/** The order layers the commission and sales helpers read: its party's code and its lines. */
export const reportLayers = {
	party: { fields: ['external_code'] },
	lines: { fields: reportLineFields }
} as const;
export type ReportOrder = Pick<Row<'orders'>, 'id' | (typeof reportFields)[number]> &
	Partial<Pick<Row<'orders'>, 'kingdee'>> & {
		readonly party: Pick<Row<'parties'>, 'external_code'> | null;
		readonly lines: readonly Pick<Row<'order_lines'>, 'id' | (typeof reportLineFields)[number]>[];
	};
export const commissionFloorFields = [
	'product',
	'group_code',
	'currency',
	'effective_on',
	'unit',
	'floor_net'
] as const;
export type CommissionFloor = Pick<Row<'pricing_floors'>, (typeof commissionFloorFields)[number]>;
export type CommissionFloorBook = {
	readonly planStarts?: ReadonlyMap<string, string>;
	readonly floors: readonly CommissionFloor[];
	readonly warehouses: readonly Pick<Row<'warehouses'>, 'id' | 'group_code'>[];
};
export const commissionFactFields = [
	'external_code',
	'order',
	'order_line',
	'reference',
	'dated_on',
	'unit',
	'quantity',
	'currency',
	'net',
	'tax'
] as const;
/** An invoice line of a sale, as commission reads it. */
export type CommissionFact = Pick<
	Row<'trade_lines'>,
	'id' | Exclude<(typeof commissionFactFields)[number], 'external_code' | 'tax'>
> & { readonly cash?: CashShare };
const sameUnit = (a: string, b: string) => {
	if (a === b) return true;
	if (a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase())
		return true;
	const ratio = unitRatio(a, b);
	return ratio !== null && BigDecimal.equals(ratio, BigDecimal.fromBigInt(1n));
};
/** Commission per line of a confirmed sales order: its quoted lines, or the `actual` source facts against them. */
export function commissionLines(
	order: ReportOrder,
	actual?: readonly CommissionFact[],
	book?: CommissionFloorBook
) {
	if (order.direction !== 'sales' || !order.linked) return [];
	const rule = order.commission;
	const entries = actual
		? actual.map((fact) => ({
				line: order.lines.find((line) => line.id === fact.order_line),
				fact
			}))
		: order.lines.map((line) => ({ line, fact: undefined }));
	return entries.map(({ line, fact }) => {
		const orderLine = line?.id ?? fact?.order_line;
		const rawQuantity = fact?.quantity ?? line?.quantity;
		if (orderLine === undefined || orderLine === null || rawQuantity === undefined)
			throw new Error('No commission source line');
		const base = {
			order_line: orderLine,
			product: line?.product_name ?? '',
			quantity: rawQuantity,
			basis_unit: rule?.basis_unit ?? '',
			spread: null,
			amount: null
		};
		// Routing a fallback order never establishes the beneficiary of a commission.
		if (order.kingdee && order.kingdee.owner_verified !== true)
			return { ...base, reason: 'owner_unverified' as const };
		if (
			!line ||
			(fact &&
				(fact.net === null || !sameUnit(fact.unit, line.unit) || fact.currency !== order.currency))
		)
			return { ...base, reason: 'expression_error' as const };
		if (!rule) return { ...base, reason: 'rule_missing' as const };
		const quantity = fact
			? BigDecimal.format(BigDecimal.abs(BigDecimal.fromStringUnsafe(fact.quantity)))
			: line.quantity;
		const factNet = fact?.net;
		if (fact && factNet == null) return { ...base, reason: 'expression_error' as const };
		const net =
			factNet == null
				? line.net
				: BigDecimal.format(BigDecimal.abs(BigDecimal.fromStringUnsafe(factNet)));
		const groupCode = book
			? book.warehouses.find((w) => w.id === order.warehouse)?.group_code
			: undefined;
		const resolvedFloor = book ? floorFor(order, groupCode, line, book.floors) : undefined;
		const floorNet = book
			? resolvedFloor
				? floorNetInUnit(resolvedFloor, line.unit)
				: null
			: line.floor_net;
		if (rule.engine_version && rule.engine_version !== COMMISSION_ENGINE)
			return { ...base, reason: 'expression_error' as const };
		const parameters = rule.parameters ?? [];
		if (
			[quantity, net, rule.fixed_rate, rule.spread_pct, ...parameters.map((p) => p.value)].some(
				(value) => Option.isNone(BigDecimal.fromString(value))
			) ||
			(floorNet !== null && Option.isNone(BigDecimal.fromString(floorNet)))
		)
			return { ...base, reason: 'expression_error' as const };
		const ratio = rule.basis_unit ? unitRatio(line.unit, rule.basis_unit) : null;
		const factor = ratio && BigDecimal.isPositive(ratio) ? BigDecimal.format(ratio) : null;
		const context = commissionContext({
			quantity,
			net,
			floor_net: floorNet,
			factor,
			product_code: line.product_code,
			product_name: line.product_name,
			unit: line.unit,
			currency: order.currency,
			ordered_on: order.ordered_on,
			party_code: order.party?.external_code ?? '',
			fixed_rate: rule.fixed_rate,
			spread_pct: rule.spread_pct,
			parameters
		});
		const evaluated = evaluateCommission(
			rule.eligibility_expression ?? 'true',
			rule.amount_expression ?? DEFAULT_COMMISSION_EXPRESSION,
			context
		);
		if (!evaluated.ok) {
			const isDefaultExpr =
				!rule.amount_expression || rule.amount_expression === DEFAULT_COMMISSION_EXPRESSION;
			const reason =
				evaluated.phase === 'amount_eval' && isDefaultExpr
					? !floorNet
						? ('floor_missing' as const)
						: !factor
							? ('unit_mismatch' as const)
							: ('expression_error' as const)
					: ('expression_error' as const);
			return { ...base, reason };
		}
		const qtyBd = BigDecimal.fromStringUnsafe(quantity);
		const spread =
			floorNet && factor && BigDecimal.isPositive(qtyBd)
				? BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.divideUnsafe(
								BigDecimal.subtract(
									BigDecimal.scale(
										BigDecimal.round(
											BigDecimal.divideUnsafe(BigDecimal.fromStringUnsafe(net), qtyBd),
											{ scale: 18 }
										),
										18
									),
									BigDecimal.fromStringUnsafe(floorNet)
								),
								BigDecimal.fromStringUnsafe(factor)
							),
							{ scale: 8 }
						),
						8
					)
				: null;
		const negative =
			fact !== undefined &&
			(BigDecimal.isNegative(BigDecimal.fromStringUnsafe(fact.quantity)) ||
				(fact.net !== null && BigDecimal.isNegative(BigDecimal.fromStringUnsafe(fact.net))));
		const digits = currencyDigits(order.currency);
		const full = BigDecimal.scale(
			BigDecimal.round(negative ? BigDecimal.negate(evaluated.amount) : evaluated.amount, {
				scale: digits,
				mode: 'half-from-zero'
			}),
			digits
		);
		return {
			...base,
			spread,
			amount: fact?.cash ? cashPortion(full, fact.cash, digits) : full,
			reason: evaluated.eligible ? ('resolved' as const) : ('ineligible' as const)
		};
	});
}
