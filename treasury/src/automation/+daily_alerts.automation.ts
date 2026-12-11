import { automation, msg } from '@norbital-ai/fuselage';
import { attention, attentionRead } from '../lib/attention.js';

/** Fuselage delivers the same deduplicated attention list the page shows. */
export default automation({
	description: 'automations.daily_alerts.description',
	on: [{ cron: '0 8 * * *' }],
	policies: ['treasury'],
	run: function* (_input, ctx) {
		const items = attention(yield* ctx.query(attentionRead(ctx.today)), ctx.today);
		if (items.length === 0) return;
		yield* ctx.notify({
			title: msg('notifications.daily_alerts.title', { count: items.length }),
			to: [{ policy: 'treasury' }],
			link: { path: '/app/treasury/dashboard?tab=attention' },
			once: `alerts:${ctx.today}`
		});
	}
});
