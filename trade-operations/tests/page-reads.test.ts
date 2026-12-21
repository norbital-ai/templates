// What the pages read when they open, and that reading less tells the same.
import { BigDecimal, Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import { formatDecimal } from '../src/integration/kingdee/polling.js';
import { numeric } from '../src/lib/commercial.js';
import { formatQty } from '../src/lib/quantities.js';
import { freshAt, stockAvailability, stockProjection } from '../src/lib/stock-availability.js';
import { committed, draft, ownedBySales, workspace } from './kit.js';
import { stockOf } from './reads.js';
import { place, seller, stock, TODAY, TOMORROW } from './stock-kit.js';
import { fixtureId } from './test-runtime.js';

it.live('an order names its owner in its own read, to whoever may read the order', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const sales = t.member(['sales']);
		const person = fixtureId('sys_user', sales.id);
		const mine = yield* draft(t, 'sales', person);
		yield* draft(t);
		yield* ownedBySales(t);
		const admin = yield* t.as(t.admin);
		const { sys_user } = yield* admin.query({ sys_user: { fields: ['name'], limit: 100 } });
		const names = new Map(sys_user.rows.map(({ id, name }) => [id, name]));
		// a salesperson reads their own orders, and so only their own name
		const own = yield* (yield* t.as(sales)).query({
			orders: { fields: ['number'], owner: { fields: ['name'] } }
		});
		expect(own.orders.rows.map(({ id, owner }) => [id, owner?.name])).toEqual([
			[mine.order, names.get(person)]
		]);
		// whoever else reads an order reads its owner's name as the directory has it
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
		const logistics = yield* t.as(t.member(['logistics']));
		for (const [named, plain] of [
			[
				yield* manager.query({ orders: { fields: ['number'], owner: { fields: ['name'] } } }),
				yield* manager.query({ orders: { fields: ['owner'] } })
			],
			[
				yield* logistics.query({
					orders: { output: 'logistics', fields: ['number'], owner: { fields: ['name'] } }
				}),
				yield* logistics.query({ orders: { output: 'logistics', fields: ['owner'] } })
			]
		] as const) {
			expect(plain.orders.rows.length).toBeGreaterThan(0);
			expect(named.orders.rows.map(({ id, owner }) => [id, owner?.name])).toEqual(
				plain.orders.rows.map(({ id, owner }) => [id, names.get(owner)])
			);
		}
	})
);

it.live('the stock page works its projection out once: only freshness follows the minute', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		yield* stock(t, '100');
		const as = yield* seller(t);
		yield* place(as, '30', TODAY);
		yield* place(as, '20', TOMORROW, { reserved: '5' });
		const answer = yield* stockOf(as);
		const projected = stockProjection(answer, { today: TODAY });
		const read = Date.parse(t.clock.now());
		expect(projected.products.length).toBeGreaterThan(0);
		for (const now of [read, read + projected.freshness - 1, read + projected.freshness + 1]) {
			const { products, unplaced } = stockAvailability(answer, { today: TODAY, now });
			expect(products).toEqual(
				projected.products.map((product) => freshAt(product, projected.freshness, now))
			);
			expect(unplaced).toEqual(projected.unplaced);
		}
		const [product] = projected.products;
		if (!product) throw new Error('Expected the product in stock');
		expect(freshAt(product, projected.freshness, read).stock_fresh).toBe(true);
		expect(freshAt(product, projected.freshness, read + projected.freshness + 1).stock_fresh).toBe(
			false
		);
	})
);

it('a quantity is written as a formatter made for it would write it', () => {
	const values = ['0', '1', '1.5', '2.125', '3.14159', '-7.0004', '1000000.000001', '12.3456789'];
	// every scale in turn, so a formatter kept for one is never used for another
	for (const max of [3, 0, 6, 1, 3, 2, 0]) {
		for (const text of values) {
			const value = BigDecimal.fromStringUnsafe(text);
			const rounded =
				value.scale > max ? BigDecimal.scale(BigDecimal.round(value, { scale: max }), max) : value;
			const made = new Intl.NumberFormat('en', {
				useGrouping: false,
				minimumFractionDigits: 0,
				maximumFractionDigits: Math.max(0, rounded.scale)
			});
			expect(formatQty(value, max), `${text} to ${max}`).toBe(
				made.format(numeric(BigDecimal.format(rounded)))
			);
		}
	}
});

it('a decimal is written to every place it has, as a formatter made for its scale would write it', () => {
	const values = [
		'0',
		'0.000',
		'1',
		'1.50',
		'-7.0004',
		'1e3',
		'1000000.000001',
		'12345678901234567890.12',
		'0.00000000000000000123'
	];
	for (const text of values) {
		const value = BigDecimal.fromStringUnsafe(text);
		const places = Math.max(0, value.scale);
		const made = new Intl.NumberFormat('en', {
			useGrouping: false,
			minimumFractionDigits: places,
			maximumFractionDigits: places
		});
		expect(formatDecimal(value), text).toBe(made.format(numeric(BigDecimal.format(value))));
	}
});

it.live('a profile names its member in its own read, to whoever may read the profile', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const sales = t.member(['sales']);
		const person = fixtureId('sys_user', sales.id);
		const someone = fixtureId('sys_user', t.member(['sales']).id);
		const admin = yield* t.as(t.admin);
		committed(
			'user_profiles',
			yield* admin.act({
				'user_profiles.create': [
					{ user_id: person, name: 'Own profile' },
					{ user_id: someone, name: 'Other profile' }
				]
			})
		);
		const { sys_user } = yield* admin.query({ sys_user: { fields: ['name'], limit: 100 } });
		const names = new Map(sys_user.rows.map(({ id, name }) => [id, name]));
		// a salesperson reads their own profile, and so only their own name
		const own = yield* (yield* t.as(sales)).query({
			user_profiles: { fields: ['name'], user_id: { fields: ['name'] } }
		});
		expect(own.user_profiles.rows.map(({ user_id }) => user_id?.name)).toEqual([names.get(person)]);
		// whoever reads every profile reads each member's name as the directory has it
		const configuration = yield* t.as(t.member(['configuration']));
		const named = yield* configuration.query({
			user_profiles: { fields: ['name'], user_id: { fields: ['name'] } }
		});
		const plain = yield* configuration.query({ user_profiles: { fields: ['user_id'] } });
		expect(plain.user_profiles.rows.length).toBeGreaterThanOrEqual(2);
		expect(named.user_profiles.rows.map(({ id, user_id }) => [id, user_id?.name])).toEqual(
			plain.user_profiles.rows.map(({ id, user_id }) => [id, names.get(user_id)])
		);
	})
);
