// Thin ctx I/O adapter for holding statement valuation transforms.
import type { WriteCtx } from '@norbital-ai/fuselage';
import {
	evaluateHoldingBatch,
	hasWatchedHoldingChange,
	type HoldingChange,
	type HoldingFigures
} from './+service.ts';

export function* withTotals<S extends HoldingFigures>(
	changes: readonly HoldingChange<S>[],
	ctx: WriteCtx<'holding'>
) {
	if (!hasWatchedHoldingChange(changes)) {
		return changes.map(({ set }) => set);
	}
	const portfolio_settings = yield* ctx.query.portfolio_settings({ name: 'currency', limit: 1 });
	const base = portfolio_settings.rows[0]?.base_currency ?? 'USD';
	const evaluated = evaluateHoldingBatch(changes, base);
	if (!evaluated.ok) {
		return evaluated.reason === 'invalid_rate'
			? yield* ctx.refuse('errors.fx_rate_positive', { row: evaluated.row, field: 'fx_rate' })
			: yield* ctx.refuse('errors.holding_rate', {
					row: evaluated.row,
					field: 'fx_rate',
					values: { base }
				});
	}
	return evaluated.sets;
}
