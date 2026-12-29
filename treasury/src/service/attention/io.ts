import type { AutomationCtx, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { attention, needsAttention } from './+service.ts';

/** Every row the attention list is made of, read together, and the list worked out from them. */
export const readAttention = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	today: PlainDate
) {
	const needs = needsAttention(today);
	const found = yield* Effect.all(
		{
			facility: ctx.query.facility({ name: 'terms' }),
			drawdown: ctx.query.drawdown({ name: 'attention', ...needs.drawdown, as_of: 'approved' }),
			purchase_order: ctx.query.purchase_order({
				name: 'attention',
				...needs.purchase_order,
				as_of: 'approved'
			}),
			facility_form: ctx.query.facility_form({ name: 'attention', ...needs.facility_form }),
			bank_document: ctx.query.bank_document({ name: 'attention', ...needs.bank_document }),
			fx_deal: ctx.query.fx_deal({ name: 'position', ...needs.fx_deal }),
			fx_document: ctx.query.fx_document({ name: 'attention', ...needs.fx_document }),
			fx_proposal: ctx.query.fx_proposal({ name: 'attention', ...needs.fx_proposal })
		},
		{ concurrency: 'unbounded' }
	);
	return attention(found, today);
});
