// The impact of an order is one calculation over what is committed and the order as it stands now: what everybody sees
// against what they will see once it is saved. These tests run it against the workspace itself: whatever is committed
// around it, in whatever order, what a form says before its save is what the save does, and working it out once after
// many changes is the same as after each.
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect } from 'effect';
import { orderImpactOf, type Affected, type OrderNow } from '../src/lib/order-impact.js';
import { project, type Delivery } from '../src/lib/projection.js';
import { formatQty } from '../src/lib/quantities.js';
import {
	openLinesRead,
	stockAvailability,
	stockAvailabilityRead,
	type StockAvailabilityAnswer
} from '../src/lib/stock-availability.js';
import { businessRows } from './business-source.js';
import { PRODUCT, workspace, type T } from './kit.js';
import {
	TODAY,
	TOMORROW,
	WEST,
	east,
	orderOf,
	place,
	seller,
	stock,
	type Actor
} from './stock-kit.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

const book = (as: Actor) => as.query(stockAvailabilityRead);
const at = (t: T) => ({ today: TODAY, now: Date.parse(t.clock.now()) });
/** What a page shows of an impact: the order's own deliveries by what they are, every other by which it is. */
const told = ({ affected }: { readonly affected: readonly Affected[] }) =>
	affected.map(({ part, product, delivery, was }) => ({
		part,
		product: product.$id,
		delivery:
			part === 'own' ? [delivery.line.date, formatQty(delivery.open)] : delivery.line.lineId,
		left: delivery.left && formatQty(delivery.left),
		answer: delivery.answer,
		was: was?.left ? formatQty(was.left) : null
	}));
/** Every delivery as everybody sees it, worked out the long way: the whole book, every product. */
type Seen = {
	readonly product: string;
	readonly order: string | null;
	readonly delivery: Delivery;
};
const world = (committed: StockAvailabilityAnswer, when: ReturnType<typeof at>) =>
	new Map(
		stockAvailability(committed, when).products.flatMap((product) =>
			project({ today: when.today, ...product.parts }).deliveries.map(
				(delivery): readonly [string, Seen] => [
					delivery.line.lineId,
					{
						product: product.$id,
						order: delivery.line.kind === 'order' ? delivery.line.orderId : null,
						delivery
					}
				]
			)
		)
	);
/** What a page shows of the others an order moves, in an order of its own. */
const others = <Row extends { readonly part: string; readonly delivery: unknown }>(
	rows: readonly Row[]
) =>
	rows
		.filter(({ part }) => part !== 'own')
		.toSorted((a, b) => String(a.delivery).localeCompare(String(b.delivery)));
/**
 * What a save did to the others, the long way: the world everybody saw before it against the one they see after it.
 * A delivery is told when it becomes short or short by more, or is left with less and still covered.
 */
const longWay = (
	was: ReturnType<typeof world>,
	becomes: ReturnType<typeof world>,
	order: Id<'orders'>
) =>
	others(
		[...becomes].flatMap(([id, after]) => {
			const prior = was.get(id);
			const left = after.delivery.left;
			const had = prior?.delivery.left;
			if (!prior || after.order === order || left == null || had == null) return [];
			const now = after.delivery.answer;
			const then = prior.delivery.answer;
			const worse =
				now.kind === 'short' &&
				(then.kind !== 'short' || BigDecimal.isGreaterThan(now.by, then.by));
			const less = now.kind !== 'short' && BigDecimal.isLessThan(left, had);
			return worse || less
				? [
						{
							part: worse ? ('short' as const) : ('less' as const),
							product: after.product,
							delivery: id,
							left: formatQty(left),
							answer: now,
							was: formatQty(had)
						}
					]
				: [];
		})
	);

/** A second product, so that what happens to one can be told from what happens to the other. */
const second = (t: T) =>
	Effect.gen(function* () {
		const as = yield* t.as(t.admin);
		const { products } = yield* as.query({
			products: { where: { id: { eq: PRODUCT } }, limit: 1 }
		});
		const [first] = products.rows;
		if (!first) throw new Error('Expected the product');
		yield* businessRows(t, 'products', [
			{
				external_code: 'RESIN-B',
				source_number: 'RESIN-B',
				name: 'Resin B',
				unit: 'kg',
				active: true,
				source_updated_at: '2026-10-09T00:00:00Z'
			}
		]);
		const made = yield* as.query({
			products: { where: { external_code: { eq: 'RESIN-B' } }, fields: ['id'], limit: 1 }
		});
		const [found] = made.products.rows;
		if (!found) throw new Error('Expected the second product');
		return found.id;
	});

test.live('what a form shows is what the saved order shows, however the book moves around it', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* seller(t);
		const EAST = yield* east(t);
		const other = yield* second(t);
		yield* stock(t, '120');
		yield* stock(t, '60', 'EAST');
		let state = 20261219;
		const whole = (least: number, most: number) => {
			state = (state * 48271) % 2147483647;
			return least + (state % (most - least + 1));
		};
		const one = <A>(from: readonly A[]) => {
			const picked = from[whole(0, from.length - 1)];
			if (picked === undefined) throw new Error('Expected something to pick');
			return picked;
		};
		const store = () => one([WEST, WEST, EAST]);
		const day = () => PlainDate.addDays(TODAY, whole(-3, 14));
		type Line = { product: Id<'products'>; quantity: string; date: PlainDate };
		// each batch of an order has a date of its own
		const lines = () => {
			const from = day();
			return Array.from({ length: whole(1, 3) }, (_, index): Line => ({
				product: index === 0 ? PRODUCT : one([PRODUCT, other]),
				quantity: String(whole(5, 60)),
				date: PlainDate.addDays(from, index * 2)
			}));
		};
		const write = (warehouse: Id<'warehouses'>, written: readonly Line[]) => {
			const [base] = [orderOf('1', TODAY, { warehouse })];
			const [template] = base.lines;
			if (!template) throw new Error('Expected a line');
			return {
				...base,
				groups: written.map(({ date }, index) => ({
					sequence: index + 1,
					estimated_delivery_date: date
				})),
				lines: written.map(({ product, quantity }, index) => ({
					...template,
					batch_sequence: index + 1,
					product,
					quantity
				}))
			};
		};
		const now = (
			order: Id<'orders'> | null,
			warehouse: Id<'warehouses'>,
			written: readonly Line[]
		) =>
			({
				order,
				direction: 'sales',
				written: {
					warehouse,
					ordered_on: null,
					lines: written.map(({ product, quantity, date }) => ({
						id: null,
						product,
						open: quantity,
						date
					}))
				}
			}) satisfies OrderNow;

		// a form left open from the start: one page works it out after every change, another only at the end
		const open = now(null, WEST, [
			{ product: PRODUCT, quantity: '35', date: PlainDate.addDays(TODAY, 4) },
			{ product: other, quantity: '9', date: PlainDate.addDays(TODAY, 2) }
		]);
		let eachTime: ReturnType<typeof told> = [];
		// what the run must have met to prove anything
		const met = { new: 0, edit: 0, stock: 0, buy: 0, short: 0, answers: new Set<string>() };
		const placed: Id<'orders'>[] = [];
		// the book as committed: read again after each write, and nothing else writes in between
		let latest = yield* book(as);
		for (let round = 0; round < 40; round += 1) {
			t.clock.set(new Date(Date.parse('2026-10-10T00:00:00Z') + round * 60_000).toISOString());
			const kind = one(['new', 'new', 'new', 'edit', 'edit', 'stock', 'buy'] as const);
			const target = kind === 'edit' && placed.length > 0 ? one(placed) : null;
			if (kind === 'stock') {
				yield* stock(t, String(whole(20, 200)));
				latest = yield* book(as);
			} else if (kind === 'buy') {
				yield* place(as, String(whole(10, 80)), day(), { direction: 'purchasing' });
				latest = yield* book(as);
			} else if (target === null) {
				const warehouse = store();
				const written = lines();
				const seen = world(latest, at(t));
				const before = told(orderImpactOf(latest, now(null, warehouse, written), at(t)));
				const id = committed(yield* as.act({ 'orders.create': [write(warehouse, written)] })).of(
					'orders'
				).id;
				placed.push(id);
				latest = yield* book(as);
				// its own deliveries stand as the form said; once saved it is what everybody sees, and moves nobody any more
				expect(
					told(orderImpactOf(latest, { order: id, direction: 'sales', written: null }, at(t)))
				).toEqual(before.filter(({ part }) => part === 'own'));
				// and what the form said of the others is what the save did to them
				expect(others(before)).toEqual(longWay(seen, world(latest, at(t)), id));
			} else {
				const answer = yield* as.query({
					order_lines: {
						where: { order: { eq: target } },
						fields: ['revision', 'quantity', 'product', 'group'],
						group: { fields: ['estimated_delivery_date', 'revision'] },
						order_by: { created_at: 'asc' },
						limit: 10
					}
				});
				const held = answer.order_lines.rows;
				const [changed] = held;
				if (!changed?.group) throw new Error('Expected a line in a batch');
				const quantity = String(whole(5, 90));
				const date = day();
				const warehouse = store();
				const batch = changed.group;
				const seen = world(latest, at(t));
				const before = told(
					orderImpactOf(
						latest,
						{
							order: target,
							direction: 'sales',
							written: {
								warehouse,
								ordered_on: null,
								lines: held.map((line) => ({
									id: line.id,
									product: line.product,
									open: line.id === changed.id ? quantity : line.quantity,
									date:
										line.group?.id === batch.id
											? date
											: (line.group?.estimated_delivery_date ?? null)
								}))
							}
						},
						at(t)
					)
				);
				const outcome = yield* Effect.result(
					as.act({
						'orders.update': [
							{
								target: yield* t.target('orders', target),
								set: {
									warehouse,
									groups: {
										update: [
											{
												target: { id: batch.id, revision: batch.revision },
												set: { estimated_delivery_date: date }
											}
										]
									},
									lines: {
										update: [
											{
												target: { id: changed.id, revision: changed.revision },
												set: { quantity }
											}
										]
									}
								}
							}
						]
					})
				);
				// two batches of an order cannot share a date: such an edit is refused, and nothing of it is committed
				if (outcome._tag === 'Failure') continue;
				met.edit += 1;
				latest = yield* book(as);
				expect(
					told(orderImpactOf(latest, { order: target, direction: 'sales', written: null }, at(t)))
				).toEqual(before.filter(({ part }) => part === 'own'));
				expect(others(before)).toEqual(longWay(seen, world(latest, at(t)), target));
			}
			if (kind !== 'edit') met[kind] += 1;
			eachTime = told(orderImpactOf(latest, open, at(t)));
			met.answers.add(JSON.stringify(eachTime));
			if (eachTime.some(({ answer }) => answer.kind === 'short')) met.short += 1;
		}
		expect(Math.min(met.new, met.edit, met.stock, met.buy, met.short)).toBeGreaterThan(0);
		expect(met.answers.size).toBeGreaterThan(5);
		expect(told(orderImpactOf(yield* book(as), open, at(t)))).toEqual(eachTime);
	})
);

test.live(
	'an order waiting for approval has its impact for its readers, and none for others yet',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const manager = yield* seller(t);
			const person = t.member(['sales'], { teams: ['sales'] });
			const sales = yield* t.as(person);
			yield* stock(t, '100');
			const later = yield* place(manager, '70', PlainDate.addDays(TODAY, 9));
			const form: OrderNow = {
				order: null,
				direction: 'sales',
				written: {
					warehouse: WEST,
					ordered_on: null,
					lines: [{ id: null, product: PRODUCT, open: '60', date: PlainDate.addDays(TODAY, 3) }]
				}
			};
			// someone else is writing one at the same time, for a later day: it is OK until the first one is there
			const meanwhile: OrderNow = {
				order: null,
				direction: 'sales',
				written: {
					warehouse: WEST,
					ordered_on: null,
					lines: [{ id: null, product: PRODUCT, open: '20', date: PlainDate.addDays(TODAY, 12) }]
				}
			};
			const answers = ({ affected }: { readonly affected: readonly Affected[] }) =>
				affected.map(({ part, delivery }) => [part, delivery.answer.kind]);
			expect(answers(orderImpactOf(yield* book(manager), meanwhile, at(t)))).toEqual([
				['own', 'ok']
			]);
			const before = told(orderImpactOf(yield* book(manager), form, at(t)));
			expect(before.filter(({ part }) => part === 'short')).toHaveLength(1);
			t.clock.set('2026-10-10T00:01:00Z');
			const waiting = yield* sales.act({
				'orders.create': [
					{ ...orderOf('60', PlainDate.addDays(TODAY, 3)), owner: fixtureId('sys_user', person.id) }
				]
			});
			if (waiting.kind !== 'pending_approval') throw new Error(JSON.stringify(waiting));
			const made = waiting.records.find(({ model }) => model === 'orders');
			if (!made) throw new Error('Expected the order');
			const now = {
				order: fixtureId('orders', made.id),
				direction: 'sales',
				written: null
			} satisfies OrderNow;
			const stored = Effect.map(
				manager.query({
					order_lines: {
						...openLinesRead,
						where: { ...openLinesRead.where, order: { is: { id: { eq: now.order } } } }
					}
				}),
				({ order_lines }) => order_lines.rows
			);
			// whoever reads the order sees what it would do; whoever is writing another does not have it in the way
			const requested = yield* stored;
			expect(
				told(orderImpactOf(yield* book(manager), now, { ...at(t), stored: requested }))
			).toEqual(before);
			expect(answers(orderImpactOf(yield* book(manager), meanwhile, at(t)))).toEqual([
				['own', 'ok']
			]);
			yield* manager.approvals.decide(waiting.request_id, { decision: 'approve' });
			// approved, it is what everybody sees: its own deliveries stand, and it moves nobody any more
			expect(
				told(orderImpactOf(yield* book(manager), now, { ...at(t), stored: yield* stored }))
			).toEqual(before.filter(({ part }) => part === 'own'));
			expect(answers(orderImpactOf(yield* book(manager), meanwhile, at(t)))).toEqual([
				['own', 'short']
			]);

			// an edit that waits: everyone else still counts the 60 that are approved, its readers the 90 it asks for
			const line = requested[0]?.id;
			if (!line) throw new Error('Expected its line');
			const raised = yield* sales.act({
				'order_lines.update': [
					{ target: yield* t.target('order_lines', line), set: { quantity: '90' } }
				]
			});
			if (raised.kind !== 'pending_approval') throw new Error(JSON.stringify(raised));
			const everyone = yield* book(manager);
			expect(
				everyone.order_lines.rows.filter(({ id }) => id === line).map(({ open_qty }) => open_qty)
			).toEqual(['60']);
			const own = orderImpactOf(everyone, now, { ...at(t), stored: yield* stored }).affected.filter(
				({ part }) => part === 'own'
			);
			expect(own.map(({ delivery }) => formatQty(delivery.open))).toEqual(['90']);
			// and its readers are told whom the 30 more would leave shorter than everybody sees them now
			expect(
				orderImpactOf(everyone, now, { ...at(t), stored: yield* stored })
					.affected.filter(({ part }) => part === 'short')
					.map(({ delivery, was }) => [
						delivery.line.kind === 'order' ? delivery.line.orderId : null,
						delivery.answer.kind === 'short' && formatQty(delivery.answer.by),
						was?.answer.kind === 'short' && formatQty(was.answer.by)
					])
			).toEqual([[later, '60', '30']]);
		})
);

test.live(
	'an approved order nobody changes moves nobody, and a change is told against what everybody sees',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* seller(t);
			yield* stock(t, '100');
			const first = yield* place(as, '95', TODAY);
			const second = yield* place(as, '10', TOMORROW);
			const { order_lines } = yield* as.query({
				order_lines: { where: { order: { eq: first } }, fields: ['product'], limit: 1 }
			});
			const [line] = order_lines.rows;
			if (!line) throw new Error('Expected its line');
			const asked = (open: string | null): OrderNow => ({
				order: first,
				direction: 'sales',
				written:
					open === null
						? null
						: {
								warehouse: WEST,
								ordered_on: null,
								lines: [{ id: line.id, product: line.product, open, date: TODAY }]
							}
			});
			const moved = (now: OrderNow) =>
				Effect.map(book(as), (committed) =>
					orderImpactOf(committed, now, at(t))
						.affected.filter(({ part }) => part !== 'own')
						.map(({ part, delivery, was }) => [
							part,
							delivery.line.kind === 'order' ? delivery.line.orderId : null,
							delivery.answer.kind === 'short' && formatQty(delivery.answer.by),
							was?.answer.kind === 'short' && formatQty(was.answer.by)
						])
				);
			// the second is short by 5 for everybody already: the first, opened and left as it is, has nothing to tell
			expect(yield* moved(asked(null))).toEqual([]);
			expect(yield* moved(asked('95'))).toEqual([]);
			// taking less leaves the second better off: nobody is told
			expect(yield* moved(asked('92'))).toEqual([]);
			// taking more leaves it short by more
			expect(yield* moved(asked('98'))).toEqual([['short', second, '8', '5']]);
		})
);

test.live('a form says what its save does when the save lets go of what a line reserves', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* seller(t);
		const EAST = yield* east(t);
		yield* stock(t, '100');
		// 60 are kept for a delivery in ten days, so the 50 wanted the day after tomorrow are short by 10
		const kept = yield* place(as, '60', PlainDate.addDays(TODAY, 10), { reserved: '60' });
		yield* place(as, '50', PlainDate.addDays(TODAY, 2));
		const { order_lines } = yield* as.query({
			order_lines: { where: { order: { eq: kept } }, fields: ['product'], limit: 1 }
		});
		const [line] = order_lines.rows;
		if (!line) throw new Error('Expected its line');
		const answers = ({ affected }: { readonly affected: readonly Affected[] }) =>
			affected.map(({ part, delivery }) => [part, delivery.answer.kind]);
		expect(
			answers(
				orderImpactOf(yield* book(as), { order: kept, direction: 'sales', written: null }, at(t))
			)
		).toEqual([['own', 'reserved']]);
		// moving the order to another region lets go of the 60: it then stands behind the earlier 50, short by 10
		const form = told(
			orderImpactOf(
				yield* book(as),
				{
					order: kept,
					direction: 'sales',
					written: {
						warehouse: EAST,
						ordered_on: null,
						lines: [
							{ id: line.id, product: line.product, open: '60', date: PlainDate.addDays(TODAY, 10) }
						]
					}
				},
				at(t)
			)
		);
		expect(form.map(({ part, answer }) => [part, answer.kind])).toEqual([['own', 'short']]);
		yield* as.act({
			'orders.update': [{ target: yield* t.target('orders', kept), set: { warehouse: EAST } }]
		});
		expect(
			told(
				orderImpactOf(yield* book(as), { order: kept, direction: 'sales', written: null }, at(t))
			)
		).toEqual(form);
	})
);

test.live('a line with no date yet is counted on no day: it makes nobody short, and says why', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* seller(t);
		yield* stock(t, '100');
		yield* place(as, '70', PlainDate.addDays(TODAY, 9));
		const written = (date: PlainDate | null): OrderNow => ({
			order: null,
			direction: 'sales',
			written: {
				warehouse: WEST,
				ordered_on: null,
				lines: [{ id: null, product: PRODUCT, open: '60', date }]
			}
		});
		const undated = orderImpactOf(yield* book(as), written(null), at(t));
		expect(undated.affected).toEqual([]);
		expect([...undated.uncounted]).toEqual(['no_date']);
		// once it has one, it counts there
		const dated = orderImpactOf(yield* book(as), written(PlainDate.addDays(TODAY, 3)), at(t));
		expect(dated.affected.map(({ part }) => part)).toEqual(['own', 'short']);
		expect(dated.uncounted.size).toBe(0);
	})
);

test.live(
	'an order of several products tells its own shortage first, whichever product it is of',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* seller(t);
			const bare = yield* second(t);
			yield* stock(t, '100');
			yield* place(as, '70', PlainDate.addDays(TODAY, 9));
			yield* place(as, '10', PlainDate.addDays(TODAY, 4));
			const date = PlainDate.addDays(TODAY, 3);
			const { affected } = orderImpactOf(
				yield* book(as),
				{
					order: null,
					direction: 'sales',
					written: {
						warehouse: WEST,
						ordered_on: null,
						lines: [
							{ id: null, product: PRODUCT, open: '60', date },
							{ id: null, product: bare, open: '5', date }
						]
					}
				},
				at(t)
			);
			expect(
				affected.map(({ part, product, delivery }) => [
					part,
					product.$id === bare ? 'bare' : 'stocked',
					delivery.answer.kind
				])
			).toEqual([
				['own', 'bare', 'short'],
				['own', 'stocked', 'ok'],
				['short', 'stocked', 'short'],
				['less', 'stocked', 'ok']
			]);
		})
);

test.live(
	'a purchase is told what it does once it is in Kingdee: whom it covers, and whom a later date leaves short',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* seller(t);
			yield* stock(t, '100');
			yield* place(as, '70', PlainDate.addDays(TODAY, 4));
			yield* place(as, '60', PlainDate.addDays(TODAY, 9));
			const buying = (date: PlainDate | null, open = '50'): OrderNow => ({
				order: null,
				direction: 'purchasing',
				written: {
					warehouse: WEST,
					ordered_on: TODAY,
					lines: [{ id: null, product: PRODUCT, open, date }]
				}
			});
			const seen = (now: OrderNow) =>
				Effect.map(book(as), (committed) => {
					const { affected, uncounted } = orderImpactOf(committed, now, at(t));
					return {
						rows: affected.map(({ part, delivery, was }) => [
							part,
							delivery.answer.kind,
							was?.answer.kind
						]),
						uncounted: [...uncounted]
					};
				});
			// the delivery of 60 is short by 30. A new purchase due before it covers it: it is not in Kingdee yet, and is
			// told as if it were
			expect(yield* seen(buying(PlainDate.addDays(TODAY, 6)))).toEqual({
				rows: [['covered', 'ok', 'short']],
				uncounted: []
			});
			// one that brings 10 leaves it short by less
			expect((yield* seen(buying(PlainDate.addDays(TODAY, 6), '10'))).rows).toEqual([
				['covered', 'short', 'short']
			]);
			// one that comes after it covers nothing, and one with no date counts on no day and says why
			expect((yield* seen(buying(PlainDate.addDays(TODAY, 12)))).rows).toEqual([]);
			expect(yield* seen(buying(null))).toEqual({ rows: [], uncounted: ['no_date'] });

			// in Kingdee and due before the delivery, everybody sees the delivery covered, and the purchase as it stands has
			// nothing to tell
			const purchase = yield* place(as, '50', PlainDate.addDays(TODAY, 6), {
				direction: 'purchasing'
			});
			yield* as.act({
				'orders.update': [{ target: yield* t.target('orders', purchase), set: { linked: true } }]
			});
			expect(
				(yield* seen({ order: purchase, direction: 'purchasing', written: null })).rows
			).toEqual([]);
			// its form moves it past the delivery: the delivery will be short again, and the form says so before the save
			const { order_lines } = yield* as.query({
				order_lines: { where: { order: { eq: purchase } }, fields: ['product'], limit: 1 }
			});
			const [line] = order_lines.rows;
			if (!line) throw new Error('Expected its line');
			expect(
				(yield* seen({
					order: purchase,
					direction: 'purchasing',
					written: {
						warehouse: WEST,
						ordered_on: TODAY,
						lines: [
							{ id: line.id, product: line.product, open: '50', date: PlainDate.addDays(TODAY, 12) }
						]
					}
				})).rows
			).toEqual([['short', 'short', 'ok']]);
		})
);
