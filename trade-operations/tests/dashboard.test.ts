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
		const { user_profiles } = yield* admin.query({
			user_profiles: { fields: ['revision'], limit: 1 }
		});
		yield* admin.act({
			'user_profiles.update': user_profiles.rows.map((target) => ({
				target,
				set: { kingdee_employee_id: null }
			}))
		});
		yield* t.deliver();
		yield* draft(t);
		yield* ownedBySales(t);
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
		const logistics = yield* t.as(t.member(['logistics']));
		for (const read of [
			manager.query({ orders: { where: followUpOrders, fields: ['number'], limit: 1 } }),
			logistics.query({
				orders: { output: 'logistics', where: followUpOrders, fields: ['number'], limit: 1 }
			})
		])
			expect((yield* read).orders.total).toBe(2);
		for (const read of [
			manager.query({ orders: { where: failedOrders, fields: ['number'], limit: 1 } }),
			logistics.query({
				orders: { output: 'logistics', where: failedOrders, fields: ['number'], limit: 1 }
			})
		])
			expect((yield* read).orders.total).toBe(1);
	})
);
