import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test, layer } from '@effect/vitest';
import { Effect, Result } from 'effect';
import { Trade, confirm, shared, workspace, type T } from './kit.js';
import {
	LAST_WEEK,
	NEXT_WEEK,
	TODAY,
	TOMORROW,
	WEST,
	east,
	orderOf,
	place,
	region,
	seller,
	stock,
	type Actor
} from './stock-kit.js';
import { fromKingdee, setKingdeeOrder } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

const refused = (key: string) => ({ _tag: 'ActRefused', key });

/** The one line of an order, as it now stands. */
const lineOf = (t: T, order: Id<'orders'>) =>
	Effect.gen(function* () {
		const { order_lines } = yield* (yield* t.as(t.admin)).query({
			order_lines: { where: { order: { eq: order } }, fields: ['revision', 'reserved', 'line_key'] }
		});
		const [line] = order_lines.rows;
		if (!line) throw new Error('Expected one line');
		return line;
	});
/** Kingdee's read of the line once a DO for so much of it is audited. */
const shipped = (t: T, order: Id<'orders'>, shipped_quantity: string) =>
	Effect.andThen(fromKingdee(t, order, { shipped_quantity }), t.run_due());
const reservedOf = (t: T, order: Id<'orders'>) =>
	Effect.map(lineOf(t, order), ({ reserved }) => Number(reserved));
/** Sets what is reserved for the one line of each order, in one write. */
const reserve = (t: T, as: Actor, ...wanted: readonly (readonly [Id<'orders'>, string])[]) =>
	Effect.gen(function* () {
		const updates = [];
		for (const [order, reserved] of wanted) {
			const { id, revision } = yield* lineOf(t, order);
			updates.push({ target: { id, revision }, set: { reserved } });
		}
		return yield* as.act({ 'order_lines.update': updates });
	});

// One workspace for these: the first counts what is Available before Kingdee is read, so it runs first, and every other
// test reserves in a region of its own. The clock only moves forward, through the last two.
layer(shared({ links: null }), { excludeTestServices: true })('reserving goods', (test) => {
	test.effect(
		'goods are reserved only out of what is Available in the region the order ships from',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* seller(t);
				const long = yield* place(as, '60', NEXT_WEEK);
				// nothing is known of the stock before Kingdee is read: nothing can be reserved
				expect(yield* Effect.flip(reserve(t, as, [long, '60']))).toMatchObject(
					refused('errors.reserve_stale')
				);

				yield* stock(t, '100');
				expect(yield* Effect.flip(reserve(t, as, [long, '61']))).toMatchObject(
					refused('errors.reserve_above_open')
				);
				expect((yield* reserve(t, as, [long, '60'])).kind).toBe('committed');
				// 100 in stock and 60 reserved: 40 can still be reserved, and no more
				const soon = yield* place(as, '60', TOMORROW);
				expect(yield* Effect.flip(reserve(t, as, [soon, '41']))).toMatchObject({
					...refused('errors.reserve_unavailable'),
					field: 'reserved',
					values: { available: '0.04', unit: 'MT' }
				});
				expect((yield* reserve(t, as, [soon, '40'])).kind).toBe('committed');
				// a new order may reserve as it is placed, by the same rule
				expect(
					yield* Effect.flip(
						as.act({ 'orders.create': [orderOf('5', NEXT_WEEK, { reserved: '1' })] })
					)
				).toMatchObject(refused('errors.reserve_unavailable'));

				// what a delivery due today needs is left out of Available, reserved or not
				expect((yield* reserve(t, as, [soon, '0'])).kind).toBe('committed');
				yield* place(as, '30', TODAY);
				expect(yield* Effect.flip(reserve(t, as, [soon, '11']))).toMatchObject(
					refused('errors.reserve_unavailable')
				);
				// a purchase never counts, in Kingdee or not, however soon it is due
				const bought = yield* place(as, '500', TODAY, { direction: 'purchasing' });
				yield* confirm(t, bought);
				expect(yield* Effect.flip(reserve(t, as, [soon, '11']))).toMatchObject(
					refused('errors.reserve_unavailable')
				);
				expect((yield* reserve(t, as, [soon, '10'])).kind).toBe('committed');

				// only a sale reserves; a delivery whose date has passed, or with no warehouse, cannot
				expect(yield* Effect.flip(reserve(t, as, [bought, '1']))).toMatchObject(
					refused('errors.reserve_sales_only')
				);
				expect((yield* reserve(t, as, [soon, '0'])).kind).toBe('committed');
				const late = yield* place(as, '5', LAST_WEEK);
				expect(yield* Effect.flip(reserve(t, as, [late, '5']))).toMatchObject(
					refused('errors.reserve_late')
				);
				const nowhere = yield* place(as, '5', NEXT_WEEK, { warehouse: null });
				expect(yield* Effect.flip(reserve(t, as, [nowhere, '5']))).toMatchObject(
					refused('errors.reserve_no_warehouse')
				);
			})
	);

	test.effect(
		'a reservation is given by its own salesperson, never taken, and only inside one region',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const holder = yield* seller(t, 'giver');
				const other = yield* seller(t, 'other');
				const admin = yield* t.as(t.admin);
				const here = yield* region(t, 'GIVE');
				yield* stock(t, '100', 'GIVE');
				const held = yield* place(holder, '60', NEXT_WEEK, { warehouse: here });
				const wanting = yield* place(other, '60', TOMORROW, { warehouse: here });
				expect((yield* reserve(t, holder, [held, '60'])).kind).toBe('committed');

				// nobody else lets go of it: not another salesperson, and not an administrator
				expect(yield* Effect.flip(reserve(t, other, [held, '0']))).toMatchObject(
					refused('errors.manager_own_so_only')
				);
				expect(yield* Effect.flip(reserve(t, other, [held, '10'], [wanting, '50']))).toMatchObject(
					refused('errors.manager_own_so_only')
				);
				expect(yield* Effect.flip(reserve(t, admin, [held, '10'], [wanting, '50']))).toMatchObject(
					refused('errors.reserve_owner_only')
				);

				// its own salesperson gives 50 of it: only 40 are Available, and none is needed, as the region holds no more
				expect((yield* reserve(t, holder, [held, '10'], [wanting, '50'])).kind).toBe('committed');
				expect([yield* reservedOf(t, held), yield* reservedOf(t, wanting)]).toEqual([10, 50]);
				// what it gives beyond what it lets go is a reservation like any other, out of what is Available
				yield* stock(t, '60', 'GIVE');
				expect(yield* Effect.flip(reserve(t, holder, [held, '9'], [wanting, '52']))).toMatchObject(
					refused('errors.reserve_unavailable')
				);
				yield* stock(t, '100', 'GIVE');

				// to a delivery whose date has passed it is refused
				const late = yield* place(other, '20', LAST_WEEK, { warehouse: here });
				expect(yield* Effect.flip(reserve(t, holder, [held, '0'], [late, '10']))).toMatchObject(
					refused('errors.reserve_late')
				);
				// and to another region it is a reservation there, out of what is Available there
				const elsewhere = yield* place(other, '20', NEXT_WEEK, { warehouse: yield* east(t) });
				expect(
					yield* Effect.flip(reserve(t, holder, [held, '0'], [elsewhere, '10']))
				).toMatchObject(refused('errors.reserve_unavailable'));
				yield* stock(t, '15', 'EAST');
				expect((yield* reserve(t, holder, [held, '0'], [elsewhere, '10'])).kind).toBe('committed');
			})
	);

	test.effect(
		'a reservation waiting for approval keeps nobody else from the goods, and must still fit when it is approved',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const manager = yield* seller(t, 'approver');
				const person = t.member(['sales'], { teams: ['sales'] });
				const sales = yield* t.as(person);
				const here = yield* region(t, 'WAIT');
				yield* stock(t, '100', 'WAIT');
				const waiting = yield* sales.act({
					'orders.create': [
						{
							...orderOf('60', NEXT_WEEK, { reserved: '60', warehouse: here }),
							owner: fixtureId('sys_user', person.id)
						}
					]
				});
				if (waiting.kind !== 'pending_approval') throw new Error(JSON.stringify(waiting));
				// it takes nothing yet: another may reserve the same goods, and whichever is approved first has them
				const other = yield* place(manager, '60', NEXT_WEEK, { warehouse: here });
				expect((yield* reserve(t, manager, [other, '41'])).kind).toBe('committed');
				expect(
					yield* Effect.flip(manager.approvals.decide(waiting.request_id, { decision: 'approve' }))
				).toMatchObject({
					_tag: 'ActRefused',
					message: expect.stringContaining('Kingdee now holds 0.1 MT')
				});
				expect((yield* reserve(t, manager, [other, '0'])).kind).toBe('committed');
				// goods leave Kingdee before the approval: it is refused until the stock holds it again
				yield* stock(t, '50', 'WAIT');
				expect(
					yield* Effect.flip(manager.approvals.decide(waiting.request_id, { decision: 'approve' }))
				).toMatchObject({
					_tag: 'ActRefused',
					message: expect.stringContaining('Kingdee now holds 0.05 MT')
				});
				yield* stock(t, '100', 'WAIT');
				yield* manager.approvals.decide(waiting.request_id, { decision: 'approve' });

				// letting go takes effect at once; reserving goes to a manager
				const order = waiting.records.find(({ model }) => model === 'orders');
				if (!order) throw new Error('Expected the approved order');
				const own = fixtureId('orders', order.id);
				expect((yield* reserve(t, sales, [own, '20'])).kind).toBe('committed');
				const raising = yield* reserve(t, sales, [own, '50']);
				if (raising.kind !== 'pending_approval') throw new Error(JSON.stringify(raising));
				// a new today order arrives while the reservation waits, pushing Available negative (100 - 50 - 60 = -10)
				const dueToday = yield* place(manager, '60', TODAY, { warehouse: here });
				expect(
					yield* Effect.flip(manager.approvals.decide(raising.request_id, { decision: 'approve' }))
				).toMatchObject({
					_tag: 'ActRefused',
					message: expect.stringContaining(
						'with 0.06 MT due today leaves less than the 0.05 MT reserved'
					)
				});
				// what waits is in nobody's way: 100 - 20 reserved - 60 due leaves 20 to the others
				expect((yield* reserve(t, manager, [dueToday, '10'])).kind).toBe('committed');
				expect((yield* reserve(t, manager, [dueToday, '0'])).kind).toBe('committed');
				// but an overbooked today, where Available is negative, reserves nothing
				yield* stock(t, '70', 'WAIT');
				expect(yield* Effect.flip(reserve(t, manager, [dueToday, '10']))).toMatchObject(
					refused('errors.reserve_unavailable')
				);
				// once stock covers today's demand + reservation again, approval succeeds
				yield* stock(t, '110', 'WAIT');
				yield* manager.approvals.decide(raising.request_id, { decision: 'approve' });
				// an unrelated edit on an already-reserved order still approves even when Available later goes negative
				yield* place(manager, '20', TODAY, { warehouse: here });
				const remarkEdit = yield* sales.act({
					'orders.update': [
						{ target: yield* t.target('orders', own), set: { contract_remarks: 'Approved note' } }
					]
				});
				if (remarkEdit.kind !== 'pending_approval') throw new Error(JSON.stringify(remarkEdit));
				yield* manager.approvals.decide(remarkEdit.request_id, { decision: 'approve' });
			})
	);

	test.effect('two reservations reaching for the last goods at once: one gets them', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* seller(t, 'racer');
			const here = yield* region(t, 'RACE');
			yield* stock(t, '50', 'RACE');
			const first = yield* place(as, '40', NEXT_WEEK, { warehouse: here });
			const second = yield* place(as, '40', NEXT_WEEK, { warehouse: here });
			const both = yield* Effect.all(
				[first, second].map((order) => Effect.result(reserve(t, as, [order, '30']))),
				{ concurrency: 2 }
			);
			expect(both.filter(Result.isSuccess)).toHaveLength(1);
			expect(both.filter(Result.isFailure).map(({ failure }) => failure)).toMatchObject([
				refused('errors.reserve_unavailable')
			]);
			expect((yield* reservedOf(t, first)) + (yield* reservedOf(t, second))).toBe(30);
		})
	);

	test.effect(
		'a reservation ends with what it rests on, and a new date does not bring it back',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* seller(t, 'rester');
				const admin = yield* t.as(t.admin);
				const here = yield* region(t, 'REST');
				yield* stock(t, '100', 'REST');
				const batchOf = (order: Id<'orders'>) =>
					Effect.gen(function* () {
						const { order_groups } = yield* admin.query({
							order_groups: { where: { order: { eq: order } }, fields: ['revision'] }
						});
						const [batch] = order_groups.rows;
						if (!batch) throw new Error('Expected one batch');
						return { id: batch.id, revision: batch.revision };
					});
				const held = (quantity: string, due: PlainDate) =>
					as
						.act({
							'orders.create': [orderOf(quantity, due, { reserved: quantity, warehouse: here })]
						})
						.pipe(Effect.map((outcome) => committed(outcome).of('orders').id));

				// less is wanted: what was reserved above it is let go
				const first = yield* held('40', NEXT_WEEK);
				const { id, revision } = yield* lineOf(t, first);
				yield* as.act({
					'order_lines.update': [{ target: { id, revision }, set: { quantity: '25' } }]
				});
				expect(yield* reservedOf(t, first)).toBe(25);

				// goods that left on an audited DO come out of the reservation first
				yield* shipped(t, first, '10');
				expect(yield* reservedOf(t, first)).toBe(15);

				// its warehouse moves to another region
				yield* as.act({
					'orders.update': [
						{ target: yield* t.target('orders', first), set: { warehouse: yield* east(t) } }
					]
				});
				expect(yield* reservedOf(t, first)).toBe(0);

				// its order is archived, and brought back with nothing reserved
				const second = yield* held('20', NEXT_WEEK);
				for (const archived of [true, false])
					yield* as.act({
						'orders.update': [{ target: yield* t.target('orders', second), set: { archived } }]
					});
				expect(yield* reservedOf(t, second)).toBe(0);

				// Kingdee voids its order
				const third = yield* held('20', NEXT_WEEK);
				yield* confirm(t, third);
				const { orders } = yield* admin.query({
					orders: { where: { id: { eq: third } }, fields: ['source_order_key'], limit: 1 }
				});
				yield* setKingdeeOrder(t, orders.rows[0]?.source_order_key ?? '', 'void');
				yield* t.run_due();
				expect(yield* reservedOf(t, third)).toBe(0);

				// its date passes: it counts for nothing, so the goods can be reserved again, and a new date clears it
				const fourth = yield* held('30', TOMORROW);
				t.clock.set('2026-10-13T00:00:00Z');
				yield* stock(t, '100', 'REST');
				// what the late delivery still needs stays out of Available
				const next = yield* held('70', PlainDate.make('2026-10-20'));
				expect(yield* reservedOf(t, fourth)).toBe(30);
				yield* as.act({
					'order_groups.update': [
						{
							target: yield* batchOf(fourth),
							set: { estimated_delivery_date: PlainDate.make('2026-10-21') }
						}
					]
				});
				expect([yield* reservedOf(t, fourth), yield* reservedOf(t, next)]).toEqual([0, 70]);
			})
	);

	test.effect(
		'a reserved line with no batch goes by its order’s own date, and lets go once that has passed',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* seller(t, 'loose');
				const here = yield* region(t, 'LOOSE');
				// the day after the one the test before it ends on
				const due = PlainDate.make('2026-10-14');
				yield* stock(t, '100', 'LOOSE');
				const {
					groups: _groups,
					lines,
					...order
				} = orderOf('40', due, { reserved: '40', warehouse: here });
				const id = committed(
					yield* as.act({
						'orders.create': [
							{ ...order, lines: lines.map(({ batch_sequence: _batch, ...line }) => line) }
						]
					})
				).of('orders').id;
				expect(yield* reservedOf(t, id)).toBe(40);
				t.clock.set('2026-10-15T00:00:30Z');
				yield* t.run_due();
				expect(yield* reservedOf(t, id)).toBe(0);
			})
	);
});

test.live(
	'whatever is done in whatever order, a region never has more reserved than it holds',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* seller(t);
			const EAST = yield* east(t);
			const held = new Map<Id<'warehouses'>, number>([
				[WEST, 100],
				[EAST, 60]
			]);
			yield* stock(t, '100');
			yield* stock(t, '60', 'EAST');
			let state = 48611;
			const whole = (least: number, most: number) => {
				state = (state * 48271) % 2147483647;
				return least + (state % (most - least + 1));
			};
			const one = <A>(from: readonly A[]) => {
				const picked = from[whole(0, from.length - 1)];
				if (picked === undefined) throw new Error('Expected something to pick');
				return picked;
			};
			const dates = [LAST_WEEK, TODAY, TOMORROW, NEXT_WEEK, NEXT_WEEK];
			const stores = [WEST, WEST, EAST, null];
			const admin = yield* t.as(t.admin);
			/** Every line as it is stored, counted by hand: nothing here comes from the code that decides. */
			const stored = Effect.gen(function* () {
				const { order_lines } = yield* admin.query({
					order_lines: {
						fields: ['revision', 'quantity', 'reserved'],
						order: { fields: ['number', 'warehouse', 'archived', 'revision'] },
						group: { fields: ['estimated_delivery_date', 'revision'] },
						limit: 200
					}
				});
				// in the order they were made, so every run does the same
				const made = order_lines.rows.toSorted((a, b) =>
					(a.order?.number ?? '').localeCompare(b.order?.number ?? '')
				);
				return made.flatMap(({ order, group, ...line }) =>
					order && group && !order.archived
						? [
								{
									...line,
									order,
									group,
									quantity: Number(line.quantity),
									reserved: Number(line.reserved),
									warehouse: order.warehouse,
									date: group.estimated_delivery_date
								}
							]
						: []
				);
			});
			type Stored = Effect.Success<typeof stored>;
			const keeps = (line: Stored[number]) =>
				line.warehouse !== null && line.date >= TODAY ? line.reserved : 0;
			const reservedIn = (lines: Stored, at: Id<'warehouses'>) =>
				lines.filter(({ warehouse }) => warehouse === at).reduce((sum, l) => sum + keeps(l), 0);
			const availableIn = (lines: Stored, at: Id<'warehouses'>) =>
				(held.get(at) ?? 0) -
				reservedIn(lines, at) -
				lines
					.filter((l) => l.date === TODAY && (l.warehouse === at || l.warehouse === null))
					.reduce((sum, l) => sum + l.quantity - keeps(l), 0);
			const tally = { yes: 0, no: 0 };
			// nothing is written between one step's last read and the next step: each starts from what the last one left
			let lines = yield* stored;
			for (let step = 0; step < 120; step += 1) {
				const what =
					lines.length < 5
						? 'order'
						: one([
								'order',
								'reserve',
								'reserve',
								'reserve',
								'give',
								'less',
								'date',
								'move',
								'cancel'
							]);
				if (what === 'order') {
					// an order is never refused for stock
					yield* place(as, String(whole(5, 70)), one(dates), { warehouse: one(stores) });
				} else if (what === 'reserve' || what === 'give') {
					const taker = one(lines);
					const giver =
						what === 'give' ? lines.find((l) => l.reserved > 0 && l.id !== taker.id) : null;
					if (what === 'give' && !giver) continue;
					const by = giver ? whole(1, giver.reserved) : 0;
					const wants = new Map([
						[taker.id, giver ? taker.reserved + by : whole(0, taker.quantity)],
						...(giver ? [[giver.id, giver.reserved - by] as const] : [])
					]);
					const after = lines.map((l) => ({ ...l, reserved: wants.get(l.id) ?? l.reserved }));
					const raised = (wants.get(taker.id) ?? 0) > taker.reserved;
					const fits =
						(wants.get(taker.id) ?? 0) <= taker.quantity &&
						(!raised ||
							(taker.warehouse !== null &&
								taker.date >= TODAY &&
								(reservedIn(after, taker.warehouse) <= reservedIn(lines, taker.warehouse) ||
									availableIn(after, taker.warehouse) >= 0)));
					const answer = yield* Effect.result(
						as.act({
							'order_lines.update': lines
								.filter(({ id }) => wants.has(id))
								.map(({ id, revision }) => ({
									target: { id, revision },
									set: { reserved: String(wants.get(id) ?? 0) }
								}))
						})
					);
					expect(Result.isSuccess(answer), `${what} in step ${step}`).toBe(fits);
					tally[fits ? 'yes' : 'no'] += 1;
				} else {
					const { id, revision, order, group, quantity } = one(lines);
					yield* as.act(
						what === 'less'
							? {
									'order_lines.update': [
										{ target: { id, revision }, set: { quantity: String(whole(1, quantity)) } }
									]
								}
							: what === 'date'
								? {
										'order_groups.update': [
											{
												target: { id: group.id, revision: group.revision },
												set: { estimated_delivery_date: one(dates) }
											}
										]
									}
								: {
										'orders.update': [
											{
												target: { id: order.id, revision: order.revision },
												set: what === 'move' ? { warehouse: one(stores) } : { archived: true }
											}
										]
									}
					);
				}
				lines = yield* stored;
				for (const [at, most] of held)
					expect(reservedIn(lines, at), `after ${what} in step ${step}`).toBeLessThanOrEqual(most);
			}
			// both answers were really given, many times
			expect(Math.min(tally.yes, tally.no)).toBeGreaterThan(10);
		})
);
