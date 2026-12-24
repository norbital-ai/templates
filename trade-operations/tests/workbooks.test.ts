import { PlainDate } from '@norbital-ai/fuselage';
import { sameDecimal } from './test-runtime.js';
import { Effect, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import { draft, shared, Trade, type T, NET60, PRODUCT } from './kit.js';

const orderHeader = [
	'Order number',
	'Direction',
	'Order type',
	'Estimated delivery date',
	'Party code',
	'Salesperson id',
	'Warehouse code',
	'Order date',
	'Currency',
	'Tax inclusive',
	'Payment terms',
	'Shipping terms',
	'Contact',
	'Customer or supplier order no.',
	'Delivery address',
	'Logistics handler id',
	'Contract remarks'
];

const orderRow = (values: { [key: string]: string }) =>
	orderHeader.map((header) => values[header] ?? '').join(',');

const readExport = (t: T) => (runId: string) =>
	Effect.gen(function* () {
		const [row] = yield* t.db.rows(
			Schema.Struct({
				state: Schema.String,
				output: Schema.Struct({
					file: Schema.Struct({ id: Schema.String, name: Schema.String })
				})
			}),
			{ text: 'SELECT state, output FROM sys_run WHERE id = $1', params: [runId] }
		);
		if (row?.state !== 'succeeded') throw new Error(JSON.stringify(row));
		const [stored] = yield* t.db.rows(Schema.Struct({ key: Schema.String }), {
			text: 'SELECT key FROM sys_file WHERE id = $1',
			params: [row.output.file.id]
		});
		const bytes = stored ? t.fakes.files.blobs.get(stored.key) : undefined;
		if (bytes === undefined) throw new Error('The export stored no file');
		return { name: row.output.file.name, bytes, text: new TextDecoder().decode(bytes) };
	});

const exportRun =
	(t: T, who = t.admin) =>
	(model: 'orders' | 'parties' | 'warehouses' | 'commission_rules', to: 'csv' | 'xlsx' = 'csv') =>
		Effect.gen(function* () {
			const run = yield* (yield* t.as(who)).sync_control(model, 'sheet', {
				mode: 'export',
				to
			});
			if (run.kind !== 'committed') throw new Error(JSON.stringify(run));
			yield* t.run_due();
			return yield* readExport(t)(run.output.id);
		});

// each test reads its own orders, lines and rule, or what an export contains
layer(shared(), { excludeTestServices: true })('workbooks', (test) => {
	test.effect('round-trips the order workbook by sequential number', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const { order } = yield* draft(t);
			const number = (yield* as.query({ orders: { where: { id: { eq: order } }, limit: 1 } }))
				.orders.rows[0]?.number;
			if (!number) throw new Error('The draft needs a number');
			const load = (lines: readonly string[]) =>
				Effect.gen(function* () {
					const upload = yield* as.upload('orders.$import.sheet', {
						name: 'orders.csv',
						mime: 'text/csv',
						bytes: new TextEncoder().encode([orderHeader.join(','), ...lines].join('\n'))
					});
					if (upload.kind !== 'committed') throw new Error('The upload needs to commit');
					const run = yield* as.sync_control('orders', 'sheet', {
						mode: 'import',
						file: upload.output.id
					});
					if (run.kind !== 'committed') throw new Error('The import needs to start');
					yield* t.run_due();
					return yield* t.db.rows(Schema.Struct({ state: Schema.String, output: Schema.Json }), {
						text: 'SELECT state, output FROM sys_run WHERE id = $1',
						params: [run.output.id]
					});
				});
			const updated = orderRow({
				'Order number': number,
				Direction: 'sales',
				'Party code': 'C-101',
				'Order date': '2026-10-10',
				Currency: 'SGD',
				'Payment terms': 'NET60',
				'Delivery address': '1 Sheet Road',
				'Order type': 'foreign',
				'Estimated delivery date': '2026-11-01',
				'Shipping terms': 'fob',
				'Customer or supplier order no.': 'CUST-7',
				'Contract remarks': 'Sheet remark'
			});
			expect(yield* load([updated])).toMatchObject([
				{ state: 'succeeded', output: { applied: true, updated: 1 } }
			]);
			const current = (yield* as.query({ orders: { where: { id: { eq: order } }, limit: 1 } }))
				.orders.rows[0];
			expect(current).toMatchObject({
				contract_remarks: 'Sheet remark',
				payment_terms: NET60,
				delivery_address: '1 Sheet Road',
				party_order_no: 'CUST-7',
				estimated_delivery_date: '2026-11-01',
				trade: { kind: 'foreign', shipping_terms: 'fob' }
			});
			expect(yield* load([updated])).toMatchObject([
				{ state: 'succeeded', output: { applied: true, created: 0, updated: 0 } }
			]);
			const created = orderRow({
				Direction: 'purchasing',
				'Party code': 'V-101',
				'Contract remarks': 'Imported commitment',
				'Order type': 'domestic',
				'Estimated delivery date': '2026-11-09',
				'Order date': '2026-10-11',
				Currency: 'SGD',
				'Payment terms': 'NET30'
			});
			const broken = orderRow({
				Direction: 'sales',
				'Party code': 'MISSING',
				'Contract remarks': 'Should not apply',
				'Order date': '2026-10-11',
				Currency: 'SGD',
				'Payment terms': 'NET30'
			});
			expect(yield* load([created, broken])).toMatchObject([
				{ state: 'succeeded', output: { applied: false, findings: [{ at: 3 }] } }
			]);
			expect(
				(yield* as.query({
					orders: { where: { contract_remarks: { eq: 'Imported commitment' } } }
				})).orders.rows
			).toEqual([]);
			expect(yield* load([created])).toMatchObject([
				{ state: 'succeeded', output: { applied: true, created: 1 } }
			]);
			const imported = (yield* as.query({
				orders: { where: { contract_remarks: { eq: 'Imported commitment' } }, limit: 1 }
			})).orders.rows[0];
			expect(imported).toMatchObject({
				direction: 'purchasing',
				currency: 'SGD',
				estimated_delivery_date: '2026-11-09',
				trade: { kind: 'domestic' }
			});
			const exported = yield* exportRun(t)('orders');
			expect(exported.name).toContain('orders-sheet');
			expect(exported.text).toContain(number);
			expect(exported.text).toContain('Imported commitment');
			expect(exported.text).toContain('1 Sheet Road');
			expect(exported.text).toContain('NET60');
			const unknown = orderRow({
				'Order number': number,
				Direction: 'sales',
				'Party code': 'C-101',
				'Contract remarks': 'Sheet remark',
				Currency: 'SGD',
				'Payment terms': 'NET99'
			});
			// a problem is kept in English and by its key, which each reader's own language reads
			expect(yield* load([unknown])).toMatchObject([
				{
					state: 'succeeded',
					output: {
						applied: false,
						findings: [
							{
								field: 'payment_terms',
								message: 'No Kingdee settlement method has this code in the party’s ledger.',
								i18n: { key: 'errors.order_sheet.payment_terms_unknown' }
							}
						]
					}
				}
			]);
		})
	);

	test.effect('exports parties and warehouses as source workbooks', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const parties = yield* exportRun(t)('parties');
			expect(parties.text).toContain('C-101');
			expect(parties.text).toContain('Northline Manufacturing');
			expect(parties.text).toContain('Ledger');
			const warehouses = yield* exportRun(t)('warehouses');
			expect(warehouses.text).toContain('Ledger');
			expect(warehouses.text.toLowerCase()).toContain('warehouse');
			const workbook = yield* exportRun(t)('parties', 'xlsx');
			expect(workbook.name.endsWith('.xlsx')).toBe(true);
			expect(new TextDecoder().decode(workbook.bytes.slice(0, 2))).toBe('PK');
		})
	);

	test.effect('updates and inserts order lines by the order number and stable line key', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const { order, line } = yield* draft(t);
			const number = (yield* as.query({ orders: { where: { id: { eq: order } }, limit: 1 } }))
				.orders.rows[0]?.number;
			const stored = (yield* as.query({
				order_lines: { where: { id: { eq: line } }, fields: ['line_key'], limit: 1 }
			})).order_lines.rows[0]?.line_key;
			if (!number || !stored) throw new Error('The draft needs a number and line key');
			const header = [
				'Order number',
				'Line key',
				'Product code',
				'Quantity',
				'Unit price',
				'Discount (%)',
				'Tax rate (%)'
			];
			const load = (lines: readonly string[]) =>
				Effect.gen(function* () {
					const upload = yield* as.upload('orders.$import.lines', {
						name: 'order-lines.csv',
						mime: 'text/csv',
						bytes: new TextEncoder().encode([header.join(','), ...lines].join('\n'))
					});
					if (upload.kind !== 'committed') throw new Error('The upload needs to commit');
					const run = yield* as.sync_control('orders', 'lines', {
						mode: 'import',
						file: upload.output.id
					});
					if (run.kind !== 'committed') throw new Error('The import needs to start');
					yield* t.run_due();
					return yield* t.db.rows(Schema.Struct({ state: Schema.String, output: Schema.Json }), {
						text: 'SELECT state, output FROM sys_run WHERE id = $1',
						params: [run.output.id]
					});
				});
			expect(
				yield* load([[number, stored, 'RESIN-A', '12', '2.5', '0', '9'].join(',')])
			).toMatchObject([{ state: 'succeeded', output: { applied: true, updated: 1 } }]);
			const updated = (yield* as.query({
				order_lines: { where: { id: { eq: line } }, limit: 1 }
			})).order_lines.rows[0];
			expect(sameDecimal(updated?.quantity, '12')).toBe(true);
			expect(sameDecimal(updated?.unit_price, '2.5')).toBe(true);
			expect(yield* load([[number, '', 'RESIN-A', '3', '1', '0', '9'].join(',')])).toMatchObject([
				{ state: 'succeeded', output: { applied: true, created: 1 } }
			]);
			const lines = (yield* as.query({
				order_lines: { where: { order: { eq: order } }, fields: ['line_key', 'quantity'] }
			})).order_lines.rows;
			expect(lines).toHaveLength(2);
			expect(
				lines.every((row) => typeof row.line_key === 'string' && row.line_key.length > 0)
			).toBe(true);
			expect(yield* load([['MISSING', '', 'RESIN-A', '1', '1', '0', '9'].join(',')])).toMatchObject(
				[{ state: 'succeeded', output: { applied: false } }]
			);
			const runLines = yield* as.sync_control('orders', 'lines', { mode: 'export', to: 'csv' });
			if (runLines.kind !== 'committed') throw new Error(JSON.stringify(runLines));
			yield* t.run_due();
			const exported = yield* readExport(t)(runLines.output.id);
			expect(exported.text).toContain(number);
			expect(exported.text).toContain('RESIN-A');
			expect(exported.text).toContain(stored);
		})
	);

	test.effect('imports commission rules and exports the same columns', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			yield* as.act({
				'commission_rules.create': [
					{
						code: 'default',
						currency: 'SGD',
						effective_on: PlainDate.make('2026-10-01'),
						fixed_rate: '0.10',
						spread_pct: '0',
						eligibility_expression: 'true',
						amount_expression: 'quantity * rule.fixed_rate'
					}
				]
			});
			const header = [
				'Code',
				'Currency',
				'Effective date',
				'Basis unit',
				'Fixed rate',
				'Spread (%)',
				'Eligibility expression',
				'Amount expression',
				'Parameters (JSON)',
				'Money must arrive',
				'Active'
			];
			const row = (rate: string) =>
				[
					'default',
					'SGD',
					'2026-10-01',
					'kg',
					rate,
					'0',
					'true',
					'quantity * rule.fixed_rate',
					'"[{""name"":""tier"",""value"":""1.5""}]"',
					'thirty_days',
					'true'
				].join(',');
			const upload = yield* as.upload('commission_rules.$import.sheet', {
				name: 'rules.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode([header.join(','), row('0.25')].join('\n'))
			});
			if (upload.kind !== 'committed') throw new Error('The upload needs to commit');
			const run = yield* as.sync_control('commission_rules', 'sheet', {
				mode: 'import',
				file: upload.output.id
			});
			if (run.kind !== 'committed') throw new Error('The import needs to start');
			yield* t.run_due();
			expect(
				yield* t.db.rows(Schema.Struct({ state: Schema.String, output: Schema.Json }), {
					text: 'SELECT state, output FROM sys_run WHERE id = $1',
					params: [run.output.id]
				})
			).toMatchObject([{ state: 'succeeded', output: { applied: true, updated: 1 } }]);
			const rule = (yield* as.query({
				commission_rules: { where: { code: { eq: 'default' } }, limit: 1 }
			})).commission_rules.rows[0];
			expect(sameDecimal(rule?.fixed_rate, '0.25')).toBe(true);
			expect(rule?.parameters).toEqual([{ name: 'tier', value: '1.5' }]);
			expect(rule?.paid_by).toBe('thirty_days');
			const exported = yield* exportRun(t)('commission_rules');
			expect(exported.text).toContain('quantity * rule.fixed_rate');
			expect(exported.text).toContain('0.25');
		})
	);

	test.effect('exports the price book as its import reads it back', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const { products } = yield* as.query({
				products: {
					where: { id: { eq: PRODUCT } },
					fields: ['source', 'external_code', 'source_number', 'unit']
				}
			});
			const [product] = products.rows;
			if (!product?.unit) throw new Error('Fixture product required');
			yield* as.act({
				'pricing_floors.create': [
					{
						product: PRODUCT,
						group_code: 'BOOK',
						currency: 'SGD',
						effective_on: PlainDate.make('2026-11-01'),
						unit: product.unit,
						floor_price: '15',
						tax_inclusive: false,
						tax_rate: '0'
					}
				]
			});
			const run = yield* as.sync_control('pricing_floors', 'price_book', {
				mode: 'export',
				to: 'csv'
			});
			if (run.kind !== 'committed') throw new Error(JSON.stringify(run));
			yield* t.run_due();
			const lines = (yield* readExport(t)(run.output.id)).text.split('\r\n');
			expect(lines[0]).toBe(
				'Ledger ID,Product code,Kingdee item ID,Book revision,Warehouse region,Effective date,Currency,Unit,Floor price,Tax inclusive,Tax rate (%)'
			);
			// every floor with what names its product and its revision, which the rows in view do not hold
			expect(lines).toContain(
				[
					product.source,
					product.source_number || product.external_code,
					product.external_code,
					1,
					'BOOK',
					'2026-11-01',
					'SGD',
					product.unit,
					15,
					false,
					0
				].join(',')
			);
		})
	);
});
