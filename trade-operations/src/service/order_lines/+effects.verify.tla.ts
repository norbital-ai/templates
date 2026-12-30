// Direct-import formal verification of `src/service/order_lines/+service.ts` effect/notice/reconciliation rules.
// Proves edit/create notice building, header-merge deduplication, synced PO-no change selection,
// retry-idempotent reservation lowering, and edge-triggered over-shipped notifications.
import { Instant, PlainDate, formatDecimalPlain, type Id } from '@norbital-ai/fuselage/pure';
import {
	BROUGHT_IN_MS,
	RECENT_DAYS,
	buildLineCreateEvents,
	buildLineEditEvents,
	buildOverShippedEvents,
	collectLineEditNoticeTargets,
	computeLoweredReservationCaps,
	planReservationLoweringUpdates,
	selectSyncedPurchaseOrderNoChanges
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type EffectScenario =
	'ship_partial' | 'close_line' | 'over_ship' | 'already_over' | 'header_merged';

let effectScenario: EffectScenario = 'ship_partial';

export function setEffectScenario(e: EffectScenario) {
	effectScenario = e;
}

/** Notice building, synced PO-no detection, reservation lowering idempotence, and over-shipped edge detection hold. */
export function orderLinesEffectInvariantsHold(): boolean {
	if (BROUGHT_IN_MS !== 3_600_000 || RECENT_DAYS !== 7) return false;

	const orderId = testId<'orders'>('ord-1');
	const lineId = testId<'order_lines'>('line-1');
	const prod1 = testId<'products'>('prod-1');
	const grp1 = testId<'order_groups'>('grp-1');
	const grp2 = testId<'order_groups'>('grp-2');
	const today = PlainDate.make('2026-04-12');

	const baseRow = {
		id: lineId,
		order: orderId,
		group: grp1,
		created_at: Instant.make('2026-04-12T01:30:00.000Z'),
		updated_at: Instant.make('2026-04-12T02:00:00.000Z'),
		product_name: 'Resin',
		product: prod1,
		quantity: '10.000',
		unit: 'kg',
		unit_price: '100.0000',
		discount_pct: '0',
		tax_rate: '13',
		packaging: null,
		purchase_order_no: 'PO-1'
	};
	const afterRow = {
		...baseRow,
		group: grp2,
		quantity: '12.000',
		purchase_order_no: 'PO-2'
	};

	const targets = collectLineEditNoticeTargets([{ before: baseRow, after: afterRow }]);
	if (targets.orderIds.length !== 1 || targets.groupIds.length !== 2) return false;

	const headerEdited =
		effectScenario === 'header_merged' ? new Set([orderId]) : new Set<Id<'orders'>>();
	const editEvents = buildLineEditEvents({
		changes: [{ before: baseRow, after: afterRow }],
		groupDates: new Map([
			[grp1, PlainDate.make('2026-04-15')],
			[grp2, PlainDate.make('2026-04-20')]
		]),
		headerEdited
	});
	if (effectScenario === 'header_merged' && editEvents.length !== 0) return false;
	if (
		effectScenario !== 'header_merged' &&
		(editEvents.length !== 1 || (editEvents[0]?.facts?.length ?? 0) !== 2)
	)
		return false;

	const createEvents = buildLineCreateEvents({
		changes: [{ after: baseRow }],
		ordersById: new Map([
			[
				orderId,
				{
					id: orderId,
					created_at: Instant.make('2026-04-12T01:00:00.000Z'),
					ordered_on: PlainDate.make('2026-04-10'),
					active: true
				}
			]
		]),
		isSync: effectScenario === 'ship_partial',
		today,
		headerEdited
	});
	if (effectScenario === 'ship_partial' && createEvents[0]?.action !== 'created') return false;
	if (effectScenario === 'header_merged' && createEvents.length !== 0) return false;
	if (
		effectScenario !== 'ship_partial' &&
		effectScenario !== 'header_merged' &&
		createEvents[0]?.action !== 'edited'
	)
		return false;

	const poChangesSync = selectSyncedPurchaseOrderNoChanges(
		[{ before: baseRow, after: afterRow }],
		true
	);
	const poChangesNonSync = selectSyncedPurchaseOrderNoChanges(
		[{ before: baseRow, after: afterRow }],
		false
	);
	if (poChangesSync.length !== 1 || poChangesNonSync.length !== 0) return false;

	// Reservation lowering & retry idempotence:
	// before: reserved 6, shipped 2 -> after: shipped 5 (partial) or line_closed true (close_line)
	const caps = computeLoweredReservationCaps([
		{
			before: { reserved: '6.000', shipped_quantity: '2.000' },
			after: {
				id: lineId,
				quantity: '10.000',
				shipped_quantity: effectScenario === 'over_ship' ? '12.000' : '5.000',
				line_closed: effectScenario === 'close_line'
			}
		}
	]);
	if (caps.length !== 1 || !caps[0]) return false;
	const expectedCap = effectScenario === 'close_line' || effectScenario === 'over_ship' ? '0' : '3';
	if (formatDecimalPlain(caps[0].most) !== expectedCap) return false;

	const firstUpdates = planReservationLoweringUpdates(
		[{ id: lineId, revision: 2, reserved: '6.000' }],
		caps
	);
	if (firstUpdates.length !== 1 || !firstUpdates[0]) return false;
	const secondUpdates = planReservationLoweringUpdates(
		[{ id: lineId, revision: 3, reserved: firstUpdates[0].set.reserved }],
		caps
	);
	// Idempotence: retrying against the updated row never lowers again
	if (secondUpdates.length !== 0) return false;

	// Over-shipped edge detection: fires strictly on transition from <= qty to > qty
	const overEvents = buildOverShippedEvents([
		{
			before: {
				quantity: '10.000',
				shipped_quantity: effectScenario === 'already_over' ? '11.000' : '5.000'
			},
			after: {
				id: lineId,
				order: orderId,
				product_name: 'Resin',
				unit: 'kg',
				quantity: '10.000',
				shipped_quantity:
					effectScenario === 'over_ship' || effectScenario === 'already_over' ? '12.000' : '5.000'
			}
		}
	]);
	if (effectScenario === 'over_ship' && overEvents.length !== 1) return false;
	if (effectScenario !== 'over_ship' && overEvents.length !== 0) return false;

	return true;
}
