import { PlainDate } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { batchMovedTo } from '../src/data/model/orders/order-delivery.js';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, SUPPLIER, shared, Trade, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

const WAREHOUSE = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');

const Notice = Schema.Struct({
	member: Schema.String,
	title: Schema.String,
	body: Schema.NullOr(Schema.String)
});

const readNotices = (t: T) =>
	t.db.rows(Notice, {
		text: 'SELECT member, title, body FROM sys_notification ORDER BY at, member',
		params: []
	});

const setStockFresh = (t: T, observedIso: string) =>
	t.db.write({
		text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
		params: [
			JSON.stringify({
				[feeds.stock]: observedIso,
				[feeds.orders]: observedIso,
				[feeds.orderLines]: observedIso,
				[feeds.commitments]: observedIso
			})
		]
	});

// each test reads only its own orders; the multi-batch one marks the stock fresh for the whole workspace, so it runs last
layer(shared(), { excludeTestServices: true })('order batches', (test) => {
	test.effect(
		'one order save adds a batch with its lines, moves a line into it, and drops the batch that leaves empty',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
				const first = PlainDate.make('2026-10-14');
				const order = committed(
					yield* manager.act({
						'orders.create': [
							{
								direction: 'sales',
								party: CUSTOMER,
								warehouse: WAREHOUSE,
								currency: 'SGD',
								payment_terms: NET30,
								estimated_delivery_date: first,
								groups: [{ sequence: 1, estimated_delivery_date: first }],
								lines: [
									{
										batch_sequence: 1,
										product: PRODUCT,
										quantity: '5',
										unit_price: '4',
										tax_rate: '9'
									}
								]
							}
						]
					})
				).of('orders').id;
				const stored = Effect.gen(function* () {
					const { order_groups, order_lines } = yield* manager.query({
						order_groups: {
							where: { order: { eq: order } },
							fields: ['sequence', 'estimated_delivery_date', 'revision'],
							order_by: { sequence: 'asc' }
						},
						order_lines: {
							where: { order: { eq: order } },
							fields: ['group', 'quantity', 'batch_sequence', 'revision'],
							order_by: { created_at: 'asc' }
						}
					});
					return { groups: order_groups.rows, lines: order_lines.rows };
				});
				const was = yield* stored;
				const [group] = was.groups;
				const [line] = was.lines;
				if (!group || !line) throw new Error('Expected one batch and one line');
				const later = PlainDate.make('2026-10-28');

				// a batch still holding its line cannot go, and nothing else of that save stands
				expect(
					yield* Effect.flip(
						manager.act({
							'orders.update': [
								{
									target: yield* t.target('orders', order),
									set: {
										groups: {
											create: [{ sequence: 2, estimated_delivery_date: later }],
											delete: [{ id: group.id, revision: group.revision }]
										}
									}
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.group_has_lines' });
				expect((yield* stored).groups).toHaveLength(1);

				yield* manager.act({
					'orders.update': [
						{
							target: yield* t.target('orders', order),
							set: {
								groups: {
									create: [{ sequence: 2, estimated_delivery_date: later }],
									delete: [{ id: group.id, revision: group.revision }]
								},
								lines: {
									update: [
										{
											target: { id: line.id, revision: line.revision },
											set: { batch_sequence: 2, quantity: '3' }
										}
									],
									create: [
										{
											batch_sequence: 2,
											product: PRODUCT,
											quantity: '2',
											unit_price: '4',
											tax_rate: '9'
										}
									]
								}
							}
						}
					]
				});
				const now = yield* stored;
				expect(now.groups).toMatchObject([{ sequence: 2, estimated_delivery_date: later }]);
				expect(now.lines.map((l) => Number(l.quantity)).sort()).toEqual([2, 3]);
				expect(now.lines.every((l) => l.group === now.groups[0]?.id)).toBe(true);
				expect(now.lines.every((l) => l.batch_sequence === null)).toBe(true);
			})
	);

	test.effect(
		'supports atomic multi-batch SO & PO creates, enforces unique dates, group ownership, non-empty delete guard, and ended PO lock',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
				const admin = yield* t.as(t.admin);
				yield* setStockFresh(t, '2026-10-10T00:00:00Z');

				// 1. Atomic single-act create: SO + 2 batches + 2 lines (linked via transient `batch_sequence`)
				const soId = committed(
					yield* manager.act({
						'orders.create': [
							{
								direction: 'sales',
								party: CUSTOMER,
								warehouse: WAREHOUSE,
								currency: 'SGD',
								payment_terms: NET30,
								estimated_delivery_date: PlainDate.make('2026-10-25'),
								groups: [
									{
										sequence: 1,
										estimated_delivery_date: PlainDate.make('2026-10-14')
									},
									{
										sequence: 2,
										estimated_delivery_date: PlainDate.make('2026-10-25')
									}
								],
								lines: [
									{
										batch_sequence: 1,
										product: PRODUCT,
										quantity: '5',
										unit_price: '4',
										tax_rate: '9'
									},
									{
										batch_sequence: 2,
										product: PRODUCT,
										quantity: '7',
										unit_price: '4',
										tax_rate: '9'
									}
								]
							}
						]
					})
				).of('orders').id;
				const soGroups = (yield* manager.query({
					order_groups: {
						where: { order: { eq: soId } },
						order_by: { sequence: 'asc' }
					}
				})).order_groups.rows;
				expect(soGroups).toHaveLength(2);
				const g1Id = soGroups[0]?.id;
				const g2Id = soGroups[1]?.id;
				if (!g1Id || !g2Id) throw new Error('Expected 2 batches');
				const soLines = (yield* manager.query({
					order_lines: {
						where: { order: { eq: soId } },
						fields: ['group', 'quantity', 'batch_sequence']
					}
				})).order_lines.rows;
				expect(soLines.map((l) => l.group).sort()).toEqual([g1Id, g2Id].sort());
				expect(soLines.every((l) => l.batch_sequence === null)).toBe(true);

				// 2. Duplicate date on same order is rejected (`one_batch_per_date`)
				const dup = yield* Effect.flip(
					manager.act({
						'order_groups.create': [
							{ order: soId, sequence: 3, estimated_delivery_date: PlainDate.make('2026-10-14') }
						]
					})
				);
				expect(dup._tag).toBe('ActRefused');

				// 3. Deleting a batch on its own while lines still sit in it is refused
				expect(
					yield* Effect.flip(
						manager.act({
							'order_groups.delete': [{ target: yield* t.target('order_groups', g1Id) }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', code: 'restricted' });

				// 4. Symmetric PO with 2 batches + cross-order group mismatch refusal + audited PO date lock
				const poId = committed(
					yield* manager.act({
						'orders.create': [
							{
								direction: 'purchasing',
								party: SUPPLIER,
								warehouse: WAREHOUSE,
								currency: 'SGD',
								payment_terms: NET30,
								estimated_delivery_date: PlainDate.make('2026-10-22'),
								groups: [
									{
										sequence: 1,
										estimated_delivery_date: PlainDate.make('2026-10-15')
									},
									{
										sequence: 2,
										estimated_delivery_date: PlainDate.make('2026-10-22')
									}
								],
								lines: [
									{
										batch_sequence: 1,
										product: PRODUCT,
										quantity: '10',
										unit_price: '3',
										tax_rate: '9'
									}
								]
							}
						]
					})
				).of('orders').id;
				const poGroups = (yield* manager.query({
					order_groups: { where: { order: { eq: poId } }, order_by: { sequence: 'asc' } }
				})).order_groups.rows;
				const poG1 = poGroups[0]?.id;
				const poG2 = poGroups[1]?.id;
				if (!poG1 || !poG2) throw new Error('Expected 2 PO groups');

				// Linking a line on SO to PO's batch refuses `errors.group_order_mismatch`
				expect(
					yield* Effect.flip(
						manager.act({
							'order_lines.create': [
								{
									order: soId,
									group: poG1,
									product: PRODUCT,
									quantity: '2',
									unit_price: '4',
									tax_rate: '9'
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.group_order_mismatch' });

				// Deleting an empty batch succeeds
				expect(
					(yield* manager.act({
						'order_groups.delete': [{ target: yield* t.target('order_groups', poG2) }]
					})).kind
				).toBe('committed');

				// An audited PO still takes a batch date change (Kingdee versions it); one Kingdee has closed refuses it
				const kingdee = (closed: boolean) =>
					t.db.write({
						text: `UPDATE orders SET linked = true, kingdee = jsonb_build_object('fid', '901', 'reference', 'PO-901', 'status', 'issued', 'closed', $2::boolean, 'exchange_rate', '1', 'version', '1', 'checker', '701', 'checked_on', '2026-10-10') WHERE id = $1`,
						params: [poId, closed]
					});
				const moveBatch = (on: `${number}-${number}-${number}`) =>
					Effect.gen(function* () {
						return yield* admin.act({
							'order_groups.update': [
								{
									target: yield* t.target('order_groups', poG1),
									set: { estimated_delivery_date: PlainDate.make(on) }
								}
							]
						});
					});
				yield* kingdee(false);
				expect((yield* moveBatch('2026-10-19')).kind).toBe('committed');
				yield* kingdee(true);
				expect(yield* Effect.flip(moveBatch('2026-10-20'))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.kingdee_ended'
				});
			})
	);
});

it('a date typed at an order’s head moves its only batch, and none of several', () => {
	const today = { id: 'first', date: PlainDate.make('2026-10-15') };
	const later = { id: 'second', date: PlainDate.make('2026-10-22') };
	const typed = PlainDate.make('2026-11-02');
	expect(batchMovedTo(typed, [today])).toBe(today);
	expect(batchMovedTo(today.date, [today])).toBeNull();
	expect(batchMovedTo(typed, [today, later])).toBeNull();
	expect(batchMovedTo(typed, [])).toBeNull();
});
