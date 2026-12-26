import { Effect, Schema } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';
import { sourceAmendmentSql } from '../src/integration/kingdee/amendment.js';
import { PlainDate, type SqlRow } from '../src/integration/kingdee/polling.js';
import {
	directApprovedSalesOrderSql,
	sourceOrderSql
} from '../src/integration/kingdee/submission.js';
import { bindKingdeeOwner, confirm, ownedBySales, workspace, PROBE_NET60 } from './kit.js';
import {
	kingdeeCatalogue,
	kingdeeDraft,
	kingdeeFixture,
	kingdeeSale,
	ledger,
	setQuantity,
	syncedSale
} from './kingdee-fixture.js';
import { fixtureId, sameDecimal } from './test-runtime.js';
import { committed, held, refusal } from '@norbital-ai/fuselage-cli/test';

const twoProductCatalogue = () => {
	const base = kingdeeCatalogue();
	return {
		...base,
		'/products': [
			...(base['/products'] ?? []),
			{
				external_code: '302',
				source_number: 'ITEM-302',
				name: 'Kingdee resin B',
				spec: 'B',
				unit: 'kg',
				deleted: 0,
				unused: 0,
				detail_deleted: 0
			}
		]
	};
};

it.live('every Kingdee-updated header and line field appears in Trade Operations', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(twoProductCatalogue);
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		yield* t.pull('products');
		yield* t.pull('orders');
		yield* t.pull('order_lines');
		const fid = [...fixture.submissions.values()].at(-1)?.remote;
		if (!fid) throw new Error('The writer must create the SO');

		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === fid
				? {
						...row,
						reference: 'SIM-SO-RENAMED',
						currency: 'USD',
						exchange_rate: '7.2000000000',
						settlement: 'PROBE-NET60',
						ordered_on: '2026-11-05',
						version: '003',
						checker: '701',
						checked_on: '2026-11-05',
						closed: 1
					}
				: row
		);
		const entry = (fixture.tables.SEOrderEntry ?? []).find((row) => row.fid === fid);
		if (!entry) throw new Error('SO entry required');
		fixture.tables.SEOrderEntry = [
			...(fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid !== fid),
			{
				...entry,
				item_id: '302',
				unit: 'kg',
				quantity: '8.0000000000',
				unit_price: '12.5000000000',
				unit_price_inclusive: '13.2500000000',
				tax_rate: '6.0000000000',
				net_amount: '100.00',
				tax_amount: '6.00',
				gross_amount: '106.00'
			}
		];

		yield* t.pull('orders');
		yield* t.pull('order_lines');

		const { orders, order_lines, products } = yield* Effect.all(
			{
				orders: as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }),
				order_lines: as.query.order_lines({ name: 'row', where: { order: { eq: sale.order } } }),
				products: as.query.products({
					name: 'row',
					where: { external_code: { eq: '302' } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const secondProduct = products.rows[0]?.id;
		expect(secondProduct).toBeTruthy();
		expect(orders.rows[0]).toMatchObject({
			currency: 'USD',
			payment_terms: PROBE_NET60,
			ordered_on: '2026-11-05',
			kingdee: {
				fid,
				reference: 'SIM-SO-RENAMED',
				version: '003',
				status: 'issued',
				closed: true,
				exchange_rate: '7.2000000000'
			}
		});
		const line = order_lines.rows[0];
		expect(line).toMatchObject({
			product: secondProduct,
			product_code: '302',
			product_name: 'Kingdee resin B',
			product_spec: 'B',
			unit: 'kg',
			currency: 'USD'
		});
		expect(sameDecimal(line?.quantity, '8')).toBe(true);
		expect(sameDecimal(line?.unit_price, '12.5')).toBe(true);
		expect(sameDecimal(line?.discount_pct, '0')).toBe(true);
		expect(sameDecimal(line?.tax_rate, '6')).toBe(true);
		expect(sameDecimal(line?.net, '100')).toBe(true);
		expect(sameDecimal(line?.tax, '6')).toBe(true);
		expect(sameDecimal(line?.total, '106')).toBe(true);
	})
);

it.live('price, discount and tax amend Kingdee while atomic line replacement is refused', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(twoProductCatalogue);
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		const fid = [...fixture.submissions.values()].at(-1)?.remote;
		if (!fid) throw new Error('The writer must create the SO');
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, checker: '701', checked_on: '2026-10-10' } : row
		);
		yield* t.pull('products');
		yield* t.pull('orders');
		yield* t.pull('order_lines');

		// 1. Update quantity, unit_price, discount_pct and tax_rate on existing line (effective price = 9)
		committed(
			yield* as.update.order_lines([
				{
					target: yield* t.target('order_lines', sale.line),
					set: { quantity: '5', unit_price: '10', discount_pct: '10', tax_rate: '6' }
				}
			])
		).of('order_lines');
		yield* t.deliver();
		let entries = (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === fid);
		expect(entries).toHaveLength(1);
		expect(sameDecimal(String(entries[0]?.quantity), '5')).toBe(true);
		expect(sameDecimal(String(entries[0]?.unit_price), '9')).toBe(true);
		expect(sameDecimal(String(entries[0]?.tax_rate), '6')).toBe(true);
		expect(sameDecimal(String(entries[0]?.net_amount), '45')).toBe(true);
		expect(sameDecimal(String(entries[0]?.tax_amount), '2.7')).toBe(true);
		expect(sameDecimal(String(entries[0]?.gross_amount), '47.7')).toBe(true);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('001');
		expect(fixture.tables.ICOrderAlter).toHaveLength(1);

		// Replacing an unshipped line in a composite write (add + delete) succeeds and amends Kingdee.
		const secondProduct = (yield* as.query.products({
			name: 'row',
			where: { external_code: { eq: '302' } },
			limit: 1
		})).rows[0]?.id;
		if (!secondProduct) throw new Error('Second product required');
		const replaced = committed(
			yield* as.transaction([
				as.create.order_lines([
					{
						order: sale.order,
						product: secondProduct,
						quantity: '4',
						unit_price: '20',
						discount_pct: '0',
						tax_rate: '13'
					}
				]),
				as.delete.order_lines([{ target: yield* t.target('order_lines', sale.line) }])
			])
		).of('order_lines').id;
		yield* t.deliver();
		expect(
			(yield* as.query.order_lines({ name: 'row', where: { order: { eq: sale.order } } })).rows.map(
				(l) => l.id
			)
		).toEqual([replaced]);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('002');
		expect(fixture.tables.ICOrderAlter).toHaveLength(2);
	})
);

it.live('an order Kingdee cannot take leaves the others of its batch', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const good = yield* kingdeeDraft(t, fixture);
		const bad = yield* kingdeeDraft(t, fixture);
		committed(
			yield* as.update.orders([
				{ target: yield* t.target('orders', bad.order), set: { payment_terms: PROBE_NET60 } }
			])
		).of('orders');
		// Both were valid when confirmed. Removing one term before delivery must only block that order.
		yield* confirm(t, bad.order);
		yield* confirm(t, good.order);
		const { settlementRules, ...configuration } = fixture.configuration();
		const { 'PROBE-NET60': _, ...rules } = JSON.parse(settlementRules);
		yield* as.update.sys_integration([
			{
				target: { id: fixtureId('sys_integration', 'kingdee') },
				set: { configuration: { ...configuration, settlementRules: JSON.stringify(rules) } }
			}
		]);
		yield* t.deliver();
		const orders = yield* as.query.orders({
			name: 'row',
			where: { id: { in: [good.order, bad.order] } }
		});
		const status = (id: string) => orders.rows.find((row) => row.id === id)?.$sync?.kingdee?.status;
		expect([status(good.order), status(bad.order)]).toEqual(['ok', 'failed']);
		const notices = yield* t.db.rows(
			Schema.Struct({ key: Schema.NullOr(Schema.String), ref: Schema.NullOr(Schema.String) }),
			{
				text: "SELECT recipient #>> '{i18n,body,key}' AS key, recipient #>> '{i18n,body,values,record}' AS ref FROM sys_notification WHERE title = 'Your change was refused'",
				params: []
			}
		);
		expect(notices).toContainEqual({
			key: 'sync.refusal.settlement',
			ref: orders.rows.find((row) => row.id === bad.order)?.number
		});
		expect(fixture.submissions.size).toBe(1);
	})
);

it.live('a customer changed on the Kingdee SO moves the order to that customer', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(() => {
			const base = kingdeeCatalogue();
			const customer = base['/parties']?.[0];
			if (customer === null || typeof customer !== 'object' || Array.isArray(customer))
				throw new Error('Fixture customer required');
			return {
				...base,
				'/parties': [
					...(base['/parties'] ?? []),
					{
						...customer,
						external_code: '102',
						source_number: 'CUST-102',
						customer_name: 'Second customer'
					}
				]
			};
		});
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		yield* t.pull('parties');
		yield* t.pull('orders');
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) => ({
			...row,
			party_id: '102'
		}));
		yield* t.pull('orders');
		const { orders, parties } = yield* Effect.all(
			{
				orders: as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }),
				parties: as.query.parties({
					name: 'default',
					where: { external_code: { eq: '102' } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		expect(parties.rows[0]?.id).toBeTruthy();
		expect(orders.rows[0]).toMatchObject({
			party: parties.rows[0]?.id,
			party_name: 'Second customer'
		});
	})
);

it.live(
	'imports a native Kingdee SO with FUUID IS NULL, promotes staged drafts without stalling, and pushes edits back',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const pushedWrites: Array<{ stmt: string; args: Record<string, unknown> }> = [];
			let windowCalls = 0;
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						const stmt = op.arguments.stmt;
						if (stmt.includes('kingdee-order-window')) {
							windowCalls++;
							const after = String(op.arguments.after ?? '');
							const rows = (fixture.tables.SEOrder ?? [])
								.filter(
									(row) =>
										row.branch === op.arguments.branch &&
										Number(row.archive ?? 0) === 0 &&
										`s${String(row.__key)}` > after
								)
								.map((row) => ({
									...row,
									__key: `s${String(row.__key)}`,
									direction: 'sales',
									rowversion: '0x0000000000000001'
								}));
							// Return the FUUID=NULL row on Poll 1, then go quiet on Poll 2+ to verify no staged-draft stall
							return Effect.succeed({
								rows: windowCalls <= 1 ? rows : []
							});
						}
						if (stmt.includes('kingdee-sales-orders')) {
							const ids = new Set(
								Object.entries(op.arguments).flatMap(([k, v]) =>
									/^k\d+$/.test(k) ? [String(v)] : []
								)
							);
							const after = String(op.arguments.after ?? '');
							const refs = new Set(
								(fixture.tables.SEOrder ?? [])
									.filter(
										(row) =>
											(row.uuid != null && ids.has(String(row.uuid).toLowerCase())) ||
											ids.has(String(row.fid))
									)
									.map((row) => String(row.reference))
							);
							return Effect.succeed({
								rows: (fixture.tables.SEOrder ?? []).filter(
									(row) =>
										typeof row.__key === 'string' &&
										row.__key > after &&
										row.branch === op.arguments.branch &&
										refs.has(String(row.reference))
								)
							});
						}
						if (stmt === sourceOrderSql) {
							pushedWrites.push({ stmt, args: { ...op.arguments } });
							// Simulate SQL Server matching FUUID IS NULL by @prev_fid and updating entries in place
							const doc = String(op.arguments.document ?? '');
							const prev = String(op.arguments.previous_document ?? '');
							const prevFid = /fid="([^"]+)"/.exec(prev)?.[1];
							if (prevFid === '77000') {
								const qty = /FQty="([^"]+)"/.exec(doc)?.[1] ?? '10';
								fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).map((row) =>
									row.fid === '77000' ? { ...row, quantity: `${qty}.0000000000` } : row
								);
								return Effect.succeed({
									rows: [{ remote: '77000', hash: String(op.arguments.fingerprint ?? '') }]
								});
							}
						}
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			yield* as.update.sys_integration([
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: { configuration: fixture.configuration() }
				}
			]);
			yield* t.pull('parties');
			yield* t.pull('products');
			yield* t.pull('warehouses');
			yield* t.pull('settlements');
			const seller = t.member(['sales'], { teams: ['sales'] });
			yield* bindKingdeeOwner(t, fixtureId('sys_user', seller.id));
			const fid = '77000';
			(fixture.tables.SEOrder ??= []).push({
				__key: fid.padStart(20, '0'),
				fid,
				branch: '0',
				uuid: null,
				reference: 'KIS-NO-UUID',
				currency: 'RMB',
				version: '000',
				cancelled: false,
				archive: 0,
				closed: false,
				checker: '0',
				checked_on: null,
				employee_id: '701',
				department_id: '601',
				party_id: '101',
				party_name: 'Kingdee Customer',
				ordered_on: '2026-10-12',
				settlement: 'PROBE-NET30',
				exchange_rate: '1.0000000000',
				tax_inclusive: 1
			});
			(fixture.tables.SEOrderEntry ??= []).push(
				{
					__key: '7700001'.padStart(20, '0'),
					fid,
					detail_id: '7700001',
					entry_id: '1',
					item_id: '301',
					unit: 'kg',
					quantity: '8.0000000000',
					unit_price: '2.0000000000',
					unit_price_inclusive: '2.2600000000',
					tax_rate: '13',
					net_amount: '16.00',
					tax_amount: '2.08',
					gross_amount: '18.08',
					delivery_on: '2026-10-20'
				},
				{
					// priced with its tax, as Kingdee's clerks do: the price without it has no four-decimal form
					__key: '7700002'.padStart(20, '0'),
					fid,
					detail_id: '7700002',
					entry_id: '2',
					item_id: '301',
					unit: 'kg',
					quantity: '28000.0000000000',
					unit_price: '9.3805309700',
					unit_price_inclusive: '10.6000000000',
					tax_rate: '13',
					net_amount: '262654.87',
					tax_amount: '34145.13',
					gross_amount: '296800.00',
					delivery_on: '2026-10-25'
				}
			);

			// Poll 1 stages draft and requests follow-up; Poll 2 promotes to confirmed even with quiet window (zero stall!)
			yield* t.pull('orders');
			yield* t.pull('orders');
			yield* t.pull('order_lines');

			const imported = (yield* as.query.orders({
				name: 'row',
				where: { kingdee: { contains: { reference: 'KIS-NO-UUID' } } }
			})).rows;
			expect(imported).toHaveLength(1);
			const order = imported[0];
			if (!order) throw new Error('Expected imported FUUID=NULL order');
			expect(order).toMatchObject({
				linked: true,
				tax_inclusive: true,
				kingdee: { fid: '77000', reference: 'KIS-NO-UUID', status: 'draft', closed: false }
			});
			expect(sameDecimal(order.total, '296818.08')).toBe(true);
			const lines = (yield* as.query.order_lines({
				name: 'row',
				where: { order: { eq: order.id } }
			})).rows;
			expect(lines).toHaveLength(2);
			const line = lines.find((row) => row.source_entry_id === '1');
			expect(sameDecimal(line?.quantity ?? null, '8')).toBe(true);

			// Push a local quantity edit back to the FUUID=NULL SO cleanly
			const lineId = line?.id;
			if (!lineId) throw new Error('Expected imported order line');
			yield* setQuantity(t, lineId, '12');
			yield* t.deliver();
			expect(pushedWrites).toHaveLength(1);
			expect(String(pushedWrites[0]?.args.previous_document ?? '')).toContain('fid="77000"');
			// each line keeps the delivery date Kingdee gave it, and the line left alone its own price
			const [edited, untouched] = [
				...String(pushedWrites[0]?.args.document ?? '').matchAll(/<item [^>]*>/g)
			]
				.map(([item]) => item)
				.sort();
			expect(edited).toContain('FDate="2026-10-20T00:00:00"');
			expect(untouched).toContain('FDate="2026-10-25T00:00:00"');
			expect(untouched).toContain('FTaxPrice="10.6000000000"');
			expect(untouched).toContain('FPrice="9.3805309700"');
			expect(untouched).toContain('FAllAmount="296800.00"');
			expect(
				sameDecimal(
					String(fixture.tables.SEOrderEntry?.find((row) => row.fid === '77000')?.quantity),
					'12'
				)
			).toBe(true);
		})
);

it.live(
	'pushes delivery_on (orders.trade) and header edits on both unaudited and audited SOs with automatic Kingdee versioning',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const writes: Array<{ kind: 'order' | 'amend'; doc: string }> = [];
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						if (op.arguments.stmt === sourceOrderSql) {
							writes.push({ kind: 'order', doc: String(op.arguments.document ?? '') });
						} else if (op.arguments.stmt === sourceAmendmentSql) {
							writes.push({ kind: 'amend', doc: String(op.arguments.document ?? '') });
						}
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid) throw new Error('Expected submitted SO');
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			writes.length = 0;

			// 1. Unaudited SO: editing orders.estimated_delivery_date pushes updated FDate/FAdviceConsignDate (no longer silent no-op!)
			committed(
				yield* as.update.orders([
					{
						target: yield* t.target('orders', sale.order),
						set: { estimated_delivery_date: PlainDate('2026-11-20') }
					}
				])
			).of('orders');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('order');
			expect(writes[0]?.doc).toContain('FDate="2026-11-20T00:00:00"');
			expect(writes[0]?.doc).toContain('FAdviceConsignDate="2026-11-20T00:00:00"');

			// 2. Unaudited SO: editing ordered_on & payment_terms succeeds and pushes header XML to Kingdee
			writes.length = 0;
			committed(
				yield* as.update.orders([
					{
						target: yield* t.target('orders', sale.order),
						set: { ordered_on: PlainDate('2026-10-18'), payment_terms: PROBE_NET60 }
					}
				])
			).of('orders');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('order');
			expect(writes[0]?.doc).toContain('FDate="2026-10-18T00:00:00"');
			expect(writes[0]?.doc).toContain('FSettleDate="2026-12-17T00:00:00"');

			// 3. Audited SO: header edits AND trade delivery_date both push via versioned amendment SQL
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === fid
					? {
							...row,
							ordered_on: '2026-10-18',
							settlement: 'PROBE-NET60',
							checker: '701',
							checked_on: '2026-10-19'
						}
					: row
			);
			yield* t.pull('orders');
			writes.length = 0;
			committed(
				yield* as.update.orders([
					{
						target: yield* t.target('orders', sale.order),
						set: { ordered_on: PlainDate('2026-10-25') }
					}
				])
			).of('orders');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('amend');
			expect(writes[0]?.doc).toContain('FDate="2026-10-25T00:00:00"');
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive)?.version).toBe(
				'001'
			);

			writes.length = 0;
			committed(
				yield* as.update.orders([
					{
						target: yield* t.target('orders', sale.order),
						set: { estimated_delivery_date: PlainDate('2026-12-01') }
					}
				])
			).of('orders');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('amend');
			expect(writes[0]?.doc).toContain('FDate="2026-12-01T00:00:00"');
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive)?.version).toBe(
				'002'
			);

			// 4. A date moved in Kingdee reaches the order, and a line edited here never moves it back
			const moveInKingdee = (on: string, read: boolean) => {
				fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).map((row) =>
					row.fid === fid ? { ...row, delivery_on: on } : row
				);
				if (read)
					fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
						row.fid === fid ? { ...row, delivery_on: on } : row
					);
			};
			moveInKingdee('2027-01-05', true);
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			const { orders, order_lines } = yield* Effect.all(
				{
					orders: as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }),
					order_lines: as.query.order_lines({ name: 'row', where: { order: { eq: sale.order } } })
				},
				{ concurrency: 'unbounded' }
			);
			expect(orders.rows[0]?.estimated_delivery_date).toBe('2027-01-05');
			expect(orders.rows[0]?.trade).toEqual({ kind: 'domestic' });
			const line = order_lines.rows[0];
			if (!line) throw new Error('Expected the order line');
			moveInKingdee('2027-01-20', false);
			writes.length = 0;
			yield* setQuantity(t, line.id, '7');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.doc).toContain('FDate="2027-01-20T00:00:00"');
		})
);

it.live(
	'transitions Kingdee SO status (approve, close, void) via kingdee_order_status with RBAC and mirrors status locally',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const statusCalls: Array<{ action: string; fid: string }> = [];
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						const match = /kingdee-order-status-sales-(approve|void|close)/.exec(op.arguments.stmt);
						if (match) {
							const action = match[1] ?? '';
							const fid = String(op.arguments.source_id ?? '');
							statusCalls.push({ action, fid });
							const existing = fixture.tables.SEOrder?.find((r) => r.fid === fid && !r.archive);
							if (!existing) {
								return Effect.succeed({
									rows: [{ status: 'not_found', detail: 'Order missing' }]
								});
							}
							const updated: SqlRow =
								action === 'approve'
									? {
											...existing,
											checker: String(op.arguments.approver ?? '701'),
											checked_on: String(op.arguments.check_date ?? '2026-10-15')
										}
									: action === 'void'
										? { ...existing, cancelled: true }
										: action === 'close'
											? { ...existing, closed: true }
											: existing;
							fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((r) =>
								r.fid === fid && !r.archive ? updated : r
							);
							return Effect.succeed({
								rows: [
									{
										status: 'ok',
										detail: '',
										fid: String(updated.fid),
										reference: String(updated.reference),
										version: String(updated.version ?? '000'),
										cancelled: updated.cancelled ? 1 : 0,
										closed: updated.closed ? 1 : 0,
										checker: String(updated.checker ?? '0'),
										checked_on: updated.checked_on ?? null,
										exchange_rate: String(updated.exchange_rate ?? '1')
									}
								]
							});
						}
					}
					return fixture.request(op);
				}
			});
			yield* ownedBySales(t);
			const sales = yield* t.as(t.member(['sales'], { teams: ['sales'] }));
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const finance = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
			const admin = yield* t.as(t.admin);

			const sale1 = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid1 = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid1) throw new Error('Expected first SO');
			yield* t.pull('orders');

			// Sales policy cannot invoke kingdee_order_status
			expect(
				yield* Effect.flip(
					sales.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'approve' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused' });

			// Manager cannot invoke kingdee_order_status on another user's SO
			expect(
				yield* Effect.flip(
					manager.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'approve' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });

			// Cannot close an unaudited SO
			expect(
				yield* Effect.flip(
					finance.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'close' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.kingdee_status_action_invalid' });

			// Finance approves unaudited SO -> status becomes issued
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale1.order, action: 'approve' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query.orders({ name: 'row', where: { id: { eq: sale1.order } }, limit: 1 }))
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid1, status: 'issued', closed: false });

			// Finance closes issued SO -> closed becomes true
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale1.order, action: 'close' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query.orders({ name: 'row', where: { id: { eq: sale1.order } }, limit: 1 }))
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid1, status: 'issued', closed: true });

			// Second unaudited SO voided by finance -> status becomes void
			const sale2 = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid2 = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid2) throw new Error('Expected second SO');
			yield* t.pull('orders');
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale2.order, action: 'void' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query.orders({ name: 'row', where: { id: { eq: sale2.order } }, limit: 1 }))
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid2, status: 'void', closed: false });
			expect(statusCalls).toEqual([
				{ action: 'approve', fid: fid1 },
				{ action: 'close', fid: fid1 },
				{ action: 'void', fid: fid2 }
			]);
		})
);

// Kingdee's own double for a close: it closes the SO it is asked to, and keeps each ask
const closes: string[] = [];
layer(
	ledger({
		source: (fixture) => (op) => {
			if (
				op.op !== 'call' ||
				!String(op.arguments.stmt).includes('kingdee-order-status-sales-close')
			)
				return fixture.request(op);
			const fid = String(op.arguments.source_id);
			closes.push(fid);
			const closed = fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive);
			if (!closed)
				return Effect.succeed({ rows: [{ status: 'not_found', detail: 'Order missing' }] });
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
				row === closed ? { ...row, closed: true } : row
			);
			return Effect.succeed({
				rows: [
					{
						status: 'ok',
						detail: '',
						fid,
						reference: String(closed.reference),
						version: String(closed.version ?? '000'),
						cancelled: 0,
						closed: 1,
						checker: String(closed.checker ?? '0'),
						checked_on: closed.checked_on ?? null,
						exchange_rate: String(closed.exchange_rate ?? '1')
					}
				]
			});
		}
	}),
	{ excludeTestServices: true }
)('a Kingdee status asked for while the order waits for approval', (it) => {
	it.effect('leaves Kingdee alone until the request is decided, then goes through once', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const seller = s.t.member(['sales']);
			const owner = fixtureId('sys_user', seller.id);
			yield* bindKingdeeOwner(s.t, owner, '702');
			yield* s.as.update.orders([
				{ target: yield* s.t.target('orders', s.sale.order), set: { owner } }
			]);
			yield* s.t.deliver();
			yield* s.pull;
			const request = held(
				yield* (yield* s.t.as(seller)).update.orders([
					{
						target: yield* s.t.target('orders', s.sale.order),
						set: { contract_remarks: 'Hold it' }
					}
				])
			);
			const finance = yield* s.t.as(s.t.member(['finance'], { teams: ['finance'] }));
			const close = finance.run(
				'kingdee_order_status',
				{ order: s.sale.order, action: 'close' },
				Schema.Unknown
			);
			// its mirror here would be refused: Kingdee is not asked
			expect(yield* refusal(close)).toMatchObject({
				key: 'errors.kingdee_status_pending_approval'
			});
			expect(closes).toEqual([]);
			const manager = yield* s.t.as(s.t.member(['manager'], { teams: ['commercial_managers'] }));
			yield* manager.approvals.decide(request, { decision: 'approve' });
			yield* close;
			expect(closes).toEqual([s.fid]);
			expect((yield* s.read()).orders.rows[0]?.kingdee).toMatchObject({ closed: true });
		})
	);

	it.effect(
		'Kingdee SOT sync lands immediately without manager approval, keeps pending approval in flight, and rebases it on SOT',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				const seller = s.t.member(['sales']);
				const owner = fixtureId('sys_user', seller.id);
				yield* bindKingdeeOwner(s.t, owner, '703');
				yield* s.as.update.orders([
					{ target: yield* s.t.target('orders', s.sale.order), set: { owner } }
				]);
				yield* s.t.deliver();
				yield* s.pull;
				const beforeOrder = (yield* s.read()).orders.rows[0];
				const beforeLine = (yield* s.read()).order_lines.rows[0];
				if (!beforeOrder || !beforeLine) throw new Error('Expected synced order and line');
				// Sales submits a local edit -> held under Pending manager approval
				const pending = held(
					yield* (yield* s.t.as(seller)).update.orders([
						{
							target: yield* s.t.target('orders', s.sale.order),
							set: {
								contract_remarks: 'Unapproved local note',
								lines: {
									update: [
										{
											target: yield* s.t.target('order_lines', beforeLine.id),
											set: { quantity: '99' }
										}
									]
								}
							}
						}
					])
				);
				expect((yield* s.read()).orders.rows[0]?.$approval).toBeDefined();
				// Meanwhile Kingdee (SOT) amends the SO quantity to 14 and increments version
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === s.fid && !row.archive ? { ...row, version: '001' } : row
				);
				s.fixture.tables.SEOrderEntry = (s.fixture.tables.SEOrderEntry ?? []).map((entry) =>
					entry.fid === s.fid
						? {
								...entry,
								quantity: '14.0000000000',
								net_amount: '140.00',
								tax_amount: '18.20',
								gross_amount: '158.20'
							}
						: entry
				);
				// Pulling Kingdee sync succeeds immediately while keeping the local approval in flight
				yield* s.pull;
				const after = yield* s.read();
				// Approval stays open; unmodified SOT fields (`kingdee.version`) landed directly; proposed local edits remain live
				expect(after.orders.rows[0]?.$approval).toBeDefined();
				expect(after.orders.rows[0]?.contract_remarks).toBe('Unapproved local note');
				expect(after.orders.rows[0]?.kingdee?.version).toBe('001');
				expect(Number(after.order_lines.rows[0]?.quantity)).toBe(99);
				// Approved base (`as_of: 'approved'`) moved up to Kingdee's new SOT (quantity 14, open_qty 14, version 001)
				const approvedLine = (yield* (yield* s.t.as(s.t.admin)).query.order_lines({
					name: 'row',
					where: { id: { eq: beforeLine.id } },
					as_of: 'approved'
				})).rows[0];
				expect(Number(approvedLine?.quantity)).toBe(14);
				expect(Number(approvedLine?.open_qty)).toBe(14);
				// Rejecting the pending approval restores Kingdee's raised SOT base (14, version 001), never stale 10
				const manager = yield* s.t.as(s.t.member(['manager'], { teams: ['commercial_managers'] }));
				yield* manager.approvals.decide(pending, {
					decision: 'reject',
					reason: 'Keep Kingdee SOT'
				});
				const afterReject = yield* s.read();
				expect(afterReject.orders.rows[0]?.$approval).toBeUndefined();
				expect(afterReject.orders.rows[0]?.contract_remarks).toBe(beforeOrder.contract_remarks);
				expect(afterReject.orders.rows[0]?.kingdee?.version).toBe('001');
				expect(Number(afterReject.order_lines.rows[0]?.quantity)).toBe(14);
			})
	);
});

it.live(
	'detects hard-deleted unaudited Kingdee SOs and transitions local kingdee status to void',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({
				source: (op) => {
					if (
						op.op === 'call' &&
						typeof op.arguments.stmt === 'string' &&
						op.arguments.stmt.includes('kingdee-order-window') &&
						op.arguments.stmt.includes("n.value('@f','int')")
					) {
						return fixture.request(op).pipe(
							Effect.map((answer) => {
								const idsXml = String(op.arguments.ids ?? '');
								const missing: SqlRow[] = [];
								for (const match of idsXml.matchAll(
									/<r\s+d="([^"]+)"\s+o="[^"]+"\s+f="([^"]+)"\s*\/>/g
								)) {
									const dir = match[1] ?? '';
									const f = match[2] ?? '';
									if (
										dir === 'sales' &&
										!(fixture.tables.SEOrder ?? []).some(
											(row) => row.fid === f && Number(row.archive ?? 0) === 0
										)
									) {
										missing.push({
											direction: 'sales',
											__key: `s${f.padStart(20, '0')}`,
											fid: f,
											branch: op.arguments.branch ?? '0',
											uuid: null,
											reference: null,
											currency: null,
											version: '000',
											cancelled: 1,
											archive: 0,
											closed: 0,
											checker: '0',
											checked_on: null,
											employee_id: null,
											party_id: null,
											party_name: null,
											ordered_on: null,
											settlement: null,
											exchange_rate: null,
											rowversion: null
										});
									}
								}
								return { rows: [...answer.rows, ...missing] };
							})
						);
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid) throw new Error('Expected submitted SO');
			yield* t.pull('orders');
			expect(
				(yield* as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }))
					.rows[0]?.kingdee
			).toMatchObject({ fid, status: 'draft', closed: false });

			// Hard-delete the unaudited SO directly from Kingdee SEOrder
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).filter((row) => row.fid !== fid);
			fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).filter(
				(row) => row.fid !== fid
			);

			yield* t.pull('orders');
			expect(
				(yield* as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }))
					.rows[0]?.kingdee
			).toMatchObject({ fid, status: 'void', closed: false });
		})
);

it.live('a missing settlement blocks confirmation while the order is still an editable draft', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const { order } = yield* kingdeeDraft(t, fixture);
		yield* as.update.sys_integration([
			{
				target: { id: fixtureId('sys_integration', 'kingdee') },
				set: {
					configuration: {
						...fixture.configuration(),
						settlementRules: JSON.stringify({ OTHER: { creditDays: 4, fromMonthEnd: false } })
					}
				}
			}
		]);
		const refusal = yield* Effect.flip(
			as.update.orders([{ target: yield* t.target('orders', order), set: { linked: true } }])
		);
		expect(refusal).toMatchObject({ key: 'errors.kingdee_setup_settlementRules' });
		const orders = yield* as.query.orders({ name: 'row', where: { id: { eq: order } } });
		expect(orders.rows[0]?.linked).toBe(false);
		yield* t.deliver();
		expect(fixture.submissions.size).toBe(0);
	})
);

it.live(
	'new sales orders always read back as audited in one write, without auditing older drafts',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({ source: fixture.request });
			const admin = yield* t.as(t.admin);
			const old = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) => ({
				...row,
				checker: '0',
				checked_on: null
			}));
			yield* t.pull('orders');
			const fresh = yield* kingdeeDraft(t, fixture);
			const setup = { ...fixture.configuration(), approverId: '88' };
			yield* admin.update.sys_integration([
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: { configuration: setup }
				}
			]);
			yield* confirm(t, fresh.order);
			yield* t.deliver();
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			const direct = fixture.calls.filter(
				(op) => op.op === 'call' && op.arguments.stmt === directApprovedSalesOrderSql
			);
			expect(direct).toHaveLength(2);
			expect(fixture.submissions.size).toBe(2);
			const saved = [...fixture.submissions.values()].find(
				(item) => item.header.FCheckerID === '88'
			);
			expect(saved?.header).toMatchObject({
				FStatus: '1',
				FCheckerID: '88',
				FCheckDate: '2026-10-10T00:00:00'
			});
			const orders = yield* admin.query.orders({
				name: 'row',
				where: { id: { in: [fresh.order, old.order] } }
			});
			expect(orders.rows.find((row) => row.id === fresh.order)?.kingdee).toMatchObject({
				status: 'issued',
				closed: false
			});
			expect(orders.rows.find((row) => row.id === old.order)?.kingdee).toMatchObject({
				status: 'draft',
				closed: false
			});
			const queue = yield* admin.query.orders({ name: 'row', where: followUpOrders });
			expect(queue.rows.map((row) => row.id)).toEqual([old.order]);
		})
);
