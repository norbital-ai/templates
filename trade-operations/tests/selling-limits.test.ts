import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import { CUSTOMER, NET30, PRODUCT, shared, SUPPLIER, Trade, type T } from './kit.js';
import { businessRows } from './business-source.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

const SALES = fixtureId('sys_team', 'sales');
type Line = { readonly product?: Id<'products'>; readonly quantity: string };

// Resin A is kept in kilograms, and a limit is told in tonnes. Each test sells on a day of its own.
layer(shared(), { excludeTestServices: true })('selling limits', (test) => {
	const sell = (
		t: T,
		owner: Id<'sys_user'>,
		on: string,
		lines: readonly Line[],
		direction: 'sales' | 'purchasing' = 'sales'
	) =>
		Effect.gen(function* () {
			const as = yield* t.as(t.admin);
			return yield* as.act({
				'orders.create': [
					{
						direction,
						party: direction === 'sales' ? CUSTOMER : SUPPLIER,
						owner,
						currency: 'SGD',
						payment_terms: NET30,
						ordered_on: PlainDate.unsafe(on),
						lines: lines.map(({ product = PRODUCT, quantity }) => ({
							product,
							quantity,
							unit_price: '4',
							tax_rate: '9'
						}))
					}
				]
			});
		});
	/** The Sales team's limit, in tonnes. */
	const limited = Effect.fnUntraced(function* (t: T, daily_quantity: string) {
		const as = yield* t.as(t.member(['configuration']));
		const { selling_limits } = yield* as.query({
			selling_limits: { where: { team: { eq: SALES } }, fields: ['revision'], limit: 1 }
		});
		const [set] = selling_limits.rows;
		return yield* as.act(
			set
				? {
						'selling_limits.update': [
							{ target: { id: set.id, revision: set.revision }, set: { daily_quantity } }
						]
					}
				: { 'selling_limits.create': [{ team: SALES, daily_quantity }] }
		);
	});
	const people = Effect.gen(function* () {
		const t = yield* Trade;
		yield* limited(t, '100');
		const seller = (name: string, team = 'sales') =>
			fixtureId(
				'sys_user',
				t.member(['sales'], { teams: [team], email: `${name}@test.example` }).id
			);
		return { t, as: yield* t.as(t.admin), seller };
	});
	const refused = (left: string, asked: string, day: string) => ({
		_tag: 'ActRefused',
		key: 'errors.selling_limit',
		values: { team: 'Sales', limit: '100', left, asked, day }
	});

	test.effect('a team sells up to its limit in a day, and not a kilogram more', () =>
		Effect.gen(function* () {
			const { t, seller } = yield* people;
			const [ann, bea] = [seller('ann'), seller('bea')];
			committed(yield* sell(t, ann, '2026-10-01', [{ quantity: '80000' }])).of('orders');
			// a colleague's order counts toward the same day
			expect(yield* Effect.flip(sell(t, bea, '2026-10-01', [{ quantity: '20001' }]))).toMatchObject(
				refused('20', '20.001', '2026-10-01')
			);
			committed(
				yield* sell(t, bea, '2026-10-01', [{ quantity: '15000' }, { quantity: '5000' }])
			).of('orders');
			// another day, another team and a purchase have nothing to do with it
			committed(yield* sell(t, bea, '2026-10-02', [{ quantity: '100000' }])).of('orders');
			committed(
				yield* sell(t, seller('mo', 'commercial_managers'), '2026-10-01', [{ quantity: '500000' }])
			).of('orders');
			committed(yield* sell(t, ann, '2026-10-01', [{ quantity: '500000' }], 'purchasing')).of(
				'orders'
			);
		})
	);

	test.effect('one save of several orders is counted whole', () =>
		Effect.gen(function* () {
			const { as, seller } = yield* people;
			const owner = seller('cat');
			const order = (quantity: string) => ({
				direction: 'sales' as const,
				party: CUSTOMER,
				owner,
				currency: 'SGD' as const,
				payment_terms: NET30,
				ordered_on: PlainDate.unsafe('2026-10-03'),
				lines: [{ product: PRODUCT, quantity, unit_price: '4', tax_rate: '9' }]
			});
			expect(
				yield* Effect.flip(as.act({ 'orders.create': [order('60000'), order('50000')] }))
			).toMatchObject(refused('100', '110', '2026-10-03'));
		})
	);

	test.effect('an order that waits for approval counts already', () =>
		Effect.gen(function* () {
			const { t } = yield* people;
			const dan = t.member(['sales'], { teams: ['sales'], email: 'dan@test.example' });
			const asDan = yield* t.as(dan);
			const order = (quantity: string) => ({
				direction: 'sales' as const,
				party: CUSTOMER,
				owner: fixtureId('sys_user', dan.id),
				currency: 'SGD' as const,
				payment_terms: NET30,
				ordered_on: PlainDate.unsafe('2026-10-04'),
				lines: [{ product: PRODUCT, quantity, unit_price: '4', tax_rate: '9' }]
			});
			const held = yield* asDan.act({ 'orders.create': [order('70000')] });
			if (held.kind !== 'pending_approval') throw new Error('Expected it to wait');
			expect(yield* Effect.flip(asDan.act({ 'orders.create': [order('40000')] }))).toMatchObject(
				refused('30', '40', '2026-10-04')
			);
			// a limit lowered since does not stop the manager from agreeing to what was within it
			yield* limited(t, '50');
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			yield* manager.approvals.decide(held.request_id, { decision: 'approve' });
		})
	);

	test.effect('only a change that sells more is held to it', () =>
		Effect.gen(function* () {
			const { t, as, seller } = yield* people;
			const eve = seller('eve');
			const order = committed(
				yield* sell(t, eve, '2026-10-05', [{ quantity: '60000' }, { quantity: '30000' }])
			).of('orders').id;
			const { order_lines } = yield* as.query({
				order_lines: {
					where: { order: { eq: order } },
					fields: ['quantity', 'revision'],
					order_by: { quantity: 'desc' }
				}
			});
			const [big, small] = order_lines.rows;
			if (!big || !small) throw new Error('Expected both lines');
			const line = (row: typeof big, set: { quantity?: string; unit_price?: string }) =>
				t.target('order_lines', row.id).pipe(Effect.map((target) => ({ target, set })));
			// more on one line, a new line, and the same through the order's own save
			expect(
				yield* Effect.flip(
					as.act({ 'order_lines.update': [yield* line(big, { quantity: '75000' })] })
				)
			).toMatchObject(refused('70', '75', '2026-10-05'));
			expect(
				yield* Effect.flip(
					as.act({
						'order_lines.create': [
							{ order, product: PRODUCT, quantity: '10001', unit_price: '4', tax_rate: '9' }
						]
					})
				)
			).toMatchObject(refused('10', '10.001', '2026-10-05'));
			// what one line gives up another may take
			committed(
				yield* as.act({
					'order_lines.update': [
						yield* line(big, { quantity: '75000' }),
						yield* line(small, { quantity: '20000' })
					]
				})
			).of('order_lines');
			// over a limit lowered since: a price is still changed and less is still sold
			yield* limited(t, '50');
			committed(
				yield* as.act({ 'order_lines.update': [yield* line(big, { unit_price: '5' })] })
			).of('order_lines');
			committed(
				yield* as.act({ 'order_lines.update': [yield* line(big, { quantity: '74000' })] })
			).of('order_lines');
		})
	);

	test.effect('an order moved to another day, to another salesperson or out of the archive', () =>
		Effect.gen(function* () {
			const { t, as, seller } = yield* people;
			const [fay, gus] = [seller('fay'), seller('gus', 'commercial_managers')];
			committed(yield* sell(t, fay, '2026-10-06', [{ quantity: '90000' }])).of('orders');
			const other = committed(yield* sell(t, fay, '2026-10-07', [{ quantity: '20000' }])).of(
				'orders'
			).id;
			const change = (
				order: Id<'orders'>,
				set: { ordered_on?: PlainDate; owner?: Id<'sys_user'>; archived?: boolean }
			) =>
				Effect.gen(function* () {
					return yield* as.act({
						'orders.update': [{ target: yield* t.target('orders', order), set }]
					});
				});
			const [there] = [PlainDate.unsafe('2026-10-06')];
			expect(yield* Effect.flip(change(other, { ordered_on: there }))).toMatchObject(
				refused('10', '20', '2026-10-06')
			);
			// less of it fits, in the one save that moves it
			const { order_lines } = yield* as.query({
				order_lines: { where: { order: { eq: other } }, fields: ['revision'] }
			});
			const [line] = order_lines.rows;
			if (!line) throw new Error('Expected the line');
			committed(
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.target('orders', other),
							set: {
								ordered_on: there,
								lines: {
									update: [
										{ target: { id: line.id, revision: line.revision }, set: { quantity: '10000' } }
									]
								}
							}
						}
					]
				})
			).of('orders');
			// a manager's own order handed to a salesperson
			const managers = committed(yield* sell(t, gus, '2026-10-06', [{ quantity: '1000' }])).of(
				'orders'
			).id;
			expect(yield* Effect.flip(change(managers, { owner: fay }))).toMatchObject(
				refused('0', '1', '2026-10-06')
			);
			// an archived order sells nothing until it is taken back
			committed(yield* change(other, { archived: true })).of('orders');
			committed(yield* change(managers, { owner: fay })).of('orders');
			expect(yield* Effect.flip(change(other, { archived: false }))).toMatchObject(
				refused('9', '10', '2026-10-06')
			);
		})
	);

	test.effect('goods that are not sold by weight count nothing', () =>
		Effect.gen(function* () {
			const { t, as, seller } = yield* people;
			yield* businessRows(t, 'products', [
				{
					external_code: 'PALLET',
					source_number: 'PALLET',
					name: 'Pallet',
					unit: 'pcs',
					tax_rate: '9',
					active: true,
					source_updated_at: '2026-10-09T00:00:00Z'
				}
			]);
			const { products } = yield* as.query({
				products: { where: { external_code: { eq: 'PALLET' } }, fields: ['id'], limit: 1 }
			});
			const [pallet] = products.rows;
			if (!pallet) throw new Error('Expected the product');
			committed(
				yield* sell(t, seller('hal'), '2026-10-08', [
					{ quantity: '100000' },
					{ product: pallet.id, quantity: '900' }
				])
			).of('orders');
		})
	);

	test.effect('a form is told what the team has sold without the order it is for', () =>
		Effect.gen(function* () {
			const { t, seller } = yield* people;
			const ivy = t.member(['sales'], { teams: ['sales'], email: 'ivy@test.example' });
			const mine = committed(
				yield* sell(t, fixtureId('sys_user', ivy.id), '2026-10-09', [{ quantity: '12500' }])
			).of('orders').id;
			committed(yield* sell(t, seller('jon'), '2026-10-09', [{ quantity: '30000' }])).of('orders');
			const asIvy = yield* t.as(ivy);
			const Told = Schema.Struct({ team: Schema.NullOr(Schema.String), sold: Schema.String });
			const told = (order: Id<'orders'> | null) =>
				asIvy.run(
					'team_day',
					{
						owner: fixtureId('sys_user', ivy.id),
						on: PlainDate.unsafe('2026-10-09'),
						...(order ? { order } : {})
					},
					Told
				);
			expect(yield* told(null)).toEqual({ team: 'sales', sold: '42.5' });
			expect(yield* told(mine)).toEqual({ team: 'sales', sold: '30' });
		})
	);

	test.effect('only whoever configures trade sets a limit, one for a team', () =>
		Effect.gen(function* () {
			const { t, as } = yield* people;
			const sales = yield* t.as(t.member(['sales'], { teams: ['sales'] }));
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const create = { 'selling_limits.create': [{ team: SALES, daily_quantity: '1' }] } as const;
			yield* Effect.flip(sales.act(create));
			yield* Effect.flip(manager.act(create));
			yield* Effect.flip(as.act(create));
			// whoever sells reads it
			expect(
				(yield* sales.query({ selling_limits: { fields: ['daily_quantity'], limit: 1 } }))
					.selling_limits.rows
			).toMatchObject([{ daily_quantity: '100' }]);
		})
	);
});
