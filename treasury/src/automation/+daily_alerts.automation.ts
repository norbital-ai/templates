import { automation, msg } from '@norbital-ai/fuselage';
import { readAttention } from '../service/attention/io.js';

export default automation({
	description: 'automations.daily_alerts.description',
	on: [{ cron: '0 8 * * *', rest: '24h' }],
	policies: ['treasury'],
	run: function* (_input, ctx) {
		const items = yield* readAttention(ctx, ctx.today);
		if (items.length === 0) return;
		yield* ctx.notify({
			title: msg('notifications.daily_alerts.title', { count: items.length }),
			to: [{ policy: 'treasury' }],
			link: { path: '/app/treasury/dashboard?tab=attention' },
			once: `alerts:${ctx.today}`
		});
	}
});
