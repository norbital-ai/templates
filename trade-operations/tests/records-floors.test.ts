import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { floorFor, scopedFloors, orderFloorsRead } from '../src/lib/commercial.js';
import { CUSTOMER, NET30, PRODUCT, shared, Trade } from './kit.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

// The floor book is read in SQL, not whole: an order's floors are those of its products on or before its date, newest
// first, and several orders' are read as one, per product from the newest floor on or before the earliest date. The
// scoped read prices the NORTH region, the act the WEST one, so neither test reads the other's floors.
layer(shared(), { excludeTestServices: true })('pricing floors', (test) => {
	test.effect(
		'a scoped floor read keeps the floor each order date picks, however many floors precede it',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const second = fixtureId('products', '019b76dc-6168-7000-b506-247740f94219');
				const floor = (
					group_code: string,
					currency: 'SGD' | 'USD',
					day: string,
					price: string
				) => ({
					product: PRODUCT,
					currency,
					group_code,
					effective_on: PlainDate.unsafe(day),
					unit: 'kg',
					floor_price: price,
					tax_inclusive: false
				});
				committed(
					yield* as.create.pricing_floors([
						floor('NORTH', 'SGD', '2026-06-01', '1'),
						floor('NORTH', 'SGD', '2026-07-01', '2'),
						floor('NORTH', 'SGD', '2026-08-01', '3'),
						floor('NORTH', 'SGD', '2026-09-01', '4'),
						{ ...floor('NORTH', 'SGD', '2026-07-15', '5'), product: second },
						{ ...floor('NORTH', 'SGD', '2026-08-16', '6'), product: second },
						// another region and another currency on the order date never price it
						floor('EAST', 'SGD', '2026-08-10', '9'),
						floor('NORTH', 'USD', '2026-08-10', '9')
					])
				).of('pricing_floors');
				const scope = (on: string) => ({
					currency: 'SGD' as const,
					group_code: 'NORTH',
					on: PlainDate.unsafe(on),
					products: [PRODUCT]
				});
				const both = yield* as.query.pricing_floors(
					orderFloorsRead({ ...scope('2026-08-20'), products: [PRODUCT, second] })
				);
				expect(
					[PRODUCT, second].map(
						(id) => both.rows.find(({ product }) => product === id)?.effective_on
					)
				).toEqual(['2026-08-01', '2026-08-16']);
				const snapshot = yield* as.query.pricing_floors(orderFloorsRead(scope('2026-08-20')));
				const own = { product: PRODUCT, group_code: 'NORTH', currency: 'SGD' };
				expect(snapshot.rows).toMatchObject([
					{ ...own, effective_on: '2026-08-01' },
					{ ...own, effective_on: '2026-07-01' },
					{ ...own, effective_on: '2026-06-01' }
				]);
				expect((yield* as.query.pricing_floors(orderFloorsRead(scope('2026-05-31')))).rows).toEqual(
					[]
				);
				// two orders of one region and currency, dated apart: each keeps its own floor
				const floors = yield* scopedFloors(as, [scope('2026-08-20'), scope('2026-07-15')]);
				expect(floors.map((row) => row.effective_on).toSorted()).toEqual([
					'2026-07-01',
					'2026-08-01'
				]);
				const order = (ordered_on: string) => ({
					direction: 'sales' as const,
					currency: 'SGD',
					ordered_on
				});
				expect(
					floorFor(order('2026-08-20'), 'NORTH', { product: PRODUCT }, floors)?.floor_net
				).toMatch(/^3(\.0+)?$/);
				expect(
					floorFor(order('2026-07-15'), 'NORTH', { product: PRODUCT }, floors)?.floor_net
				).toMatch(/^2(\.0+)?$/);
				// before the first floor there is none
				expect(yield* scopedFloors(as, [scope('2026-05-31')])).toEqual([]);
			})
	);

	test.effect('lines of orders on many dates are priced in one act', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const price = (day: string, floor_price: string) => ({
				product: PRODUCT,
				currency: 'SGD' as const,
				group_code: 'WEST',
				effective_on: PlainDate.unsafe(day),
				unit: 'kg',
				floor_price,
				tax_inclusive: false
			});
			committed(
				yield* as.create.pricing_floors([price('2026-08-01', '1'), price('2026-09-06', '2')])
			).of('pricing_floors');
			// twelve sales orders of one line each, dated 1 to 12 September, in one act
			const created = yield* as.create.orders(
				Array.from({ length: 12 }, (_, index) => ({
					direction: 'sales' as const,
					party: CUSTOMER,
					currency: 'SGD' as const,
					payment_terms: NET30,
					warehouse: fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57'),
					ordered_on: PlainDate.unsafe(`2026-09-${String(index + 1).padStart(2, '0')}`),
					lines: [
						{ product: PRODUCT, quantity: '10', unit_price: '2', discount_pct: '0', tax_rate: '9' }
					]
				}))
			);
			if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
			const made = yield* as.query.order_lines({
				name: 'default',
				where: {
					id: {
						in: created.records.flatMap(({ model, id }) =>
							model === 'order_lines' ? [fixtureId('order_lines', id)] : []
						)
					}
				},
				omit: ['product', 'group']
			});
			const lines = made.rows
				.toSorted((a, b) => String(a.order?.ordered_on).localeCompare(String(b.order?.ordered_on)))
				.map(({ id }) => id);
			expect(lines).toHaveLength(12);
			const targets = yield* Effect.forEach(lines, (line) => t.target('order_lines', line));
			committed(
				yield* as.update.order_lines(targets.map((target) => ({ target, set: { quantity: '12' } })))
			).of('order_lines');
			const order_lines = yield* as.query.order_lines({
				name: 'row',
				where: { id: { in: lines } }
			});
			const floorOn = (line: (typeof lines)[number]) =>
				order_lines.rows.find(({ id }) => id === line)?.floor_on;
			expect(lines.map(floorOn)).toEqual([
				...Array.from({ length: 5 }, () => '2026-08-01'),
				...Array.from({ length: 7 }, () => '2026-09-06')
			]);
		})
	);
});
