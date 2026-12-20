import { expect, it as test } from '@effect/vitest';
import { Effect } from 'effect';
import {
	orderAllows,
	orderFormLock,
	orderMoves,
	orderState,
	orderStates,
	type OrderFacts
} from '../src/lib/order-state.js';
import { workspace } from './kit.js';
import { NEXT_WEEK, orderOf } from './stock-kit.js';

/** Every combination of the facts an order's state is worked out from. */
const every = [true, false].flatMap((linked) =>
	[true, false].flatMap((archived) =>
		([undefined, 'ok', 'pending', 'failed'] as const).flatMap((sync) =>
			[
				null,
				...(['draft', 'issued', 'void'] as const).flatMap((status) =>
					[true, false].flatMap((closed) =>
						[true, false, null].map((owner_verified) => ({ status, closed, owner_verified }))
					)
				)
			].map((kingdee): OrderFacts => ({ linked, archived, kingdee, sync }))
		)
	)
);

/** What Kingdee holds of an order, as its read stores it. */
const inKingdee = ({ owner_verified, ...held }: NonNullable<OrderFacts['kingdee']>) =>
	JSON.stringify({
		fid: '9001',
		reference: 'SO-1',
		version: '000',
		exchange_rate: '1',
		...held,
		...(owner_verified === null ? {} : { owner_verified })
	});

test('every order is in exactly one state, and every state can be reached', () => {
	const reached = new Set(every.map(orderState));
	expect([...orderStates].filter((state) => !reached.has(state))).toEqual([]);
	expect(Object.keys(orderMoves).sort()).toEqual([...orderStates].sort());
});

test('what Kingdee ended takes nothing but being put away, whatever was still on its way', () => {
	for (const facts of every) {
		const ended =
			facts.linked && (facts.kingdee?.status === 'void' || facts.kingdee?.closed === true);
		if (facts.archived) expect(orderMoves[orderState(facts)]).toEqual(['restore']);
		else if (ended) expect(orderMoves[orderState(facts)]).toEqual(['archive']);
		else expect(orderAllows(facts, 'edit')).toBe(true);
		expect(orderFormLock(facts) === null).toBe(orderAllows(facts, 'edit'));
		// an SO is voided before its audit and closed after it, never both, as in Kingdee
		expect(orderAllows(facts, 'void') && orderAllows(facts, 'close')).toBe(false);
	}
});

test.live('the database says the same of an order as its state does', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* t.as(t.admin);
		const facts = every.filter(
			({ sync, linked, kingdee }) => sync === undefined && (linked || !kingdee)
		);
		yield* as.act({ 'orders.create': facts.map(() => orderOf('1', NEXT_WEEK)) });
		const { orders } = yield* as.query({ orders: { fields: ['number'], limit: 200 } });
		for (const [index, { linked, archived, kingdee }] of facts.entries())
			yield* t.db.write({
				text: 'UPDATE orders SET linked = $1, archived = $2, kingdee = $3::jsonb WHERE id = $4',
				params: [linked, archived, kingdee && inKingdee(kingdee), orders.rows[index]?.id ?? '']
			});
		const rows = yield* as.query({
			orders: {
				fields: ['linked', 'archived', 'kingdee', 'active', 'voided', 'unaudited'],
				limit: 200
			}
		});
		expect(rows.orders.rows).toHaveLength(facts.length);
		for (const { active, voided, unaudited, ...order } of rows.orders.rows) {
			const state = orderState(order);
			expect(active, state).toBe(!['archived', 'void', 'closed'].includes(state));
			if (state === 'void' || state === 'archived') expect(voided).toBe(true);
			if (state === 'unaudited') expect(unaudited).toBe(true);
		}
	})
);
