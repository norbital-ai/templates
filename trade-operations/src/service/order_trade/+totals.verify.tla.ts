// Direct-import formal verification of `./+service.ts` order totals aggregation and read filter builder.
import { PlainDate } from '@norbital-ai/fuselage/pure';
import { orderTotals, tradedOrdersWhere, type OrderScope } from './+service.ts';

type Locale = 'en' | 'zh';
type Dir = 'sales' | 'purchasing';

let scope: OrderScope = 'active';
let locale: Locale = 'en';
let direction: Dir = 'sales';
let ranged = true;

export function setScopeCase(s: OrderScope, d: Dir) {
	scope = s;
	direction = d;
	locale = 'en';
	ranged = true;
}

export function setLocaleRangeCase(l: Locale, r: boolean) {
	scope = 'active';
	direction = 'sales';
	locale = l;
	ranged = r;
}

/** `tradedOrdersWhere` preserves direction/scope/date filters and `orderTotals` combines kg+t into display tonnes without mixing currencies. */
export function orderTotalsAggregationSound() {
	const from = PlainDate.make('2026-06-01');
	const until = PlainDate.make('2026-07-01');
	const where = tradedOrdersWhere(direction, ranged ? { from, until } : null, scope);
	if (where.direction.eq !== direction || where.voided.eq !== false) return false;
	if (
		ranged &&
		(!('ordered_on' in where) || where.ordered_on.gte !== from || where.ordered_on.lt !== until)
	)
		return false;
	if (!ranged && 'ordered_on' in where) return false;

	const result = orderTotals(
		{ count: 2 },
		{
			rows: [
				{
					key: { unit: 'kg', currency: 'CNY' },
					sum: { quantity: '1500', total: '100.50' }
				},
				{
					key: { unit: 't', currency: 'CNY' },
					sum: { quantity: '2.5', total: '200.25' }
				},
				{ key: { unit: 'box', currency: 'JPY' }, sum: { quantity: '10', total: '500' } }
			]
		},
		locale
	);
	if (result.orders !== 2) return false;
	const expectedMassUnit = locale === 'zh' ? '吨' : 'MT';
	const mass = result.quantity.find((q) => q.unit === expectedMassUnit);
	const boxes = result.quantity.find((q) => q.unit === 'box');
	const cny = result.amount.find((a) => a.currency === 'CNY');
	const jpy = result.amount.find((a) => a.currency === 'JPY');
	return (
		mass?.quantity === '4.000' &&
		boxes?.quantity === '10.000' &&
		cny?.amount === '300.75' &&
		jpy?.amount === '500'
	);
}
