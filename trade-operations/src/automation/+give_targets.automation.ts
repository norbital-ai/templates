import { BigDecimal, Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { kingdeeEnded } from '../service/order_state/+service.js';
import { formatQty, regionKeyOf, toBaseQty } from '../service/quantities/+service.js';
import { canManageTransfer } from '../service/reservation/+service.js';

const numbers = new Intl.Collator('en', { numeric: true });

/**
 * Lists active, non-held sales order lines in the same product and warehouse region that still want goods and are
 * dated today or later, so a salesperson holding a live reservation can transfer part or all of it directly to any
 * eligible delivery (including another salesperson's) without exposing commercial terms, prices or customer names.
 */
export default automation({
	description: 'automations.give_targets.description',
	mode: 'call',
	input: {
		from_line: { kind: 'ref', to: 'order_lines' }
	},
	output: {
		kind: 'object',
		fields: {
			targets: {
				kind: 'object',
				many: true,
				fields: {
					line: { kind: 'text' },
					order_number: { kind: 'text' },
					batch_label: { kind: 'text' },
					date: { kind: 'date' },
					owner_name: { kind: 'text' },
					own: { kind: 'bool' },
					unit: { kind: 'text' },
					open_qty: { kind: 'text' },
					reserved: { kind: 'text' },
					rest: { kind: 'text' },
					ordered_on: { kind: 'text' },
					created_at: { kind: 'text' }
				}
			}
		}
	},
	policies: ['kingdee_sync', 'reports'],
	run: function* (input, ctx) {
		const caller =
			ctx.trigger.kind === 'person' && ctx.trigger.actor.kind === 'member'
				? ctx.trigger.actor.id
				: null;
		if (caller === null) return yield* ctx.refuse('errors.reserve_owner_only');

		const { sourceLines, warehouses, sys_team, callerUsers } = yield* Effect.all(
			{
				sourceLines: ctx.query.order_lines({
					name: 'schedule',
					as_of: 'approved',
					where: { id: { eq: input.from_line } },
					limit: 1
				}),
				warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
				sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 }),
				callerUsers: ctx.query.sys_user({
					name: 'default',
					where: { id: { eq: caller } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const [fromLine] = sourceLines.rows;
		if (!fromLine || !fromLine.order) return yield* ctx.refuse('errors.order_archived');
		const fromOrderRows = yield* ctx.query.orders({
			name: 'row',
			where: { id: { eq: fromLine.order.id } },
			limit: 1
		});
		const [fromOrder] = fromOrderRows.rows;
		if (!fromOrder) return yield* ctx.refuse('errors.order_archived');
		if (fromOrder.direction !== 'sales') return yield* ctx.refuse('errors.reserve_sales_only');
		if (fromOrder.kingdee && fromOrder.kingdee.owner_verified !== true)
			return yield* ctx.refuse('errors.give_manager_only');
		const ownerUsers =
			fromOrder.owner !== null
				? yield* ctx.query.sys_user({
						name: 'default',
						where: { id: { eq: fromOrder.owner } },
						limit: 1
					})
				: { rows: [] };
		const callerUser = callerUsers.rows[0] ?? null;
		const ownerUser = ownerUsers.rows[0] ?? null;
		if (
			!canManageTransfer({
				caller: callerUser,
				fromOwner: ownerUser,
				teams: sys_team.rows
			})
		)
			return yield* ctx.refuse('errors.give_manager_only');
		if (fromOrder.archived) return yield* ctx.refuse('errors.order_archived');
		if (!fromOrder.active || kingdeeEnded(fromOrder))
			return yield* ctx.refuse('errors.kingdee_ended');

		const regionOf = new Map(
			warehouses.rows.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)])
		);
		const fromRegion = fromOrder.warehouse ? (regionOf.get(fromOrder.warehouse) ?? null) : null;
		if (fromRegion === null) return yield* ctx.refuse('errors.reserve_no_warehouse');

		const fromDate =
			fromLine.group?.estimated_delivery_date ?? fromOrder.estimated_delivery_date ?? null;
		if (fromDate === null || fromDate < ctx.today) return yield* ctx.refuse('errors.reserve_late');

		if (fromLine.$approval || fromOrder.$approval) return yield* ctx.refuse('errors.give_held');

		if (!BigDecimal.isPositive(BigDecimal.fromStringUnsafe(fromLine.reserved)))
			return { targets: [] };

		const candidates = yield* ctx.query.order_lines({
			name: 'schedule',
			as_of: 'approved',
			where: {
				product: { eq: fromLine.product },
				open_qty: { gt: '0' },
				order: { is: { direction: { eq: 'sales' }, active: { eq: true } } }
			},
			limit: 10_000
		});
		const candidateOrderIds = [
			...new Set(candidates.rows.flatMap(({ order }) => (order ? [order.id] : [])))
		];
		const candidateOrders =
			candidateOrderIds.length > 0
				? yield* ctx.query.orders({
						name: 'row',
						where: { id: { in: candidateOrderIds } },
						limit: candidateOrderIds.length
					})
				: { rows: [] };
		const orderById = new Map(candidateOrders.rows.map((order) => [order.id, order]));

		const targets = candidates.rows
			.flatMap((row) => {
				if (row.id === fromLine.id || row.$approval) return [];
				const order = row.order ? orderById.get(row.order.id) : undefined;
				if (!order || order.$approval || order.archived || !order.active || kingdeeEnded(order))
					return [];
				const region = order.warehouse ? (regionOf.get(order.warehouse) ?? null) : null;
				if (region !== fromRegion) return [];
				const date = row.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null;
				if (date === null || date < ctx.today) return [];
				if (toBaseQty('1', fromLine.unit, row.unit) === null) return [];
				const open = BigDecimal.fromStringUnsafe(row.open_qty ?? '0');
				const reserved = BigDecimal.fromStringUnsafe(row.reserved);
				const rest = BigDecimal.subtract(open, reserved);
				if (!BigDecimal.isPositive(rest)) return [];
				return [
					{
						line: row.id,
						order_number: order.number,
						batch_label: row.group ? `B${row.group.sequence}` : '',
						date,
						owner_name: order.owner_name ?? '',
						own: order.owner === caller,
						unit: row.unit,
						open_qty: row.open_qty ?? '0',
						reserved: row.reserved,
						rest: formatQty(rest),
						ordered_on: order.ordered_on ?? '',
						created_at: new Date(row.created_at).toISOString()
					}
				];
			})
			.toSorted(
				(a, b) =>
					a.date.localeCompare(b.date) ||
					(a.ordered_on || '9999-12-31').localeCompare(b.ordered_on || '9999-12-31') ||
					a.created_at.localeCompare(b.created_at) ||
					numbers.compare(a.order_number, b.order_number)
			);

		return { targets };
	}
});
