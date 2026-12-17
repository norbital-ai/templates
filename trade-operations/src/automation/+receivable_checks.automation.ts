import { automation } from '@norbital-ai/fuselage';
import { oldMoney, staffOf, tell } from '../lib/daily-checks.js';
import { estimateAging, readAgingAt } from '../lib/reports.js';
import { DEFAULT_CHECKS } from '../lib/workspace-defaults.js';

/** Tells an order's owner and finance, every morning, which unpaid invoices have just passed a limit. */
export default automation({
	description: 'automations.receivable_checks.description',
	on: [{ cron: '0 8 * * *' }],
	policies: ['manager', 'daily_checks'],
	run: function* (_input, ctx) {
		const aging = yield* readAgingAt(ctx, ctx.today, true, {
			transactions: true,
			integrations: true,
			parties: true
		});
		if (aging.incomplete || !aging.rows) return yield* ctx.refuse('errors.aging_incomplete');
		const rows = estimateAging(aging.rows);
		const { commercial_settings, sys_user, sys_team } = yield* ctx.query({
			commercial_settings: {
				where: { code: { eq: 'default' } },
				fields: ['overdue_days'],
				limit: 1
			},
			sys_user: { where: { active: { eq: true } }, fields: ['team'], limit: 10_000 },
			sys_team: { fields: ['policies'], limit: 1000 }
		});
		const named = [...new Set(rows.flatMap((row) => row.order ?? []))];
		const { orders } = yield* ctx.query({
			orders: { where: { id: { in: named } }, fields: ['owner'], limit: 10_000 }
		});
		yield* tell(
			ctx,
			'old_money',
			oldMoney({
				today: ctx.today,
				limits: (commercial_settings.rows[0] ?? DEFAULT_CHECKS).overdue_days,
				rows,
				related: aging.relatedKeys,
				owners: new Map(orders.rows.map((order) => [order.id, order.owner])),
				staff: staffOf(sys_user.rows, sys_team.rows)
			}),
			false
		);
	}
});
