import { model } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	boardPeriodRead,
	completeCommissionBoardFromPeriod
} from '../../../../lib/monthly-commission.js';

// One immutable receipt per SO, regardless of the salesperson, statement version or month.
// The write is a single atomic batch for every order in one approved statement.
export default model('commission_payouts', {
	description: 'models.commission_payouts.description',
	record_label: 'record.order.number',
	fields: {
		statement: { kind: 'ref', to: 'commission_statements', inverse: 'payouts' },
		order: { kind: 'ref', to: 'orders', inverse: 'commission_payouts' },
		paid_by: { kind: 'ref', to: 'sys_user' },
		paid_at: { kind: 'instant' }
	},
	outputs: { default: 'all', marker: { fields: ['paid_at'] } },
	constraints: { one_payout_per_order: { unique: ['order'] } },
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
			if (
				!board.some(
					(r) =>
						r.latest_statement === id &&
						r.state === 'current' &&
						r.calculation_hash === statement.calculation_hash &&
						r.owner === statement.owner &&
						r.currency === statement.currency
				)
			)
				return yield* ctx.refuse('errors.payout_changed');
			return changes.map(({ set }) => ({ ...set, paid_by: actor, paid_at: ctx.now }));
		}
	}
});
