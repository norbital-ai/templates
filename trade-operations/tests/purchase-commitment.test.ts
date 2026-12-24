import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import { draft, workspace } from './kit.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

it.live(
	'procurement links a local commitment directly, submits linked edits for manager approval, and archives it',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({
				source: () => Effect.die('A purchase commitment must never call Kingdee')
			});
			const buyer = t.member(['procurement'], { teams: ['procurement'] });
			const as = yield* t.as(buyer);
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const { order, line } = yield* draft(t, 'purchasing', fixtureId('sys_user', buyer.id));
			const record = () =>
				as
					.query({ orders: { where: { id: { eq: order } }, limit: 1 } })
					.pipe(Effect.map((answer) => firstRow(answer.orders.rows)));
			committed(
				yield* as.act({
					'orders.update': [{ target: yield* t.target('orders', order), set: { linked: true } }]
				})
			).of('orders');
			yield* t.deliver();
			expect((yield* record()).linked).toBe(true);
			const lineEdit = yield* as.act({
				'order_lines.update': [
					{ target: yield* t.target('order_lines', line), set: { quantity: '7' } }
				]
			});
			if (lineEdit.kind !== 'pending_approval') throw new Error(JSON.stringify(lineEdit));
			yield* manager.approvals.decide(lineEdit.request_id, { decision: 'approve' });
			yield* t.deliver();
			const after = yield* record();
			expect(after.linked).toBe(true);
			expect(sameDecimal(after.total, '15.26')).toBe(true);
			const archiveEdit = yield* as.act({
				'orders.update': [{ target: yield* t.target('orders', order), set: { archived: true } }]
			});
			if (archiveEdit.kind !== 'pending_approval') throw new Error(JSON.stringify(archiveEdit));
			yield* manager.approvals.decide(archiveEdit.request_id, { decision: 'approve' });
			expect((yield* record()).archived).toBe(true);
		})
);
