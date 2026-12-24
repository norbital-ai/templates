// A workspace with Kingdee's stock of one product, and orders written against it.
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, SUPPLIER, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

export const WEST = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
export const TODAY = PlainDate.make('2026-10-10');
export const TOMORROW = PlainDate.make('2026-10-11');
export const NEXT_WEEK = PlainDate.make('2026-10-17');
export const LAST_WEEK = PlainDate.make('2026-10-03');
/** Kingdee's stock of the product in a warehouse, read just now. */
export const stock = (t: T, on_hand: string, warehouse_code = 'WEST') =>
	Effect.gen(function* () {
		yield* businessRows(t, 'stock_snapshots', [
			{
				external_code: `lot-${warehouse_code}`,
				product_code: 'RESIN-A',
				warehouse_code,
				lot_number: 'LOT-1',
				unit: 'kg',
				on_hand,
				as_of: t.clock.now()
			}
		]);
		yield* t.db.write({
			text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
			params: [JSON.stringify({ [feeds.stock]: t.clock.now(), [feeds.commitments]: t.clock.now() })]
		});
	});
/**
 * The one warehouse of a region of its own, by its code: a test that shares its workspace counts there only its own
 * goods. Its stock is `stock(t, on_hand, code)`.
 */
export const region = (t: T, code: string, name = code) =>
	Effect.gen(function* () {
		yield* businessRows(t, 'warehouses', [
			{
				external_code: code,
				source_number: `WH-${code}`,
				name: `${name} warehouse`,
				group_code: code,
				group_name: `${name} region`,
				active: true,
				source_updated_at: '2026-10-09T00:00:00Z'
			}
		]);
		const { warehouses } = yield* (yield* t.as(t.admin)).query({
			warehouses: { where: { external_code: { eq: code } }, fields: ['id'], limit: 1 }
		});
		const [found] = warehouses.rows;
		if (!found) throw new Error(`Expected the ${code} warehouse`);
		return found.id;
	});
/** A warehouse of another region. */
export const east = (t: T) => region(t, 'EAST', 'East');
/** An order of one batch holding one line. */
export const orderOf = (
	quantity: string,
	due: PlainDate,
	over: {
		direction?: 'sales' | 'purchasing';
		warehouse?: Id<'warehouses'> | null;
		reserved?: string;
	} = {}
) => {
	const { direction = 'sales', warehouse = WEST, reserved } = over;
	return {
		direction,
		party: direction === 'sales' ? CUSTOMER : SUPPLIER,
		warehouse,
		currency: 'SGD' as const,
		payment_terms: NET30,
		estimated_delivery_date: due,
		groups: [{ sequence: 1, estimated_delivery_date: due }],
		lines: [
			{
				batch_sequence: 1,
				product: PRODUCT,
				quantity,
				unit_price: '4',
				tax_rate: '9',
				...(reserved === undefined ? {} : { reserved })
			}
		]
	};
};
/** A commercial manager: their own sales orders are written at once, with nobody to approve them. */
export const seller = (t: T, name = 'holder') =>
	t.as(t.member(['manager'], { teams: ['commercial_managers'], email: `${name}@test.example` }));
export type Actor = Effect.Success<ReturnType<typeof seller>>;
export const place = (as: Actor, ...order: Parameters<typeof orderOf>) =>
	as
		.act({ 'orders.create': [orderOf(...order)] })
		.pipe(Effect.map((outcome) => committed(outcome).of('orders').id));
