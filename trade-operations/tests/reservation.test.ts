import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test, layer } from '@effect/vitest';
import { Effect, Result, Schema } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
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
		const order_lines = yield* (yield* t.as(t.admin)).query.order_lines({
			name: 'row',
			where: { order: { eq: order } }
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
		return yield* as.update.order_lines(updates);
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
					yield* Effect.flip(as.create.orders([orderOf('5', NEXT_WEEK, { reserved: '1' })]))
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
				// strict zero-sum cap: unbalanced Give is ALWAYS refused, never falling back to Available (even with 40 MT Available)
				yield* stock(t, '60', 'GIVE');
				expect(yield* Effect.flip(reserve(t, holder, [held, '9'], [wanting, '52']))).toMatchObject(
					refused('errors.give_unbalanced')
				);
				yield* stock(t, '100', 'GIVE');
				expect(yield* Effect.flip(reserve(t, holder, [held, '9'], [wanting, '52']))).toMatchObject(
					refused('errors.give_unbalanced')
				);
				expect(yield* Effect.flip(reserve(t, holder, [held, '5'], [wanting, '52']))).toMatchObject(
					refused('errors.give_unbalanced')
				);

				// to a delivery whose date has passed it is refused
				const late = yield* place(other, '20', LAST_WEEK, { warehouse: here });
				expect(yield* Effect.flip(reserve(t, holder, [held, '0'], [late, '10']))).toMatchObject(
					refused('errors.reserve_late')
				);
				// and to another region it is ALWAYS refused, even when that region has Available stock
				const elsewhere = yield* place(other, '20', NEXT_WEEK, { warehouse: yield* east(t) });
				expect(
					yield* Effect.flip(reserve(t, holder, [held, '0'], [elsewhere, '10']))
				).toMatchObject(refused('errors.give_region_mismatch'));
				yield* stock(t, '15', 'EAST');
				expect(
					yield* Effect.flip(reserve(t, holder, [held, '0'], [elsewhere, '10']))
				).toMatchObject(refused('errors.give_region_mismatch'));
			})
	);

	test.effect(
		'direct cross-salesperson Give via give_targets + give_reserved is atomic, strict, needs no approval, and works with zero Available or stale stock',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const manager = yield* seller(t, 'xfer-mgr');
				const personA = t.member(['sales'], { teams: ['sales'], email: 'sales-a@test.example' });
				const personB = t.member(['sales'], { teams: ['sales'], email: 'sales-b@test.example' });
				const salesA = yield* t.as(personA);
				const salesB = yield* t.as(personB);
				const admin = yield* t.as(t.admin);
				const here = yield* region(t, 'XFER');
				const eastWh = yield* east(t);
				yield* stock(t, '60', 'XFER');
				yield* stock(t, '100', 'EAST');

				const placeAsSales = (
					as: typeof salesA,
					person: typeof personA,
					quantity: string,
					due: PlainDate,
					over: { warehouse?: Id<'warehouses'>; reserved?: string } = {}
				) =>
					Effect.gen(function* () {
						const res = yield* as.create.orders([
							{
								...orderOf(quantity, due, { warehouse: here, ...over }),
								owner: fixtureId('sys_user', person.id)
							}
						]);
						if (res.kind !== 'pending_approval') throw new Error(JSON.stringify(res));
						yield* manager.approvals.decide(res.request_id, { decision: 'approve' });
						const rec = res.records.find(({ model }) => model === 'orders');
						if (!rec) throw new Error('Expected created order');
						return fixtureId('orders', rec.id);
					});

				// Salesperson A holds 60/60 in XFER (Available = 0) and has a second own order a2
				const a1 = yield* placeAsSales(salesA, personA, '60', NEXT_WEEK, { reserved: '60' });
				const a2 = yield* placeAsSales(salesA, personA, '30', NEXT_WEEK);
				// Salesperson B has an eligible order b1 in XFER, plus cross-region, late, and held orders
				const b1 = yield* placeAsSales(salesB, personB, '40', TOMORROW);
				const bEast = yield* placeAsSales(salesB, personB, '20', NEXT_WEEK, { warehouse: eastWh });
				const bLate = yield* placeAsSales(salesB, personB, '20', LAST_WEEK);
				const bHeld = yield* placeAsSales(salesB, personB, '20', NEXT_WEEK);
				const holdReq = yield* salesB.update.orders([
					{ target: yield* t.target('orders', bHeld), set: { contract_remarks: 'Pending edit' } }
				]);
				if (holdReq.kind !== 'pending_approval') throw new Error(JSON.stringify(holdReq));

				const a1Line = yield* lineOf(t, a1);
				const a2Line = yield* lineOf(t, a2);
				const b1Line = yield* lineOf(t, b1);
				const bEastLine = yield* lineOf(t, bEast);
				const bLateLine = yield* lineOf(t, bLate);
				const bHeldLine = yield* lineOf(t, bHeld);

				const GiveTargets = Schema.Struct({
					targets: Schema.Array(
						Schema.Struct({
							line: Schema.String,
							order_number: Schema.String,
							batch_label: Schema.String,
							date: Schema.String,
							owner_name: Schema.String,
							own: Schema.Boolean,
							unit: Schema.String,
							open_qty: Schema.String,
							reserved: Schema.String,
							rest: Schema.String,
							ordered_on: Schema.String,
							created_at: Schema.String
						})
					)
				});
				const GiveResult = Schema.Struct({
					from_reserved: Schema.String,
					to_reserved: Schema.String,
					notified: Schema.Boolean
				});

				// give_targets lists same-region active non-held deliveries (own + other salespeople) without commercial terms
				const listed = yield* salesA.run('give_targets', { from_line: a1Line.id }, GiveTargets);
				expect(listed.targets.map((row) => row.line)).toEqual([b1Line.id, a2Line.id]);
				expect(listed.targets.find((row) => row.line === b1Line.id)).toMatchObject({
					own: false,
					rest: '40'
				});
				expect(listed.targets.find((row) => row.line === a2Line.id)).toMatchObject({
					own: true,
					rest: '30'
				});
				// Non-owner cannot enumerate targets: another salesperson cannot read the ref, and even a manager/admin who can read it gets owner refusal
				expect(
					yield* Effect.flip(salesB.run('give_targets', { from_line: a1Line.id }, GiveTargets))
				).toMatchObject({ _tag: 'ActRefused', code: 'not_found' });
				expect(
					yield* Effect.flip(manager.run('give_targets', { from_line: a1Line.id }, GiveTargets))
				).toMatchObject(refused('errors.reserve_owner_only'));

				// Direct partial Give to another salesperson commits atomically with ZERO approval, even when Available = 0
				const firstGive = yield* salesA.run(
					'give_reserved',
					{ from_line: a1Line.id, to_line: b1Line.id, amount: '25', unit: 'kg' },
					GiveResult
				);
				expect(firstGive).toEqual({
					from_reserved: '35.000',
					to_reserved: '25.000',
					notified: true
				});
				expect([yield* reservedOf(t, a1), yield* reservedOf(t, b1)]).toEqual([35, 25]);

				// Recipient salesperson received an in-app notification
				const notices = yield* t.db.rows(Schema.Struct({ title: Schema.String }), {
					text: 'SELECT title FROM sys_notification WHERE member = $1',
					params: [personB.id]
				});
				expect(notices.some(({ title }) => title.includes('gave you 0.025 MT'))).toBe(true);

				// Stale Kingdee stock blocks Reserve, yet balanced Give still succeeds
				const staleAt = new Date(Date.parse(t.clock.now()) - 2 * 60 * 60 * 1000).toISOString();
				yield* t.db.write({
					text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
					params: [JSON.stringify({ [feeds.stock]: staleAt, [feeds.commitments]: staleAt })]
				});
				expect(yield* Effect.flip(reserve(t, salesA, [a2, '5']))).toMatchObject(
					refused('errors.reserve_stale')
				);
				const staleGive = yield* salesA.run(
					'give_reserved',
					{ from_line: a1Line.id, to_line: b1Line.id, amount: '10', unit: 'kg' },
					GiveResult
				);
				expect(staleGive).toEqual({
					from_reserved: '25.000',
					to_reserved: '35.000',
					notified: true
				});
				expect([yield* reservedOf(t, a1), yield* reservedOf(t, b1)]).toEqual([25, 35]);

				// Restore fresh stock with plenty Available to prove strict caps never spill into Available
				yield* stock(t, '100', 'XFER');

				// Refusals: over-reserved, over-open, non-positive, same line, cross-region, late, held, non-owner
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: b1Line.id, amount: '26', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.give_exceeds_reserved'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: b1Line.id, amount: '6', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.reserve_above_open'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: b1Line.id, amount: '0', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.give_positive'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: a1Line.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.give_same_line'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: bEastLine.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.give_region_mismatch'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: bLateLine.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.reserve_late'));
				expect(
					yield* Effect.flip(
						salesA.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: bHeldLine.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.give_held'));
				expect(
					yield* Effect.flip(
						salesB.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: b1Line.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject({ _tag: 'ActRefused', code: 'not_found' });
				expect(
					yield* Effect.flip(
						manager.run(
							'give_reserved',
							{ from_line: a1Line.id, to_line: b1Line.id, amount: '5', unit: 'kg' },
							GiveResult
						)
					)
				).toMatchObject(refused('errors.reserve_owner_only'));
				expect([yield* reservedOf(t, a1), yield* reservedOf(t, b1)]).toEqual([25, 35]);

				// Direct API parity: Sales balanced Give commits with NO approval; unbalanced is refused; Reserve STILL requires approval
				expect((yield* reserve(t, salesA, [a1, '15'], [a2, '10'])).kind).toBe('committed');
				expect([yield* reservedOf(t, a1), yield* reservedOf(t, a2)]).toEqual([15, 10]);
				expect(yield* Effect.flip(reserve(t, salesA, [a1, '10'], [a2, '16']))).toMatchObject(
					refused('errors.give_unbalanced')
				);
				expect((yield* reserve(t, salesA, [a2, '15'])).kind).toBe('pending_approval');

				// Administrator API parity: even an admin cannot bypass strict balanced Give or cross-region rules
				const adm1 = yield* place(admin, '20', NEXT_WEEK, { warehouse: here, reserved: '20' });
				const adm2 = yield* place(admin, '20', NEXT_WEEK, { warehouse: here });
				const admEast = yield* place(admin, '20', NEXT_WEEK, { warehouse: eastWh });
				expect(yield* Effect.flip(reserve(t, admin, [adm1, '15'], [adm2, '6']))).toMatchObject(
					refused('errors.give_unbalanced')
				);
				expect(yield* Effect.flip(reserve(t, admin, [adm1, '15'], [admEast, '5']))).toMatchObject(
					refused('errors.give_region_mismatch')
				);
				expect((yield* reserve(t, admin, [adm1, '15'], [adm2, '5'])).kind).toBe('committed');
				expect([yield* reservedOf(t, adm1), yield* reservedOf(t, adm2)]).toEqual([15, 5]);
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
				const waiting = yield* sales.create.orders([
					{
						...orderOf('60', NEXT_WEEK, { reserved: '60', warehouse: here }),
						owner: fixtureId('sys_user', person.id)
					}
				]);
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
				const remarkEdit = yield* sales.update.orders([
					{ target: yield* t.target('orders', own), set: { contract_remarks: 'Approved note' } }
				]);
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
						const order_groups = yield* admin.query.order_groups({
							name: 'row',
							where: { order: { eq: order } }
						});
						const [batch] = order_groups.rows;
						if (!batch) throw new Error('Expected one batch');
						return { id: batch.id, revision: batch.revision };
					});
				const held = (quantity: string, due: PlainDate) =>
					as.create
						.orders([orderOf(quantity, due, { reserved: quantity, warehouse: here })])
						.pipe(Effect.map((outcome) => committed(outcome).of('orders').id));

				// less is wanted: what was reserved above it is let go
				const first = yield* held('40', NEXT_WEEK);
				const { id, revision } = yield* lineOf(t, first);
				yield* as.update.order_lines([{ target: { id, revision }, set: { quantity: '25' } }]);
				expect(yield* reservedOf(t, first)).toBe(25);

				// goods that left on an audited DO come out of the reservation first
				yield* shipped(t, first, '10');
				expect(yield* reservedOf(t, first)).toBe(15);

				// its warehouse moves to another region
				yield* as.update.orders([
					{ target: yield* t.target('orders', first), set: { warehouse: yield* east(t) } }
				]);
				expect(yield* reservedOf(t, first)).toBe(0);

				// its order is archived, and brought back with nothing reserved
				const second = yield* held('20', NEXT_WEEK);
				for (const archived of [true, false])
					yield* as.update.orders([
						{ target: yield* t.target('orders', second), set: { archived } }
					]);
				expect(yield* reservedOf(t, second)).toBe(0);

				// Kingdee voids its order
				const third = yield* held('20', NEXT_WEEK);
				yield* confirm(t, third);
				const orders = yield* admin.query.orders({
					name: 'row',
					where: { id: { eq: third } },
					limit: 1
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
				yield* as.update.order_groups([
					{
						target: yield* batchOf(fourth),
						set: { estimated_delivery_date: PlainDate.make('2026-10-21') }
					}
				]);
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
					yield* as.create.orders([
						{ ...order, lines: lines.map(({ batch_sequence: _batch, ...line }) => line) }
					])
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
				const order_lines = yield* admin.query.order_lines({
					name: 'default',
					limit: 200,
					omit: ['product']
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
					const fits = giver
						? (wants.get(taker.id) ?? 0) <= taker.quantity &&
							taker.warehouse !== null &&
							giver.warehouse !== null &&
							taker.warehouse === giver.warehouse &&
							taker.date >= TODAY &&
							giver.date >= TODAY
						: (wants.get(taker.id) ?? 0) <= taker.quantity &&
							(!raised ||
								(taker.warehouse !== null &&
									taker.date >= TODAY &&
									(reservedIn(after, taker.warehouse) <= reservedIn(lines, taker.warehouse) ||
										availableIn(after, taker.warehouse) >= 0)));
					const answer = yield* Effect.result(
						as.update.order_lines(
							lines
								.filter(({ id }) => wants.has(id))
								.map(({ id, revision }) => ({
									target: { id, revision },
									set: { reserved: String(wants.get(id) ?? 0) }
								}))
						)
					);
					expect(Result.isSuccess(answer), `${what} in step ${step}`).toBe(fits);
					tally[fits ? 'yes' : 'no'] += 1;
				} else {
					const { id, revision, order, group, quantity } = one(lines);
					if (what === 'less')
						yield* as.update.order_lines([
							{ target: { id, revision }, set: { quantity: String(whole(1, quantity)) } }
						]);
					else if (what === 'date')
						yield* as.update.order_groups([
							{
								target: { id: group.id, revision: group.revision },
								set: { estimated_delivery_date: one(dates) }
							}
						]);
					else
						yield* as.update.orders([
							{
								target: { id: order.id, revision: order.revision },
								set: what === 'move' ? { warehouse: one(stores) } : { archived: true }
							}
						]);
				}
				lines = yield* stored;
				for (const [at, most] of held)
					expect(reservedIn(lines, at), `after ${what} in step ${step}`).toBeLessThanOrEqual(most);
			}
			// both answers were really given, many times
			expect(Math.min(tally.yes, tally.no)).toBeGreaterThan(10);
		})
);
