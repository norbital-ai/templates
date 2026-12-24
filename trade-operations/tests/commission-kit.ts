import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { fixtureId } from './test-runtime.js';
import { confirm, draft, PRODUCT, type T } from './kit.js';
import { committed } from '@norbital-ai/fuselage-cli/test';
/** The SGD commission rule and the product's WEST floor: once per workspace. */
export const commissionRule = Effect.fnUntraced(function* (t: T) {
	const as = yield* t.as(t.admin);
	const rule = committed(
		yield* as.act({
			'commission_rules.create': [
				{
					currency: 'SGD',
					effective_on: PlainDate.make('2026-01-01'),
					basis_unit: 't',
					fixed_rate: '10',
					spread_pct: '20'
				}
			]
		})
	).of('commission_rules').id;
	const floor = committed(
		yield* as.act({
			'pricing_floors.create': [
				{
					product: PRODUCT,
					currency: 'SGD',
					group_code: 'WEST',
					effective_on: PlainDate.make('2026-01-01'),
					unit: 'kg',
					floor_price: '1',
					tax_inclusive: false
				}
			]
		})
	).of('pricing_floors').id;
	return { rule, floor };
});
/** The WEST warehouse the product's commission floor applies at. */
export const WEST = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
/** A new salesperson's 1,000 kg sale at the WEST warehouse, sealed unless `confirmOrder` is false. */
export const commissionSale = Effect.fnUntraced(function* (t: T, confirmOrder = true) {
	const as = yield* t.as(t.admin);
	const sales = t.member(['sales']);
	const own = yield* draft(t, 'sales', fixtureId('sys_user', sales.id), undefined, WEST);
	committed(
		yield* as.act({
			'order_lines.update': [
				{ target: yield* t.target('order_lines', own.line), set: { quantity: '1000' } }
			]
		})
	).of('order_lines');
	if (confirmOrder) yield* confirm(t, own.order);
	return { sales, own };
});
