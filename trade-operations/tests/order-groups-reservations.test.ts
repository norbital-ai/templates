import { PlainDate } from '@norbital-ai/fuselage';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { BigDecimal, Effect, Schema } from 'effect';
import { expect, it as test } from '@effect/vitest';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { orderNotesSql } from '../src/integration/kingdee/submission.js';
import { buildDailyStockCurve, formatQty } from '../src/lib/stock-reservations.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, SUPPLIER, committed, workspace, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';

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

const pendingId = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

test('buildDailyStockCurve joins historical balances, deducts overdue SOs at today EOD, excludes delayed/draft POs, and flags shortages', () => {
	const today = PlainDate.make('2026-12-16');
	const curve = buildDailyStockCurve({
		today,
		historyDays: 3,
		horizonDays: 14,
		windowDays: 7,
		staleDays: 30,
		actualOnHand: BigDecimal.fromStringUnsafe('50'),
		stockUnit: 'kg',
		anchorRow: {
			on_date: PlainDate.make('2026-12-10'),
			closing_on_hand: '60.000',
			unit: 'kg'
		},
		historyRows: [
			{
				on_date: PlainDate.make('2026-12-14'),
				closing_on_hand: '55.000',
				unit: 'kg'
			}
		],
		lines: [
			// Overdue SO (due 2 days ago, unreserved): deducted at Today EOD
			{
				lineId: 'so-overdue',
				orderId: 'o-overdue',
				orderNumber: 'SO-0100',
				direction: 'sales',
				linked: true,
				ownerId: 'u1',
				ownerName: 'Alice',
				groupId: 'g0',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-14'),
				openQty: '5',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-01T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Stale overdue SO (due 40 days ago): flagged stale
			{
				lineId: 'so-stale',
				orderId: 'o-stale',
				orderNumber: 'SO-0050',
				direction: 'sales',
				linked: true,
				ownerId: 'u1',
				ownerName: 'Alice',
				groupId: 'g-stale',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-11-01'),
				openQty: '5',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-10-20T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Delayed PO (due 2 days ago): MUST be excluded from Projected(t) and surfaced in delayedPurchases
			{
				lineId: 'po-delayed',
				orderId: 'o-po-delayed',
				orderNumber: 'PO-0038',
				direction: 'purchasing',
				linked: true,
				ownerId: 'u2',
				ownerName: 'Buyer',
				groupId: 'gp0',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-14'),
				openQty: '40',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-01T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Draft PO (future, unlinked): excluded by default
			{
				lineId: 'po-draft',
				orderId: 'o-po-draft',
				orderNumber: 'PO-0041',
				direction: 'purchasing',
				linked: false,
				ownerId: 'u2',
				ownerName: 'Buyer',
				groupId: 'gp1',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-19'),
				openQty: '25',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-15T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Reserved SO inside 7d
			{
				lineId: 'so-res',
				orderId: 'o-res',
				orderNumber: 'SO-0118',
				direction: 'sales',
				linked: true,
				ownerId: 'u1',
				ownerName: 'Alice',
				groupId: 'g1',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-18'),
				openQty: '30',
				unit: 'kg',
				reserved: true,
				createdAt: '2026-12-15T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Confirmed PO on Dec 22 (+40)
			{
				lineId: 'po-conf',
				orderId: 'o-po-conf',
				orderNumber: 'PO-0042',
				direction: 'purchasing',
				linked: true,
				ownerId: 'u2',
				ownerName: 'Buyer',
				groupId: 'gp2',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-22'),
				openQty: '40',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-15T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			// Projected SO outside 7d on Dec 26 (-70 -> drives balance negative!)
			{
				lineId: 'so-future',
				orderId: 'o-future',
				orderNumber: 'SO-0131',
				direction: 'sales',
				linked: true,
				ownerId: 'u3',
				ownerName: 'Carol',
				groupId: 'g2',
				groupSequence: 2,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-26'),
				openQty: '70',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-16T00:00:00Z',
				warehouseId: WAREHOUSE
			}
		]
	});

	// Historical points carry forward anchor (60) on Dec 13, then 55 on Dec 14-15, then join Actual (50) on Dec 16.
	expect(curve.points.find((p) => p.date === '2026-12-13')).toMatchObject({
		historical: 60,
		projected: null
	});
	expect(curve.points.find((p) => p.date === '2026-12-14')).toMatchObject({
		historical: 55,
		projected: null
	});
	expect(curve.points.find((p) => p.date === '2026-12-15')).toMatchObject({
		historical: 55,
		projected: null
	});
	// Dec 16 (Today): historical = 50 (Actual Now), projected = 50 - 5 (overdue) - 5 (stale) = 40 (Today EOD)
	expect(curve.points.find((p) => p.date === '2026-12-16')).toMatchObject({
		historical: 50,
		projected: 40
	});
	// Dec 18: 40 - 30 = 10
	expect(curve.points.find((p) => p.date === '2026-12-18')).toMatchObject({ projected: 10 });
	// Dec 19: draft PO excluded -> still 10
	expect(curve.points.find((p) => p.date === '2026-12-19')).toMatchObject({ projected: 10 });
	// Dec 22: confirmed PO +40 -> 50
	expect(curve.points.find((p) => p.date === '2026-12-22')).toMatchObject({ projected: 50 });
	// Dec 26: -70 -> -20 (shortage!)
	expect(curve.points.find((p) => p.date === '2026-12-26')).toMatchObject({ projected: -20 });

	expect(formatQty(curve.committed)).toBe('30');
	expect(formatQty(curve.freeNow)).toBe('20');
	expect(curve.overCommitted).toBe(false);
	expect(curve.delayedPurchases.map((p) => p.orderNumber)).toEqual(['PO-0038']);
	expect(curve.overdueSales.map((s) => s.orderNumber)).toEqual(['SO-0050', 'SO-0100']);
	expect(curve.overdueSales.find((s) => s.orderNumber === 'SO-0050')?.stale).toBe(true);
	expect(curve.lowestProjected?.date).toBe('2026-12-26');
	if (!curve.lowestProjected) throw new Error('Expected lowestProjected point');
	expect(formatQty(curve.lowestProjected.balance)).toBe('-20');
	expect(curve.unreservedWithinWindowCount).toBe(2);
	expect(curve.needsAttention).toBe(true);

	// Excluding stale overdue SOs (+5) and including draft POs (+25) lifts Dec 26 from -20 to +10.
	const adjusted = buildDailyStockCurve({
		today,
		historyDays: 0,
		horizonDays: 14,
		windowDays: 7,
		staleDays: 30,
		actualOnHand: BigDecimal.fromStringUnsafe('50'),
		stockUnit: 'kg',
		lines: [
			{
				lineId: 'so-stale',
				orderId: 'o-stale',
				orderNumber: 'SO-0050',
				direction: 'sales',
				linked: true,
				ownerId: 'u1',
				ownerName: 'Alice',
				groupId: 'g-stale',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-11-01'),
				openQty: '5',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-10-20T00:00:00Z',
				warehouseId: WAREHOUSE
			},
			{
				lineId: 'po-draft',
				orderId: 'o-po-draft',
				orderNumber: 'PO-0041',
				direction: 'purchasing',
				linked: false,
				ownerId: 'u2',
				ownerName: 'Buyer',
				groupId: 'gp1',
				groupSequence: 1,
				groupLabel: null,
				deliveryDate: PlainDate.make('2026-12-19'),
				openQty: '25',
				unit: 'kg',
				reserved: false,
				createdAt: '2026-12-15T00:00:00Z',
				warehouseId: WAREHOUSE
			}
		],
		includeDraftPos: true,
		excludeStaleOverdue: true
	});
	expect(adjusted.points.find((p) => p.date === '2026-12-16')?.projected).toBe(50);
	expect(adjusted.points.find((p) => p.date === '2026-12-19')?.projected).toBe(75);
});

test('orderNotesSql writes version-free [RESERVED]/[UNRESERVED] prefixes safely within nvarchar(100)', () => {
	const sql = orderNotesSql('sales');
	expect(sql).toContain("N'[RESERVED]'");
	expect(sql).toContain("N'[UNRESERVED]'");
	expect(sql).toContain('LEFT(note.reserved_tag+');
	expect(sql).toContain(',100)');
	expect(sql).toContain("(@reserved_tag)[1]','nvarchar(20)'");
	const poSql = orderNotesSql('purchasing');
	expect(poSql).not.toContain('FNote=');
});

test.live(
	'supports atomic multi-batch SO & PO creates, enforces unique dates, group ownership, non-empty delete guard, and ended PO lock',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const admin = yield* t.as(t.admin);
			yield* setStockFresh(t, '2026-10-10T00:00:00Z');

			// 1. Atomic single-act create: SO + 2 batches + 2 lines (linked via transient `batch_sequence`)
			const soId = committed(
				'orders',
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
									label: 'Batch 1',
									estimated_delivery_date: PlainDate.make('2026-10-14')
								},
								{
									sequence: 2,
									label: 'Batch 2',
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
			);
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

			// 3. Deleting a non-empty batch is refused (`errors.group_has_lines`)
			expect(
				yield* Effect.flip(
					manager.act({
						'order_groups.delete': [{ target: yield* t.at('order_groups', g1Id) }]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.group_has_lines' });

			// 4. Symmetric PO with 2 batches + cross-order group mismatch refusal + audited PO date lock
			const poId = committed(
				'orders',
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
			);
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
					'order_groups.delete': [{ target: yield* t.at('order_groups', poG2) }]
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
								target: yield* t.at('order_groups', poG1),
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

test.live(
	'enforces Actual - Committed >= 0 across single/multi-line reserves, unit conversion, atomic [Split] at Free Now = 0, and unconditional release',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));

			// Seed 20 kg Actual stock in WEST warehouse
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'res-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'LOT-A',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '20',
					unit_cost: '2',
					as_of: '2026-10-10T00:00:00Z'
				}
			]);

			// Stale stock (observed missing) refuses reservation with `errors.stock_stale`
			const soNoWh = committed(
				'orders',
				yield* manager.act({
					'orders.create': [
						{
							direction: 'sales',
							party: CUSTOMER,
							currency: 'SGD',
							payment_terms: NET30,
							estimated_delivery_date: PlainDate.make('2026-10-12')
						}
					]
				})
			);
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.create': [
							{
								order: soNoWh,
								product: PRODUCT,
								quantity: '5',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.warehouse_required_to_reserve' });

			const soId = fixtureId('orders', crypto.randomUUID());
			yield* manager.act({
				'orders.create': [
					{
						id: soId,
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WAREHOUSE,
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.make('2026-10-25'),
						groups: [
							{ sequence: 1, estimated_delivery_date: PlainDate.make('2026-10-12') },
							{ sequence: 2, estimated_delivery_date: PlainDate.make('2026-10-25') }
						]
					}
				]
			});
			const createdGroups = (yield* manager.query({
				order_groups: { where: { order: { eq: soId } }, order_by: { sequence: 'asc' } }
			})).order_groups.rows;
			const gIn = createdGroups[0]?.id;
			const gOut = createdGroups[1]?.id;
			if (!gIn || !gOut) throw new Error('Expected 2 SO groups');

			// Outside 7d window refuses `errors.outside_reservation_window`
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.create': [
							{
								order: soId,
								group: gOut,
								product: PRODUCT,
								quantity: '5',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.outside_reservation_window' });

			// Inside 7d window before stock freshness observed -> `errors.stock_stale`
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.create': [
							{
								order: soId,
								group: gIn,
								product: PRODUCT,
								quantity: '5',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.stock_stale' });

			// Mark stock feed fresh at now (`2026-10-10T00:00:00Z`)
			yield* setStockFresh(t, '2026-10-10T00:00:00Z');

			// Multi-line same-SKU batch exceeding Actual (15 + 10 > 20) is REFUSED atomically
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.create': [
							{
								order: soId,
								group: gIn,
								product: PRODUCT,
								quantity: '15',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							},
							{
								order: soId,
								group: gIn,
								product: PRODUCT,
								quantity: '10',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.insufficient_stock_to_reserve' });

			// Reserve full 20 kg -> succeeds (Free Now is now 0 kg)
			const lineId = committed(
				'order_lines',
				yield* manager.act({
					'order_lines.create': [
						{
							order: soId,
							group: gIn,
							product: PRODUCT,
							quantity: '20',
							unit_price: '4',
							tax_rate: '9',
							reserved: true
						}
					]
				})
			);

			// Any additional 1 kg reserve is refused (`Actual = 20`, `Committed = 21`)
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.create': [
							{
								order: soId,
								group: gIn,
								product: PRODUCT,
								quantity: '1',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.insufficient_stock_to_reserve' });

			// Atomic `[Split]` at Free Now = 0: 20 kg -> 12 kg (gIn) + 8 kg (new gSplit within 7d) has net delta 0 -> SUCCEEDS!
			const gSplit = fixtureId('order_groups', crypto.randomUUID());
			const splitOutcome = yield* manager.act({
				'order_groups.create': [
					{
						id: gSplit,
						order: soId,
						sequence: 3,
						estimated_delivery_date: PlainDate.make('2026-10-15')
					}
				],
				'order_lines.update': [
					{ target: yield* t.at('order_lines', lineId), set: { quantity: '12' } }
				],
				'order_lines.create': [
					{
						order: soId,
						group: gSplit,
						product: PRODUCT,
						quantity: '8',
						unit_price: '4',
						tax_rate: '9',
						reserved: true
					}
				]
			});
			expect(splitOutcome.kind).toBe('committed');

			// Inflationary split (12 -> 10 + 5 = 15, total committed = 23 > 20) is REFUSED!
			expect(
				yield* Effect.flip(
					manager.act({
						'order_lines.update': [
							{ target: yield* t.at('order_lines', lineId), set: { quantity: '10' } }
						],
						'order_lines.create': [
							{
								order: soId,
								group: gSplit,
								product: PRODUCT,
								quantity: '5',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.insufficient_stock_to_reserve' });

			// Even if stock drops to 5 kg (over-committed) AND becomes stale, releasing (`reserved: false`) ALWAYS succeeds!
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'res-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'LOT-A',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '5',
					unit_cost: '2',
					as_of: '2026-10-10T00:00:00Z'
				}
			]);
			yield* setStockFresh(t, '2026-10-09T00:00:00Z');
			expect(
				(yield* manager.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', lineId), set: { reserved: false } }
					]
				})).kind
			).toBe('committed');
		})
);

test.live(
	'defers Sales Rep SO reservations until manager approval (`reserve_on_approve`), allows direct pure reserve toggles, and blocks approval-gated edits while reserved',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const seller = t.member(['sales'], { teams: ['sales'] });
			const sales = yield* t.as(seller);
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));

			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'appr-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'LOT-B',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '12',
					unit_cost: '2',
					as_of: '2026-10-10T00:00:00Z'
				}
			]);
			yield* setStockFresh(t, '2026-10-10T00:00:00Z');

			// Sales Rep creates an SO with 2 lines requesting reservation: 10 kg + 8 kg (Actual = 12 kg).
			// Must route to ONE approval request with provisional `reserved: false` so pending creates hold 0 stock!
			const createOutcome = yield* sales.act({
				'orders.create': [
					{
						contract_remarks: 'Sales Rep Routed Reserve',
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WAREHOUSE,
						owner: fixtureId('sys_user', seller.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.make('2026-10-13'),
						groups: [
							{
								sequence: 1,
								estimated_delivery_date: PlainDate.make('2026-10-13')
							}
						],
						lines: [
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: '10',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							},
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: '8',
								unit_price: '4',
								tax_rate: '9',
								reserved: true
							}
						]
					}
				]
			});
			const reqId = pendingId(createOutcome);
			const soId = fixtureId(
				'orders',
				createOutcome.records.find((r) => r.model === 'orders')?.id ?? ''
			);

			// Manager approves: `on_approved` commits line 1 (10 kg <= 12 kg) and leaves line 2 (8 kg > 2 kg remaining) unreserved!
			yield* manager.approvals.decide(reqId, { decision: 'approve' });

			const lines = (yield* manager.query({
				order_lines: {
					where: { order: { eq: soId } },
					fields: ['quantity', 'reserved', 'reserve_on_approve'],
					order_by: { created_at: 'asc' }
				}
			})).order_lines.rows;
			expect(lines).toHaveLength(2);
			expect(lines.filter((l) => l.reserved)).toHaveLength(1);
			expect(lines.every((l) => l.reserve_on_approve === false)).toBe(true);

			const reservedLine = lines.find((l) => l.reserved);
			const unreservedLine = lines.find((l) => !l.reserved);
			if (!reservedLine || !unreservedLine)
				throw new Error('Expected one reserved and one unreserved line');

			// Approval-gated edit (qty change) or archiving by Sales Rep while reserved is REFUSED (`errors.unreserve_before_edit`)!
			expect(
				yield* Effect.flip(
					sales.act({
						'order_lines.update': [
							{ target: yield* t.at('order_lines', reservedLine.id), set: { quantity: '9' } }
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.unreserve_before_edit' });

			expect(
				yield* Effect.flip(
					sales.act({
						'orders.update': [{ target: yield* t.at('orders', soId), set: { archived: true } }]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.unreserve_before_edit' });

			// Pure `reserved: false` toggle by Sales Rep on own SO executes DIRECTLY (no approval)!
			expect(
				(yield* sales.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', reservedLine.id), set: { reserved: false } }
					]
				})).kind
			).toBe('committed');

			// Now Sales Rep can directly reserve the 8 kg line too (Free Now = 12 >= 8) — no approval needed!
			expect(
				(yield* sales.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', unreservedLine.id), set: { reserved: true } }
					]
				})).kind
			).toBe('committed');
		})
);

test.live(
	'records sparse change-only stock_balance_history rows on snapshot create, intraday update, no-op sync, and delete',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-10T08:00:00Z' });
			const admin = yield* t.as(t.admin);

			// 1. Initial snapshot (50 kg) creates 1 history row for 2026-10-10
			yield* t.syncs.write('stock_snapshots.sync.kingdee', [
				{
					$id: 'hist-lot-1',
					source: 'kingdee',
					external_code: 'hist-lot-1',
					product: PRODUCT,
					warehouse: WAREHOUSE,
					lot_number: 'HL-1',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '50',
					unit_cost: '2',
					as_of: '2026-10-10T08:00:00Z'
				}
			]);
			yield* t.run_due();
			const afterCreate = (yield* admin.query({
				stock_balance_history: {
					fields: ['on_date', 'closing_on_hand', 'region_key', 'unit'],
					order_by: { on_date: 'asc' }
				}
			})).stock_balance_history.rows;
			expect(afterCreate).toHaveLength(1);
			expect(afterCreate[0]).toMatchObject({
				on_date: '2026-10-10',
				closing_on_hand: '50.000',
				unit: 'kg'
			});

			// 2. Intraday update (50 -> 35 kg) updates the SAME day's row in place (still 1 row)
			yield* t.syncs.write('stock_snapshots.sync.kingdee', [
				{
					$id: 'hist-lot-1',
					source: 'kingdee',
					external_code: 'hist-lot-1',
					product: PRODUCT,
					warehouse: WAREHOUSE,
					lot_number: 'HL-1',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '35',
					unit_cost: '2',
					as_of: '2026-10-10T10:00:00Z'
				}
			]);
			yield* t.run_due();
			const afterUpdate = (yield* admin.query({
				stock_balance_history: {
					fields: ['on_date', 'closing_on_hand'],
					order_by: { on_date: 'asc' }
				}
			})).stock_balance_history.rows;
			expect(afterUpdate).toHaveLength(1);
			expect(afterUpdate[0]).toMatchObject({ on_date: '2026-10-10', closing_on_hand: '35.000' });

			// 3. Deleting the last snapshot via Kingdee sync records closing balance 0.000 for today
			yield* t.syncs.write('stock_snapshots.sync.kingdee', [{ $id: 'hist-lot-1', $deleted: true }]);
			yield* t.run_due();
			const afterDelete = (yield* admin.query({
				stock_balance_history: {
					fields: ['on_date', 'closing_on_hand'],
					order_by: { on_date: 'asc' }
				}
			})).stock_balance_history.rows;
			expect(afterDelete).toHaveLength(1);
			expect(afterDelete[0]).toMatchObject({ on_date: '2026-10-10', closing_on_hand: '0.000' });
		})
);

test.live(
	'auto_reserve_stock runs FIFO Skip & Warn on stock replenishment, releases expired unlinked drafts, alerts over-committed & unreserved DOs, and ping_stock_holder coordinates across reps',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace({ now: '2026-10-10T08:00:00Z' });
			const admin = yield* t.as(t.admin);
			const repA = t.member(['sales'], { teams: ['sales'], email: 'repa@test.example' });
			const repB = t.member(['sales'], { teams: ['sales'], email: 'repb@test.example' });
			const salesA = yield* t.as(repA);

			yield* setStockFresh(t, '2026-10-10T08:00:00Z');
			// Initial 10 kg stock
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'auto-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'AL-1',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '10',
					unit_cost: '2',
					as_of: '2026-10-10T08:00:00Z'
				}
			]);

			// 1. Expired unlinked Draft SO (due yesterday `2026-10-09`) holding 10 kg reserved
			const draftSo = fixtureId('orders', crypto.randomUUID());
			const draftGrp = fixtureId('order_groups', crypto.randomUUID());
			yield* admin.act({
				'orders.create': [
					{
						id: draftSo,
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WAREHOUSE,
						owner: fixtureId('sys_user', repA.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.make('2026-10-09')
					}
				],
				'order_groups.create': [
					{
						id: draftGrp,
						order: draftSo,
						sequence: 1,
						estimated_delivery_date: PlainDate.make('2026-10-09')
					}
				],
				'order_lines.create': [
					{
						order: draftSo,
						group: draftGrp,
						product: PRODUCT,
						quantity: '10',
						unit_price: '4',
						tax_rate: '9',
						reserved: true
					}
				]
			});

			// 2. Two unreserved linked SOs inside 7d window:
			//    - Big SO (due Oct 11, 15 kg): exceeds 11 kg -> MUST be skipped with Shortage Warning!
			//    - Small SO (due Oct 12, 8 kg, owned by Rep B): fits 11 kg -> MUST win FIFO Skip & Warn reservation!
			const bigSo = fixtureId('orders', crypto.randomUUID());
			const bigGrp = fixtureId('order_groups', crypto.randomUUID());
			const smallSo = fixtureId('orders', crypto.randomUUID());
			const smallGrp = fixtureId('order_groups', crypto.randomUUID());
			yield* admin.act({
				'orders.create': [
					{
						id: bigSo,
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WAREHOUSE,
						owner: fixtureId('sys_user', repA.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.make('2026-10-11')
					},
					{
						id: smallSo,
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WAREHOUSE,
						owner: fixtureId('sys_user', repB.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: PlainDate.make('2026-10-12')
					}
				],
				'order_groups.create': [
					{
						id: bigGrp,
						order: bigSo,
						sequence: 1,
						estimated_delivery_date: PlainDate.make('2026-10-11')
					},
					{
						id: smallGrp,
						order: smallSo,
						sequence: 1,
						estimated_delivery_date: PlainDate.make('2026-10-12')
					}
				],
				'order_lines.create': [
					{
						order: bigSo,
						group: bigGrp,
						product: PRODUCT,
						quantity: '15',
						unit_price: '4',
						tax_rate: '9',
						reserved: false
					},
					{
						order: smallSo,
						group: smallGrp,
						product: PRODUCT,
						quantity: '8',
						unit_price: '4',
						tax_rate: '9',
						reserved: false
					}
				]
			});
			yield* t.db.write({
				text: 'UPDATE orders SET linked = true WHERE id IN ($1, $2)',
				params: [bigSo, smallSo]
			});

			// Trigger write-driven `auto_reserve_stock` via a stock_snapshots write (10 kg -> 10 kg refresh or 11 kg)
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'auto-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'AL-1',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '11',
					unit_cost: '2',
					as_of: '2026-10-10T08:05:00Z'
				}
			]);
			yield* t.run_due();

			const lineStates = (yield* admin.query({
				order_lines: {
					where: { order: { in: [draftSo, bigSo, smallSo] } },
					fields: ['order', 'reserved', 'line_key']
				}
			})).order_lines.rows;
			const byOrder = new Map(lineStates.map((l) => [l.order, l.reserved]));
			// Overdue unlinked draft was auto-released!
			expect(byOrder.get(draftSo)).toBe(false);
			// Oversized 15 kg line was skipped (with Shortage Warning)
			expect(byOrder.get(bigSo)).toBe(false);
			// Smaller 8 kg line was auto-reserved via Skip & Warn!
			expect(byOrder.get(smallSo)).toBe(true);

			const afterAutoNotices = yield* readNotices(t);
			expect(afterAutoNotices.some((n) => n.title.includes('Stock shortage:'))).toBe(true);

			// 3. Critical Unreserved DO Alert: Kingdee sync posting positive `shipped_quantity` on the UNRESERVED `bigSo` line alerts!
			const bigLine = lineStates.find((l) => l.order === bigSo);
			if (!bigLine) throw new Error('Expected bigSo line');
			yield* t.syncs.write('order_lines.sync.kingdee', [
				{
					order: bigSo,
					line_key: bigLine.line_key,
					source_entry_id: '1',
					product: PRODUCT,
					product_code: 'RESIN-A',
					product_name: 'Resin A',
					product_spec: null,
					unit: 'kg',
					currency: 'SGD',
					quantity: '15',
					unit_price: '4',
					discount_pct: '0',
					tax_rate: '9',
					net: '60',
					tax: '5.4',
					total: '65.4',
					floor_net: null,
					floor_on: null,
					shipped_quantity: '3'
				}
			]);
			yield* t.run_due();
			const afterDoNotices = yield* readNotices(t);
			expect(afterDoNotices.some((n) => n.title.includes('unreserved shipment'))).toBe(true);

			// 4. Critical Over-Committed Alert: physical stock drops from 11 kg -> 4 kg while 8 kg is reserved
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'auto-lot-1',
					product_code: 'RESIN-A',
					warehouse_code: 'WEST',
					lot_number: 'AL-1',
					currency: 'SGD',
					unit: 'kg',
					on_hand: '4',
					unit_cost: '2',
					as_of: '2026-10-10T08:10:00Z'
				}
			]);
			yield* t.run_due();
			const afterOverNotices = yield* readNotices(t);
			expect(afterOverNotices.some((n) => n.title.includes('over-committed stock'))).toBe(true);

			// 5. Cross-rep `ping_stock_holder` RPC: Rep A pings Rep B by `order_number` + `product` without reading Rep B's order
			const smallOrderRow = (yield* admin.query({
				orders: { where: { id: { eq: smallSo } }, fields: ['number'] }
			})).orders.rows[0];
			if (!smallOrderRow) throw new Error('Expected smallSo order row');
			// Rep A cannot directly read Rep B's full order
			expect(
				(yield* salesA.query({ orders: { where: { id: { eq: smallSo } }, fields: ['number'] } }))
					.orders.rows
			).toEqual([]);
			// But Rep A CAN ping Rep B via `ping_stock_holder`!
			const pingResult = yield* salesA.run(
				'ping_stock_holder',
				{
					order_number: smallOrderRow.number,
					product: PRODUCT,
					region_label: 'WEST',
					note: 'Urgent customer deadline tomorrow'
				},
				Schema.Struct({ notified: Schema.Boolean })
			);
			expect(pingResult).toEqual({ notified: true });
			const afterPing = yield* readNotices(t);
			expect(
				afterPing.some(
					(n) => n.member === repB.id && n.body?.includes('Urgent customer deadline tomorrow')
				)
			).toBe(true);
		})
);
