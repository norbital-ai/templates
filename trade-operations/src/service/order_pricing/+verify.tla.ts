// Direct-import formal verification of Trade Operations `src/service/order_pricing/+service.ts`.
// Proves line pricing, floor enforcement, shipped-quantity protection, ended- and archived-order locking, and reservation
// guards: what holds back a person's write lets Kingdee's feed in, and a missing order refuses both.
import { PlainDate, formatDecimalPlain, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import {
	buildFloorScopes,
	evaluateOrderLineBatch,
	evaluateReserveRefusal,
	planPricingLookups,
	planSalesFloorLookups,
	reservedAfter,
	sameDecimalText,
	within
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};
const isTestLedger = (raw: string): raw is InstanceId<'kingdee'> => raw.length > 0;
const testLedger = (raw: string): InstanceId<'kingdee'> => {
	if (!isTestLedger(raw)) throw new RangeError('Empty test ledger');
	return raw;
};

type PriceCase = 'valid' | 'below_floor' | 'under_shipped' | 'ended' | 'archived' | 'missing';
/** `agent`: a system actor that follows no Kingdee change. */
type Writer = 'person' | 'feed' | 'agent';
type ReserveCase = 'valid' | 'above_open' | 'wrong_owner';

let priceCase: PriceCase = 'valid';
let writer: Writer = 'person';
let reserveCase: ReserveCase = 'valid';

export function setPricingCase(p: PriceCase, w: Writer, r: ReserveCase) {
	priceCase = p;
	writer = w;
	reserveCase = r;
}

/** Order line pricing validation, floor enforcement, and reservation ownership guards hold in every state. */
export function orderLinePricingAndReservationSound() {
	if (!sameDecimalText('10.00', '10') || sameDecimalText('10', '11')) return false;

	const ledger = testLedger('k1');
	const orderId = testId<'orders'>('ord-1');
	const prodId = testId<'products'>('prod-1');
	const whId = testId<'warehouses'>('wh-1');
	const ownerId = testId<'sys_user'>('u-owner');
	const otherId = testId<'sys_user'>('u-other');
	const day = PlainDate.make('2026-04-10');

	const order = {
		id: orderId,
		archived: priceCase === 'archived',
		linked: true,
		source_order_key: 'local-1',
		ledger,
		direction: 'sales' as const,
		currency: 'CNY' as const,
		tax_inclusive: true,
		ordered_on: day,
		warehouse: whId,
		kingdee:
			priceCase === 'ended'
				? {
						status: 'issued' as const,
						closed: true,
						owner_verified: true,
						exchange_rate: '1',
						fid: 'f1',
						reference: 'SO-1',
						version: '1'
					}
				: null
	};

	const res = evaluateOrderLineBatch({
		lines: [
			{
				order: orderId,
				group: null,
				batch_sequence: null,
				product: prodId,
				cells: {
					quantity:
						priceCase === 'under_shipped' ? '3.000' : priceCase === 'ended' ? '11.000' : '10.000',
					unit_price: priceCase === 'below_floor' ? '50.0000' : '113.0000',
					discount_pct: '0',
					tax_rate: '13'
				},
				before: {
					product: prodId,
					product_code: 'SKU-1',
					product_name: 'Resin',
					product_spec: null,
					unit: 'kg',
					quantity: '10.000',
					unit_price: '113.0000',
					discount_pct: '0',
					tax_rate: '13',
					packaging: null,
					purchase_order: null,
					purchase_order_line: null,
					purchase_order_no: null,
					shipped_quantity: '5.000',
					source_entry_id: null,
					group: null
				}
			}
		],
		isSystemActor: writer !== 'person',
		passesArchive: writer === 'feed',
		refuseBelow: writer === 'person',
		orderById: new Map(priceCase === 'missing' ? [] : [[orderId, order]]),
		productById: new Map([
			[
				prodId,
				{
					id: prodId,
					active: true,
					source: ledger,
					unit: 'kg',
					tax_rate: '13',
					external_code: 'SKU-1',
					name: 'Resin',
					spec: null
				}
			]
		]),
		groupById: new Map(),
		groupByOrderSeq: new Map(),
		warehouseGroupById: new Map([[whId, 'SOUTH']]),
		floors: [
			{
				product: prodId,
				currency: 'CNY',
				group_code: 'SOUTH',
				effective_on: day,
				unit: 'kg',
				floor_net: '90.00000000'
			}
		]
	});

	const refused =
		priceCase === 'missing' || (priceCase === 'archived' && writer !== 'feed')
			? 'errors.order_archived'
			: writer !== 'person'
				? null
				: priceCase === 'ended'
					? 'errors.kingdee_ended'
					: priceCase === 'under_shipped'
						? 'errors.quantity_shipped'
						: priceCase === 'below_floor'
							? 'errors.floor_below'
							: null;
	if (refused !== null) {
		if (res.ok || res.key !== refused) return false;
	} else if (!res.ok || res.rows.length !== 1) return false;
	else if (
		(priceCase === 'valid' || priceCase === 'archived') &&
		(res.rows[0]?.quantity !== '10.000' || res.rows[0]?.total !== '1130.00')
	)
		return false;

	const kept = reservedAfter({
		quantity: '10.000',
		shipped_quantity: '4.000',
		line_closed: false,
		reserved: reserveCase === 'above_open' ? '8.000' : '4.000'
	});
	if (formatDecimalPlain(within(kept, kept)) !== formatDecimalPlain(kept)) return false;
	if (formatDecimalPlain(kept) !== (reserveCase === 'above_open' ? '6' : '4')) return false;

	const refusal = evaluateReserveRefusal({
		actorMemberId: reserveCase === 'wrong_owner' ? otherId : ownerId,
		order: { direction: 'sales', owner: ownerId, kingdee: null },
		beforeReserved: reserveCase === 'wrong_owner' ? '5.000' : '2.000',
		afterReserved: reserveCase === 'above_open' ? '8.000' : '4.000',
		kept
	});
	if (reserveCase === 'above_open' && refusal !== 'errors.reserve_above_open') return false;
	if (reserveCase === 'wrong_owner' && refusal !== 'errors.reserve_owner_only') return false;
	if (reserveCase === 'valid' && refusal !== null) return false;

	// Pricing lookup planning and floor-scope projection invariants
	const grpId = testId<'order_groups'>('grp-1');
	const poOrderId = testId<'orders'>('po-1');
	const lookupLines = [
		{
			order: orderId,
			group: priceCase === 'valid' ? grpId : null,
			batch_sequence: priceCase === 'ended' ? 1 : null,
			product: prodId,
			cells: { quantity: '10.000', unit_price: '113.0000', discount_pct: '0', tax_rate: '13' },
			before: null
		}
	];
	const lookups = planPricingLookups(lookupLines);
	if (lookups.orderIds.length !== 1 || lookups.productIds.length !== 1) return false;
	if (lookups.needGroups !== (priceCase === 'valid' || priceCase === 'ended')) return false;

	const floorLookups = planSalesFloorLookups([
		order,
		{ ...order, id: poOrderId, direction: 'purchasing' as const }
	]);
	if (floorLookups.salesOrders.length !== 1 || floorLookups.warehouseIds.length !== 1) return false;

	const scopes = buildFloorScopes({
		salesOrders: floorLookups.salesOrders,
		lines: lookupLines,
		warehouseGroupById: new Map([[whId, priceCase === 'archived' ? null : 'SOUTH']])
	});
	if (priceCase === 'archived' && scopes.length !== 0) return false;
	if (
		priceCase !== 'archived' &&
		(scopes.length !== 1 || scopes[0]?.group_code !== 'SOUTH' || scopes[0]?.products[0] !== prodId)
	)
		return false;

	return true;
}
