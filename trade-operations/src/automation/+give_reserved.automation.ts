import { BigDecimal, Effect, Option, Schema } from 'effect';
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal
} from '@norbital-ai/fuselage/pure';
import { automation, id_of, msg } from '@norbital-ai/fuselage';
import { kingdeeEnded } from '../service/order_state/+service.js';
import {
	fixedQty3,
	formatQty,
	regionKeyOf,
	regionLabelOf,
	toBaseQty
} from '../service/quantities/+service.js';
import { canManageTransfer, evaluateTransferBalance } from '../service/reservation/+service.js';
import { displayUnit, qtyToDisplay } from '../service/quantities/+service.js';

const parseLineId = Schema.decodeUnknownOption(id_of('order_lines'));

/**
 * Atomically transfers part or all of a salesperson's live reserved goods to another active sales delivery of the same
 * product and warehouse region — including another salesperson's order — with zero manager approval required.
 *
 * Strict invariants enforced before and inside the single database transaction:
 * - Caller must be the authenticated member who owns `from_line`'s sales order.
 * - `from_line !== to_line`; neither line nor parent order may be waiting for approval (`$approval`).
 * - Both lines belong to active, unarchived, non-ended sales orders of the same product and same warehouse region,
 *   with delivery dates on or after today.
 * - `0 < amount <= min(from.reserved, to.open_qty - to.reserved)` with exact zero-sum balance after storage rounding.
 * - Both line updates execute together in one `ctx.transaction` with optimistic revision CAS (`target: { id, revision }`).
 */
export default automation({
	description: 'automations.give_reserved.description',
	mode: 'call',
	input: {
		from_line: { kind: 'ref', to: 'order_lines' },
		/** Opaque target line id (may belong to another salesperson whose order the giver cannot read). */
		to_line: { kind: 'text' },
		/** Quantity to transfer, expressed in `unit`. */
		amount: { kind: 'text' },
		/** Unit in which `amount` is expressed. */
		unit: { kind: 'text' }
	},
	output: {
		kind: 'object',
		fields: {
			from_reserved: { kind: 'text' },
			to_reserved: { kind: 'text' },
			notified: { kind: 'bool' }
		}
	},
	policies: ['kingdee_sync', 'reports'],
	run: function* (input, ctx) {
		const giver =
			ctx.trigger.kind === 'person' && ctx.trigger.actor.kind === 'member'
				? ctx.trigger.actor.id
				: null;
		if (giver === null) return yield* ctx.refuse('errors.reserve_owner_only');
		const toLineId = parseLineId(input.to_line.trim());
		if (Option.isNone(toLineId)) return yield* ctx.refuse('errors.order_archived');
		if (input.from_line === toLineId.value) return yield* ctx.refuse('errors.give_same_line');

		const parsed = BigDecimal.fromString(input.amount.trim());
		if (Option.isNone(parsed) || !BigDecimal.isPositive(parsed.value))
			return yield* ctx.refuse('errors.give_positive');

		const { order_lines, warehouses, sys_user, sys_team } = yield* Effect.all(
			{
				order_lines: ctx.query.order_lines({
					name: 'schedule',
					where: { id: { in: [input.from_line, toLineId.value] } },
					limit: 2
				}),
				warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
				sys_user: ctx.query.sys_user({ name: 'default', where: { id: { eq: giver } }, limit: 1 }),
				sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 })
			},
			{ concurrency: 'unbounded' }
		);

		const fromLine = order_lines.rows.find((row) => row.id === input.from_line);
		const toLine = order_lines.rows.find((row) => row.id === toLineId.value);
		if (!fromLine || !toLine || !fromLine.order || !toLine.order)
			return yield* ctx.refuse('errors.order_archived');

		const orderIds = [...new Set([fromLine.order.id, toLine.order.id])];
		const { orders, products } = yield* Effect.all(
			{
				orders: ctx.query.orders({
					name: 'row',
					where: { id: { in: orderIds } },
					limit: orderIds.length
				}),
				products: ctx.query.products({
					name: 'row',
					where: { id: { eq: fromLine.product } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const fromOrder = orders.rows.find((order) => order.id === fromLine.order?.id);
		const toOrder = orders.rows.find((order) => order.id === toLine.order?.id);
		if (!fromOrder || !toOrder) return yield* ctx.refuse('errors.order_archived');

		if (fromLine.$approval || toLine.$approval || fromOrder.$approval || toOrder.$approval)
			return yield* ctx.refuse('errors.give_held');
		if (fromOrder.direction !== 'sales' || toOrder.direction !== 'sales')
			return yield* ctx.refuse('errors.reserve_sales_only');
		if (fromOrder.kingdee && fromOrder.kingdee.owner_verified !== true)
			return yield* ctx.refuse('errors.give_manager_only');
		const fromOwnerRows =
			fromOrder.owner !== null
				? yield* ctx.query.sys_user({
						name: 'default',
						where: { id: { eq: fromOrder.owner } },
						limit: 1
					})
				: { rows: [] };
		const callerUser = sys_user.rows[0] ?? null;
		const fromOwnerUser = fromOwnerRows.rows[0] ?? null;
		if (
			!canManageTransfer({
				caller: callerUser,
				fromOwner: fromOwnerUser,
				teams: sys_team.rows
			})
		)
			return yield* ctx.refuse('errors.give_manager_only');
		if (fromOrder.archived || toOrder.archived) return yield* ctx.refuse('errors.order_archived');
		if (!fromOrder.active || !toOrder.active || kingdeeEnded(fromOrder) || kingdeeEnded(toOrder))
			return yield* ctx.refuse('errors.kingdee_ended');

		if (fromLine.product !== toLine.product) return yield* ctx.refuse('errors.give_unbalanced');

		const regionOf = new Map(
			warehouses.rows.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)])
		);
		const fromRegion = fromOrder.warehouse ? (regionOf.get(fromOrder.warehouse) ?? null) : null;
		const toRegion = toOrder.warehouse ? (regionOf.get(toOrder.warehouse) ?? null) : null;
		if (fromRegion === null || toRegion === null)
			return yield* ctx.refuse('errors.reserve_no_warehouse');
		if (fromRegion !== toRegion) return yield* ctx.refuse('errors.give_region_mismatch');

		const fromDate =
			fromLine.group?.estimated_delivery_date ?? fromOrder.estimated_delivery_date ?? null;
		const toDate = toLine.group?.estimated_delivery_date ?? toOrder.estimated_delivery_date ?? null;
		if (fromDate === null || fromDate < ctx.today || toDate === null || toDate < ctx.today)
			return yield* ctx.refuse('errors.reserve_late');

		const drop = toBaseQty(BigDecimal.format(parsed.value), input.unit, fromLine.unit);
		const add = toBaseQty(BigDecimal.format(parsed.value), input.unit, toLine.unit);
		if (drop === null || add === null) return yield* ctx.refuse('errors.unit_mismatch');
		if (cmpDecimal(drop, DECIMAL_ZERO) <= 0 || cmpDecimal(add, DECIMAL_ZERO) <= 0)
			return yield* ctx.refuse('errors.give_positive');

		const fromBefore = parseDecimalUnsafe(fromLine.reserved);
		const toBefore = parseDecimalUnsafe(toLine.reserved);
		const toOpen = parseDecimalUnsafe(toLine.open_qty ?? '0');
		if (cmpDecimal(drop, fromBefore) > 0) return yield* ctx.refuse('errors.give_exceeds_reserved');
		const toAfter = addDecimal(toBefore, add);
		if (cmpDecimal(toAfter, toOpen) > 0) return yield* ctx.refuse('errors.reserve_above_open');

		const fromAfter = subDecimal(fromBefore, drop);
		const fromNext = fixedQty3(fromAfter);
		const toNext = fixedQty3(toAfter);

		// Confirm exact zero-sum balance on the final stored quantities (guards against cross-unit rounding drift).
		const balance = evaluateTransferBalance([
			{
				row: 0,
				product: fromLine.product,
				regionKey: fromRegion,
				unit: fromLine.unit,
				before: fromLine.reserved,
				after: fromNext
			},
			{
				row: 1,
				product: toLine.product,
				regionKey: toRegion,
				unit: toLine.unit,
				before: toLine.reserved,
				after: toNext
			}
		]);
		if (balance.kind !== 'balanced')
			return yield* ctx.refuse(balance.kind === 'invalid' ? balance.key : 'errors.give_unbalanced');

		yield* ctx.transaction([
			ctx.update.order_lines([
				{ target: { id: fromLine.id, revision: fromLine.revision }, set: { reserved: fromNext } },
				{ target: { id: toLine.id, revision: toLine.revision }, set: { reserved: toNext } }
			])
		]);

		let notified = false;
		const recipient = toOrder.owner;
		const originalHolder = fromOrder.owner;
		const [product] = products.rows;
		const [sender] = sys_user.rows;
		if (product) {
			const rawQty = formatQty(parsed.value);
			const shownQty = qtyToDisplay(rawQty, input.unit) ?? rawQty;
			const shownUnit = displayUnit(input.unit, 'en') || input.unit;
			const fromBatch = fromLine.group ? ` B${fromLine.group.sequence}` : '';
			const toBatch = toLine.group ? ` B${toLine.group.sequence}` : '';
			const said = {
				sender: sender?.name?.trim() || (sender?.email ?? ''),
				quantity: `${shownQty} ${shownUnit}`,
				product: product.name,
				region: regionLabelOf(fromRegion, warehouses.rows) ?? '',
				from_order: `${fromOrder.number}${fromBatch}`,
				to_order: `${toOrder.number}${toBatch}`
			};
			if (recipient !== null && recipient !== giver) {
				yield* ctx.notify({
					to: [{ user: recipient }],
					title: msg('notifications.stock.given_title', said),
					description: msg('notifications.stock.given_body', said),
					link: { path: `/app/logistics/warehouse/stock?tab=stock&product=${product.id}` },
					once: `give:${giver}:${recipient}:${fromLine.id}:${toLine.id}:${fromLine.revision}`
				});
				notified = true;
			}
			if (originalHolder !== null && originalHolder !== giver && originalHolder !== recipient) {
				yield* ctx.notify({
					to: [{ user: originalHolder }],
					title: msg('notifications.stock.transferred_from_title', said),
					description: msg('notifications.stock.transferred_from_body', said),
					link: { path: `/app/logistics/warehouse/stock?tab=stock&product=${product.id}` },
					once: `give-from:${giver}:${originalHolder}:${fromLine.id}:${toLine.id}:${fromLine.revision}`
				});
				notified = true;
			}
		}

		return { from_reserved: fromNext, to_reserved: toNext, notified };
	}
});
