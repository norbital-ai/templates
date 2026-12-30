import { Effect } from 'effect';
import { automation, type AutomationCtx, type Id } from '@norbital-ai/fuselage';
import { selectTransferTargets, validateTransferSource } from '../service/reservation/+service.js';

const memberActor = (trigger: AutomationCtx['trigger']) =>
	trigger.kind === 'person' && trigger.actor.kind === 'member' ? trigger.actor.id : null;

const candidateOrderIdsOf = (
	rows: readonly { readonly order: { readonly id: Id<'orders'> } | null }[]
) => [...new Set(rows.flatMap(({ order }) => (order ? [order.id] : [])))];

/**
 * Lists active, non-held sales order lines in the same product and warehouse region that still want goods and are
 * dated today or later, so an authorized manager holding or overseeing a live reservation can transfer part or all of
 * it directly to any eligible delivery (including another salesperson's) without exposing commercial terms, prices or
 * customer names.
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
	starters: ['manager'],
	run: function* (input, ctx) {
		const caller = memberActor(ctx.trigger);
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
		if (!fromLine?.order) return yield* ctx.refuse('errors.order_archived');
		const fromOrderRows = yield* ctx.query.orders({
			name: 'row',
			where: { id: { eq: fromLine.order.id } },
			limit: 1
		});
		const [fromOrder] = fromOrderRows.rows;
		const ownerUsers =
			fromOrder?.owner != null
				? yield* ctx.query.sys_user({
						name: 'default',
						where: { id: { eq: fromOrder.owner } },
						limit: 1
					})
				: { rows: [] };

		const source = validateTransferSource({
			fromLine,
			fromOrder,
			callerUser: callerUsers.rows[0] ?? null,
			ownerUser: ownerUsers.rows[0] ?? null,
			teams: sys_team.rows,
			warehouses: warehouses.rows,
			today: ctx.today
		});
		if (source.kind === 'refuse') return yield* ctx.refuse(source.key);
		if (source.kind === 'empty') return { targets: [] };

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
		const candidateOrderIds = candidateOrderIdsOf(candidates.rows);
		const candidateOrders =
			candidateOrderIds.length > 0
				? yield* ctx.query.orders({
						name: 'row',
						where: { id: { in: candidateOrderIds } },
						limit: candidateOrderIds.length
					})
				: { rows: [] };

		const targets = selectTransferTargets({
			fromLineId: fromLine.id,
			fromUnit: fromLine.unit,
			fromRegion: source.fromRegion,
			caller,
			today: ctx.today,
			warehouses: warehouses.rows,
			candidates: candidates.rows,
			orders: candidateOrders.rows
		});
		return { targets: [...targets] };
	}
});
