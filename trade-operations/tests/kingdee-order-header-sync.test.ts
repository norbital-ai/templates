import type { Id, PlainDate as Day } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';
import { sourceAmendmentSql } from '../src/integration/kingdee/amendment.js';
import { PlainDate, type SqlRow } from '../src/integration/kingdee/polling.js';
import { sourceOrderSql } from '../src/integration/kingdee/submission.js';
import {
	bindKingdeeOwner,
	committed,
	ownedBySales,
	workspace,
	PROBE_NET60,
	SETTINGS
} from './kit.js';
import {
	kingdeeFixture,
	kingdeeQuantity,
	kingdeeSale,
	ledger,
	setQuantity,
	syncedSale
} from './kingdee-fixture.js';
import { fixtureId, sameDecimal } from './test-runtime.js';

/** A sale Kingdee holds unaudited: its header is edited on both sides. */
const unauditedSale = Effect.fnUntraced(function* () {
	const s = yield* syncedSale();
	const kingdee = (set: SqlRow) => {
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === s.fid ? { ...row, ...set } : row
		);
	};
	kingdee({ checker: '0', checked_on: null, employee_id: '701', department_id: '601' });
	yield* s.pull;
	const edit = Effect.fnUntraced(function* (set: {
		readonly ordered_on?: Day;
		readonly owner?: Id<'sys_user'>;
		readonly contract_remarks?: string;
		readonly estimated_delivery_date?: Day;
	}) {
		committed(
			'orders',
			yield* s.as.act({
				'orders.update': [{ target: yield* s.t.at('orders', s.sale.order), set }]
			})
		);
	});
	/** The header of the last order Kingdee was sent. */
	const sent = () =>
		s.fixture.calls
			.flatMap((call) =>
				call.op === 'call' &&
				(call.arguments.stmt === sourceOrderSql || call.arguments.stmt === sourceAmendmentSql)
					? [String(call.arguments.document)]
					: []
			)
			.map((document) => /<header [^>]*>/.exec(document)?.[0] ?? '');
	return { ...s, kingdee, edit, sent };
});

// One workspace and one scripted Kingdee for these sales: each test reads only its own SO. The batch upgrade goes first,
// as it rewinds every batch the workspace holds, and the one moving the administrator into Sales goes last
layer(ledger(), { excludeTestServices: true })(
	'a sale whose header and batches move on both sides',
	(it) => {
		it.effect(
			'lines an upgrade put in one batch keep their own Kingdee dates, return to their own batches, and move only with them',
			() =>
				Effect.gen(function* () {
					const s = yield* syncedSale();
					const [entry] = s.entries();
					if (!entry) throw new Error('SO entry required');
					const second: SqlRow = {
						...entry,
						__key: '00000000000000099999',
						detail_id: '99999',
						entry_id: '2',
						delivery_on: '2026-12-20'
					};
					s.setEntries([{ ...entry, delivery_on: '2026-11-10' }, second]);
					yield* s.pull;
					// as the upgrade leaves them: every line in one batch on the order's latest date, read before batches existed
					yield* s.t.db.write({
						text: `UPDATE order_lines SET "group" = (SELECT id FROM order_groups WHERE "order" = $1 AND estimated_delivery_date = '2026-12-20') WHERE "order" = $1`,
						params: [s.sale.order]
					});
					yield* s.t.db.write({
						text: `DELETE FROM order_groups WHERE "order" = $1 AND estimated_delivery_date = '2026-11-10'`,
						params: [s.sale.order]
					});
					yield* s.t.db.write({
						text: `DELETE FROM sys_sync_row WHERE sync LIKE 'order_groups%'`,
						params: []
					});
					yield* s.t.db.write({
						text: `UPDATE sys_sync SET cursor = CASE WHEN sync LIKE 'order_lines%' THEN jsonb_set(cursor, '{token}', '"[0,0,null]"') END WHERE sync LIKE 'order_lines%' OR sync LIKE 'order_groups%'`,
						params: []
					});
					/** Each Kingdee line's delivery date in the last order sent, by entry. */
					const sentDates = () => {
						const document = s.fixture.calls
							.flatMap((call) =>
								call.op === 'call' &&
								(call.arguments.stmt === sourceOrderSql ||
									call.arguments.stmt === sourceAmendmentSql)
									? [String(call.arguments.document)]
									: []
							)
							.at(-1);
						return Object.fromEntries(
							[...(document ?? '').matchAll(/<item [^>]*>/g)].map(([line]) => [
								/FEntryID="(\d+)"/.exec(line)?.[1],
								/FDate="(\d{4}-\d{2}-\d{2})/.exec(line)?.[1]
							])
						);
					};
					yield* setQuantity(s.t, s.sale.line, '7');
					yield* s.t.deliver();
					expect(sentDates()).toEqual({ '1': '2026-11-10', '2': '2026-12-20' });
					// the fixture keeps no line date, which SQL Server does
					const dates: Readonly<Record<string, string>> = { '1': '2026-11-10', '2': '2026-12-20' };
					s.setEntries(
						s.entries().map((row) => ({ ...row, delivery_on: dates[String(row.entry_id)] ?? null }))
					);

					yield* s.pull;
					const placed = () =>
						Effect.gen(function* () {
							const { order_lines } = yield* s.as.query({
								order_lines: {
									where: { order: { eq: s.sale.order } },
									group: { fields: ['estimated_delivery_date'] }
								}
							});
							return Object.fromEntries(
								order_lines.rows.map((line) => [
									line.source_entry_id,
									line.group?.estimated_delivery_date
								])
							);
						});
					expect(yield* placed()).toEqual({ '1': '2026-11-10', '2': '2026-12-20' });

					const { order_groups } = yield* s.as.query({
						order_groups: {
							where: { order: { eq: s.sale.order }, estimated_delivery_date: { eq: '2026-11-10' } }
						}
					});
					const first = order_groups.rows[0];
					if (!first) throw new Error('Expected the first batch');
					committed(
						'order_groups',
						yield* s.as.act({
							'order_groups.update': [
								{
									target: yield* s.t.at('order_groups', first.id),
									set: { estimated_delivery_date: PlainDate('2026-11-15') }
								}
							]
						})
					);
					yield* s.t.deliver();
					expect(sentDates()).toEqual({ '1': '2026-11-15', '2': '2026-12-20' });
				})
		);

		it.effect(
			'a missing Kingdee department cannot be replaced by the routing owner during an unrelated edit',
			() =>
				Effect.gen(function* () {
					const s = yield* unauditedSale();
					const before = s.sent().length;
					s.kingdee({ department_id: null });
					yield* s.edit({ estimated_delivery_date: PlainDate('2026-12-01') });
					yield* s.t.deliver();
					expect(s.sent()).toHaveLength(before);
					// the order's one batch carries its date to Kingdee, so the refusal is the batch's
					const { order_groups } = yield* s.as.query({
						order_groups: { where: { order: { eq: s.sale.order } } }
					});
					expect(order_groups.rows.map((row) => row.$sync?.kingdee?.status)).toEqual(['failed']);
				})
		);
		it.effect(
			'a header edit sends what it changed, and what Kingdee changed meanwhile stands',
			() =>
				Effect.gen(function* () {
					const s = yield* unauditedSale();
					const before = s.sent().length;
					// a clerk gives the order another date and department; no read has seen it
					s.kingdee({ ordered_on: '2026-10-11', department_id: '602' });
					yield* s.edit({ estimated_delivery_date: PlainDate('2026-12-01') });
					yield* s.t.deliver();
					expect(s.sent().slice(before)).toHaveLength(1);
					expect(s.sent().at(-1)).toContain('FDate="2026-10-11T00:00:00"');
					expect(s.sent().at(-1)).toContain('FDeptID="602"');
					// what Kingdee does not hold never reaches it
					yield* s.edit({ contract_remarks: 'Noted here' });
					yield* s.t.deliver();
					expect(s.sent().slice(before)).toHaveLength(1);
				})
		);

		it.effect(
			'one save that changes a line and adds a batch with its own line reaches Kingdee once',
			() =>
				Effect.gen(function* () {
					const s = yield* unauditedSale();
					const writes = () =>
						s.fixture.calls.flatMap((call) =>
							call.op === 'call' && String(call.arguments.stmt).startsWith('SET XACT_ABORT ON')
								? [String(call.arguments.document)]
								: []
						);
					const before = writes().length;
					const later = PlainDate('2026-12-08');
					const [sold] = (yield* s.read()).order_lines.rows;
					if (!sold) throw new Error('Expected the sale to hold a line');
					expect(
						yield* s.as.act({
							'orders.update': [
								{
									target: yield* s.t.at('orders', s.sale.order),
									set: {
										groups: { create: [{ sequence: 2, estimated_delivery_date: later }] },
										lines: {
											update: [
												{
													target: yield* s.t.at('order_lines', s.sale.line),
													set: { quantity: '6' }
												}
											],
											create: [
												{
													batch_sequence: 2,
													product: sold.product,
													quantity: '4',
													unit_price: '5',
													tax_rate: '9'
												}
											]
										}
									}
								}
							]
						})
					).toMatchObject({ kind: 'committed' });
					yield* s.t.deliver();
					const made = writes().slice(before);
					expect(made).toHaveLength(1);
					expect(made[0]).toContain(later);
					expect(
						s
							.entries()
							.map((row) => Number(row.quantity))
							.sort()
					).toEqual([4, 6]);
				})
		);

		it.effect('a header edit Kingdee has not taken survives the read between', () =>
			Effect.gen(function* () {
				const s = yield* unauditedSale();
				yield* s.edit({ ordered_on: PlainDate('2026-10-20') });
				// the clerk saves the order in Kingdee first
				s.kingdee({ settlement: 'PROBE-NET60' });
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]).toMatchObject({ ordered_on: '2026-10-20' });
				yield* s.t.deliver();
				expect(s.sent().at(-1)).toContain('FDate="2026-10-20T00:00:00"');
				// and Kingdee's own change arrives once ours is there
				s.kingdee({ ordered_on: '2026-10-20' });
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					ordered_on: '2026-10-20',
					payment_terms: PROBE_NET60
				});
			})
		);

		it.effect(
			'a delivery date moved in Kingdee takes its lines to that batch and drops the empty one',
			() =>
				Effect.gen(function* () {
					const s = yield* syncedSale();
					const due = (on: string) =>
						Effect.gen(function* () {
							s.setEntries(s.entries().map((row) => ({ ...row, delivery_on: on })));
							yield* s.pull;
							// the lines leave first; the batch they left goes with the next read
							yield* s.pull;
							const { order_groups } = yield* s.as.query({
								order_groups: {
									where: { order: { eq: s.sale.order } },
									lines: { fields: ['source_entry_id'] },
									order_by: { estimated_delivery_date: 'asc' }
								}
							});
							return order_groups.rows.map((row) => [
								row.estimated_delivery_date,
								row.lines.map((line) => line.source_entry_id)
							]);
						});
					expect(yield* due('2026-11-10')).toEqual([['2026-11-10', ['1']]]);
					expect(yield* due('2026-11-25')).toEqual([['2026-11-25', ['1']]]);
					expect(yield* due('2026-11-10')).toEqual([['2026-11-10', ['1']]]);
					// a batch someone adds here waits for its lines
					yield* s.as.act({
						'order_groups.create': [
							{
								order: s.sale.order,
								sequence: 2,
								estimated_delivery_date: PlainDate('2026-12-24')
							}
						]
					});
					expect(yield* due('2026-11-12')).toEqual([
						['2026-11-12', ['1']],
						['2026-12-24', []]
					]);
				})
		);

		it.effect('an order shipping in one batch moves it with its own delivery date', () =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				committed(
					'orders',
					yield* s.as.act({
						'orders.update': [
							{
								target: yield* s.t.at('orders', s.sale.order),
								set: { estimated_delivery_date: PlainDate('2026-12-01') }
							}
						]
					})
				);
				const { order_groups } = yield* s.as.query({
					order_groups: { where: { order: { eq: s.sale.order } } }
				});
				expect(order_groups.rows.map((row) => row.estimated_delivery_date)).toEqual(['2026-12-01']);
				yield* s.t.deliver();
				const sent = s.fixture.calls
					.flatMap((call) =>
						call.op === 'call' && call.arguments.stmt === sourceAmendmentSql
							? [String(call.arguments.document)]
							: []
					)
					.at(-1);
				expect(sent).toContain('FDate="2026-12-01T00:00:00"');
			})
		);

		it.effect(
			'a live row Kingdee made behind an archived original is not imported as another order',
			() =>
				Effect.gen(function* () {
					const s = yield* syncedSale();
					const own = s.fixture.tables.SEOrder?.find((row) => row.fid === s.fid);
					if (!own) throw new Error('Owned SO required');
					yield* s.pull;
					const orders = Effect.map(
						s.as.query({ orders: { fields: ['id'], limit: 200 } }),
						({ orders }) => orders.rows.map((row) => row.id).sort()
					);
					const before = yield* orders;
					// Kingdee archived our original and made a later row, with its own FUUID, the live order
					s.fixture.tables.SEOrder = [
						...(s.fixture.tables.SEOrder ?? []).filter((row) => row.fid !== s.fid),
						{ ...own, archive: 1, cancelled: true },
						{
							...own,
							__key: '78000'.padStart(20, '0'),
							fid: '78000',
							uuid: crypto.randomUUID(),
							version: '001'
						}
					];
					yield* s.pull;
					yield* s.pull;
					expect(yield* orders).toEqual(before);
				})
		);

		it.effect('a salesperson changed on the Kingdee SO moves the order to the bound owner', () =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				const second = fixtureId('sys_user', s.t.member(['sales']).id);
				yield* bindKingdeeOwner(s.t, second, '702');
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === s.fid ? { ...row, employee_id: '702' } : row
				);
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]?.owner).toBe(second);
				// An unmatched employee leaves the local routing owner in place, but grants no sales access.
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === s.fid ? { ...row, employee_id: '999' } : row
				);
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					owner: second,
					kingdee: { owner_verified: false, employee_id: '999' }
				});
				const follow = yield* s.as.query({ orders: { where: followUpOrders, fields: ['id'] } });
				expect(follow.orders.rows.map((o) => o.id)).toContain(s.sale.order);
				// No Kingdee change. The profile alone must wake the owned-order reader.
				const third = fixtureId('sys_user', s.t.member(['sales']).id);
				yield* bindKingdeeOwner(s.t, third, '999', '888');
				yield* s.t.pull('orders');
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					owner: third,
					kingdee: { owner_verified: true, employee_id: '999' }
				});
				const duplicate = fixtureId('sys_user', s.t.member(['sales']).id);
				yield* bindKingdeeOwner(s.t, duplicate, '999');
				yield* s.t.pull('orders');
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					owner: third,
					kingdee: { owner_verified: false }
				});
			})
		);

		it.effect('a commercial manager cannot delete an issued linked SO header', () =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				yield* ownedBySales(s.t);
				const manager = yield* s.t.as(s.t.member(['manager'], { teams: ['commercial_managers'] }));
				expect(
					yield* Effect.flip(
						manager.act({ 'orders.delete': [{ target: yield* s.t.at('orders', s.sale.order) }] })
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect((yield* s.read()).orders.rows[0]?.kingdee?.fid).toBe(s.fid);
			})
		);
	}
);

// a manager's approval rule and a second owner bound to employee 702 are the workspace's own
layer(ledger(), { excludeTestServices: true })('a sale held for approval', (it) => {
	it.effect('a line a manager has yet to approve stays here; the rest of its order goes', () =>
		Effect.gen(function* () {
			const s = yield* unauditedSale();
			const member = s.t.member(['sales']);
			const seller = yield* s.t.as(member);
			const owner = fixtureId('sys_user', member.id);
			yield* bindKingdeeOwner(s.t, owner, '702');
			yield* s.edit({ owner });
			expect((yield* s.read()).orders.rows[0]?.kingdee?.owner_verified).toBe(false);
			yield* s.t.deliver();
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]).toMatchObject({
				owner,
				kingdee: { owner_verified: true, employee_id: '702' }
			});
			yield* s.as.act({
				'commercial_settings.update': [
					{
						target: yield* s.t.at('commercial_settings', SETTINGS),
						set: { floor_rule: 'approve' }
					}
				]
			});
			const held = yield* seller.act({
				'order_lines.create': [
					{
						order: s.sale.order,
						product: s.sale.product,
						quantity: '4',
						unit_price: '2',
						tax_rate: '13'
					}
				]
			});
			expect(held.kind).toBe('pending_approval');
			yield* setQuantity(s.t, s.sale.line, '15');
			yield* s.t.deliver();
			expect(s.entries()).toHaveLength(1);
			expect(sameDecimal(String(s.entries()[0]?.quantity), '15')).toBe(true);
			// no read writes the order while it is held, and none fails for it
			kingdeeQuantity(s, '18');
			yield* s.pull;
			expect(
				sameDecimal(
					(yield* s.read()).order_lines.rows.find((row) => row.id === s.sale.line)?.quantity,
					'15'
				)
			).toBe(true);
		})
	);
});

it.live('an order Kingdee holds in no readable way stops only itself', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const good = yield* kingdeeSale(t, fixture);
		const bad = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		const numbers = (yield* as.query({
			orders: { where: { id: { in: [good.order, bad.order] } }, fields: ['number'] }
		})).orders.rows;
		const numberOf = (order: string) => numbers.find((row) => row.id === order)?.number;
		// amended and renumbered in Kingdee: the archived copy keeps the UUID, and no live one is left
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.reference === numberOf(bad.order) ? { ...row, archive: 1 } : row
		);
		for (const model of ['orders', 'order_lines', 'transactions', 'source_payments'] as const)
			yield* t.pull(model);
		const { orders } = yield* as.query({
			orders: { where: { id: { in: [good.order, bad.order] } }, fields: ['kingdee'] }
		});
		expect(orders.rows.find((row) => row.id === good.order)?.kingdee).toMatchObject({
			status: 'issued'
		});
		expect(orders.rows.find((row) => row.id === bad.order)?.kingdee).toBeNull();
	})
);
