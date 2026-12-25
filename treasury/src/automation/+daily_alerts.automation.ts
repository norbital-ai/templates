import { automation, msg } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { attention, needsAttention } from '../lib/attention.js';

/** Fuselage delivers the same deduplicated attention list the page shows. */
export default automation({
	description: 'automations.daily_alerts.description',
	on: [{ cron: '0 8 * * *' }],
	policies: ['treasury'],
	run: function* (_input, ctx) {
		const needs = needsAttention(ctx.today);
		const found = yield* Effect.all(
			{
				facility: ctx.query.facility({ name: 'terms' }),
				drawdown: ctx.query.drawdown({ name: 'attention', ...needs.drawdown }),
				purchase_order: ctx.query.purchase_order({ name: 'attention', ...needs.purchase_order }),
				facility_form: ctx.query.facility_form({ name: 'attention', ...needs.facility_form }),
				bank_document: ctx.query.bank_document({ name: 'attention', ...needs.bank_document }),
				fx_deal: ctx.query.fx_deal({ name: 'position', ...needs.fx_deal }),
				fx_document: ctx.query.fx_document({ name: 'attention', ...needs.fx_document }),
				fx_proposal: ctx.query.fx_proposal({ name: 'attention', ...needs.fx_proposal })
			},
			{ concurrency: 'unbounded' }
		);
		const items = attention(found, ctx.today);
		if (items.length === 0) return;
		yield* ctx.notify({
			title: msg('notifications.daily_alerts.title', { count: items.length }),
			to: [{ policy: 'treasury' }],
			link: { path: '/app/treasury/dashboard?tab=attention' },
			once: `alerts:${ctx.today}`
		});
	}
});
