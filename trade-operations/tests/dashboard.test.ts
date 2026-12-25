import { Effect } from 'effect';
import { expect, it as test } from '@effect/vitest';
import { confirm, draft, ownedBySales, workspace } from './kit.js';
import { kingdeeDraft, kingdeeFixture, kingdeeSale } from './kingdee-fixture.js';
import { failedOrders, followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';

test.live('Kingdee follow-up counts every failed and unaudited order, for logistics too', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const admin = yield* t.as(t.admin);
		yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		// Kingdee takes no order whose owner, bound as it was linked, is bound to none of its employees by now
		yield* confirm(t, (yield* kingdeeDraft(t, fixture)).order);
		const user_profiles = yield* admin.query.user_profiles({ name: 'row', limit: 1 });
		yield* admin.update.user_profiles(
			user_profiles.rows.map((target) => ({
				target,
				set: { kingdee_employee_id: null }
			}))
		);
		yield* t.deliver();
		yield* draft(t);
		yield* ownedBySales(t);
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
		const logistics = yield* t.as(t.member(['logistics']));
		// the tile counts them as the list it opens totals them
		for (const [where, count] of [
			[followUpOrders, 2],
			[failedOrders, 1]
		] as const) {
			const listed = [
				manager.query.orders({ name: 'row', where, limit: 1 }),
				logistics.query.orders({
					name: 'logistics',
					where,
					limit: 1,
					omit: ['owner', 'party', 'groups', 'lines', 'transactions', 'warehouse']
				})
			];
			const counted = [
				manager.query.orders({ name: 'default', where, aggregate: { count: true } }),
				logistics.query.orders({ name: 'logistics', where, aggregate: { count: true } })
			];
			for (const read of listed) expect((yield* read).total).toBe(count);
			for (const read of counted) expect((yield* read).count).toBe(count);
		}
	})
);
