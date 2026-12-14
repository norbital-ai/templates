import { model } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	boardPeriodRead,
	completeCommissionBoardFromPeriod
} from '../../../../lib/monthly-commission.js';

// Serialize concurrent statements for the same SO with a server-assigned sequence.
// Earlier whole-order payments have no allocation evidence and remain final.
// The write is a single atomic batch for every order in one approved statement.
export default model('commission_payouts', {
	description: 'models.commission_payouts.description',
	record_label: 'record.order.number',
	fields: {
		statement: { kind: 'ref', to: 'commission_statements', inverse: 'payouts' },
		order: { kind: 'ref', to: 'orders', inverse: 'commission_payouts' },
		paid_by: { kind: 'ref', to: 'sys_user' },
		paid_at: { kind: 'instant' },
		sequence: { kind: 'int', optional: true },
		allocations: {
			kind: 'json',
			optional: true,
			hidden: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					line: { kind: 'text' },
					period: { kind: 'text' },
					before: { kind: 'text' },
					through: { kind: 'text' },
					total: { kind: 'text' },
					receipts: {
						kind: 'object',
						many: true,
						fields: { payment: { kind: 'text' }, amount: { kind: 'text' } }
					}
				}
			}
		}
	},
	outputs: { default: 'all', marker: { fields: ['paid_at', 'sequence', 'allocations'] } },
	constraints: {
		one_order_per_statement: { unique: ['order', 'statement'] },
		payout_sequence: { unique: ['order', 'sequence'] }
	},
	create: {
		fields: ['statement', 'order'],
		transform: function* (changes, ctx) {
			if (ctx.actor.kind !== 'member') return yield* ctx.refuse('errors.commission_member');
			const actor = ctx.actor.id;
			const id = changes[0]?.after.statement;
			if (!id || changes.some((c) => c.after.statement !== id))
				return yield* ctx.refuse('errors.payout_invalid');
			const { commission_statements } = yield* ctx.query({
				commission_statements: {
					where: { id: { eq: id } },
					fields: ['owner', 'currency', 'period', 'calculation_hash', 'amount', 'snapshot'],
					limit: 1
				}
			});
			const statement = commission_statements.rows[0];
			if (!statement || !BigDecimal.isPositive(BigDecimal.fromStringUnsafe(statement.amount)))
				return yield* ctx.refuse('errors.payout_invalid');
			const orders = new Set(changes.map((c) => String(c.after.order)));
			if (
				orders.size !== changes.length ||
				orders.size !== statement.snapshot.length ||
				statement.snapshot.some((s) => !orders.has(s.order))
			)
				return yield* ctx.refuse('errors.payout_invalid');
			const request = boardPeriodRead(statement.period, statement.owner);
			const board = yield* completeCommissionBoardFromPeriod(
				ctx,
				request,
				yield* ctx.query(request),
				statement.period
			).pipe(
				Effect.catchTag('ReportRowsChanged', () => ctx.refuse('errors.commission_incomplete'))
			);
			const current = board.find(
				(r) =>
					r.latest_statement === id &&
					r.state === 'current' &&
					r.calculation_hash === statement.calculation_hash &&
					r.owner === statement.owner &&
					r.currency === statement.currency
			);
			if (!current) return yield* ctx.refuse('errors.payout_changed');
			const byOrder = Map.groupBy(current.lines, (line) => line.order);
			const payouts = [];
			for (const { after, set } of changes) {
				const lines = byOrder.get(after.order);
				if (!lines?.[0]) return yield* ctx.refuse('errors.payout_changed');
				const allocations = lines.flatMap((line) => (line.allocation ? [line.allocation] : []));
				if (allocations.length !== lines.length) return yield* ctx.refuse('errors.payout_changed');
				payouts.push({
					...set,
					paid_by: actor,
					paid_at: ctx.now,
					sequence: lines[0].payout_sequence,
					allocations
				});
			}
			return payouts;
		}
	}
});
