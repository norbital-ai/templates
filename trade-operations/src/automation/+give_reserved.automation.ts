import { Effect, Option, Schema } from 'effect';
import { automation, id_of, type AutomationCtx } from '@norbital-ai/fuselage';
import {
	planReservationTransfer,
	validateTransferRequest
} from '../service/reservation/+service.js';

const parseLineId = Schema.decodeUnknownOption(id_of('order_lines'));

const memberActor = (trigger: AutomationCtx['trigger']) =>
	trigger.kind === 'person' && trigger.actor.kind === 'member' ? trigger.actor.id : null;

/**
 * Atomically transfers part or all of a salesperson's live reserved goods to another active sales delivery of the same
 * product and warehouse region — including another salesperson's order — with zero manager approval required.
 *
 * Strict invariants enforced before and inside the single database transaction:
 * - Caller must be an authorized Admin or Commercial Manager covering `from_line`'s order owner.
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
	starters: ['manager'],
	run: function* (input, ctx) {
		const check = validateTransferRequest({
			giver: memberActor(ctx.trigger),
			fromLineId: input.from_line,
			toLineId: Option.getOrNull(parseLineId(input.to_line.trim())),
			amountRaw: input.amount
		});
		if (!check.ok) return yield* ctx.refuse(check.key);

		const { order_lines, warehouses, sys_user, sys_team } = yield* Effect.all(
			{
				order_lines: ctx.query.order_lines({
					name: 'schedule',
					where: { id: { in: [input.from_line, check.toLineId] } },
					limit: 2
				}),
				warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
				sys_user: ctx.query.sys_user({
					name: 'default',
					where: { id: { eq: check.giver } },
					limit: 1
				}),
				sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 })
			},
			{ concurrency: 'unbounded' }
		);

		const fromLine = order_lines.rows.find((row) => row.id === input.from_line);
		const toLine = order_lines.rows.find((row) => row.id === check.toLineId);
		if (!(fromLine?.order && toLine?.order)) return yield* ctx.refuse('errors.order_archived');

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
		const fromOwnerRows =
			fromOrder?.owner != null
				? yield* ctx.query.sys_user({
						name: 'default',
						where: { id: { eq: fromOrder.owner } },
						limit: 1
					})
				: { rows: [] };

		const plan = planReservationTransfer({
			giver: check.giver,
			amount: check.amount,
			unit: input.unit,
			today: ctx.today,
			fromLine,
			toLine,
			fromOrder,
			toOrder,
			warehouses: warehouses.rows,
			callerUser: sys_user.rows[0] ?? null,
			fromOwnerUser: fromOwnerRows.rows[0] ?? null,
			teams: sys_team.rows,
			product: products.rows[0] ?? null
		});
		if (!plan.ok) return yield* ctx.refuse(plan.key);

		yield* ctx.transaction([ctx.update.order_lines([...plan.updates])]);
		for (const notice of plan.notices) yield* ctx.notify(notice);
		return {
			from_reserved: plan.fromNext,
			to_reserved: plan.toNext,
			notified: plan.notices.length > 0
		};
	}
});
