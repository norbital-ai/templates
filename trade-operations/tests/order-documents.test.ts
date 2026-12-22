import { randomUUID } from 'node:crypto';
import { PlainDate } from '@norbital-ai/fuselage';
import { fixtureId, firstRow } from './test-runtime.js';
import * as Base64 from 'effect/encoding/Base64';
import { Schema, Effect, Layer, Result } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { Trade, draft, confirm, committed, shared, PRODUCT, SETTINGS, type T } from './kit.js';
import { Convert } from '@norbital-ai/fuselage/engine';
import { cnyInWords, printAmounts } from '../src/lib/order-document/print-amounts.js';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import {
	batchDates,
	documentRead,
	documentSource,
	renderOrderDocument,
	renderPrintLayout,
	validateDocumentTemplate
} from '../src/lib/order-document/order-document.js';
import { documentOf } from './reads.js';
import { snapshot } from '../src/lib/commercial.js';
it('a contract prints each delivery date with its quantity only where the order ships on several', () => {
	const groups = [
		{ id: 'a', estimated_delivery_date: '2026-12-04' },
		{ id: 'b', estimated_delivery_date: '2026-12-11' },
		{ id: 'empty', estimated_delivery_date: '2026-12-20' }
	];
	const lines = [
		{ group: 'a', quantity: '1990000', unit: 'KG' },
		{ group: 'b', quantity: '2500', unit: 'KG' },
		{ group: 'b', quantity: '2500', unit: 'KG' }
	];
	expect(batchDates(groups, lines, 'en')).toBe('2026-12-04 (1,990 MT), 2026-12-11 (5 MT)');
	expect(batchDates(groups, lines, 'zh')).toBe('2026-12-04（1,990 吨）、2026-12-11（5 吨）');
	expect(batchDates(groups, lines.slice(0, 1), 'en')).toBeNull();
});
it.effect('document templates keep agreement content and escape all substituted text', () =>
	Effect.gen(function* () {
		expect(yield* Effect.flip(validateDocumentTemplate('{title}'))).toMatchObject({
			_tag: 'DocumentUnavailable'
		});
		expect(yield* Effect.flip(validateDocumentTemplate('{agreement} {unknown}'))).toMatchObject({
			_tag: 'DocumentUnavailable'
		});
		expect(yield* Effect.flip(validateDocumentTemplate('{agreement} {amendment}'))).toMatchObject({
			_tag: 'DocumentUnavailable'
		});
		const html = yield* renderOrderDocument('<script>Title</script>', '{agreement}\n{reference}', {
			agreement: '<img src="https://example.test" onerror="alert(1)">\n{amendment}',
			reference: '<script>alert(1)</script>'
		});
		expect(html).not.toContain('<script>');
		expect(html).not.toContain('<img');
		expect(html).toContain('&lt;img');
		expect(html).toContain('{amendment}');
		expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
	})
);
it.effect('a print layout escapes fields and rejects unknown fields or repeated line blocks', () =>
	Effect.gen(function* () {
		const fields = { reference: 'A<&' };
		const lines = [{ product: '<first>' }, { product: '&second' }];
		const table = '<h1>{{reference}}</h1>{{#lines}}<p>{{product}}</p>{{/lines}}';
		expect(yield* renderPrintLayout(table, fields, lines)).toBe(
			'<h1>A&lt;&amp;</h1><p>&lt;first&gt;</p><p>&amp;second</p>'
		);
		expect((yield* Effect.flip(renderPrintLayout('{{cost2}}', fields, lines))).message).toContain(
			'Unknown print field'
		);
		expect((yield* Effect.flip(renderPrintLayout(table + table, fields, lines))).message).toContain(
			'matched print line block'
		);
		expect(
			(yield* Effect.flip(renderPrintLayout('{{#lines}}{{cost}}', fields, lines))).message
		).toContain('matched print line block');
	})
);

it('writes retained CNY amounts in financial uppercase without dropping zero positions', () => {
	expect(cnyInWords('0.00')).toBe('零元整');
	expect(cnyInWords('0.50')).toBe('伍角整');
	expect(cnyInWords('-12.50')).toBe('负壹拾贰元伍角整');
	expect(cnyInWords('100000001.01')).toBe('壹亿零壹元零壹分');
	expect(cnyInWords('562450.00')).toBe('伍拾陆万贰仟肆佰伍拾元整');
	expect(cnyInWords('1000000000000.00')).toBeNull();
	expect(cnyInWords('bad')).toBeNull();
});
const converted: string[] = [];
const printed: string[] = [];
const workspace = shared({
	ports: Layer.succeed(Convert, {
		targets: ['pdf'],
		convert: () =>
			Effect.fail(
				new FacilityFailure({ kind: 'invalid', message: 'No stored conversion expected' })
			),
		previewPdf: (source) =>
			Effect.gen(function* () {
				if ('layout_html' in source) {
					printed.push(source.layout_html);
					return new TextEncoder().encode(source.layout_html);
				}
				if (!('html' in source))
					return yield* new FacilityFailure({ kind: 'invalid', message: 'HTML required' });
				converted.push(source.html);
				return new TextEncoder().encode(source.html);
			})
	})
});
const renderPreview = Effect.fnUntraced(function* (
	t: T,
	document: Effect.Success<ReturnType<typeof documentOf>> & { signature?: string | null }
) {
	const source = yield* documentSource(document, (file) =>
		Effect.gen(function* () {
			const [asset] = yield* t.db.rows(Schema.Struct({ key: Schema.String }), {
				text: 'SELECT key FROM sys_file WHERE id=$1',
				params: [file.id]
			});
			const bytes = asset && t.fakes.files.blobs.get(asset.key);
			if (bytes === undefined) throw new Error('Stored print asset required');
			return bytes;
		})
	);
	const fileCount = t.db.rows(Schema.Struct({ count: Schema.Number }), {
		text: 'SELECT count(*)::int AS count FROM sys_file',
		params: []
	});
	const before = yield* fileCount;
	const blobs = t.fakes.files.blobs.size;
	const actor = t.admin.actor;
	if (actor.kind !== 'member') throw new Error('Preview requires a member session');
	const cookie = yield* t.session(actor.id);
	const response = yield* t.handle(
		new Request('http://localhost/__fuselage/act', {
			method: 'POST',
			headers: { cookie, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() },
			body: JSON.stringify({
				callable: 'convert.previewPdf',
				input: { source, options: { page: 'A4' } },
				issued_at: t.clock.now()
			})
		})
	);
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('application/pdf');
	expect(response.headers.get('cache-control')).toBe('private, no-store');
	const answer = yield* Effect.promise(() => response.text());
	expect(yield* fileCount).toEqual(before);
	expect(t.fakes.files.blobs.size).toBe(blobs);
	return answer;
});

layer(workspace, { excludeTestServices: true })('order documents', (test) => {
	test.effect('Sales has a direct full record only for the signed-in system user', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const seller = t.member(['sales']);
			const other = t.member(['sales']);
			const { sys_user } = yield* (yield* t.as(seller)).query({
				sys_user: {
					where: {
						id: { in: [fixtureId('sys_user', seller.id), fixtureId('sys_user', other.id)] }
					},
					fields: ['name']
				}
			});
			expect(sys_user.rows.map((row) => row.id)).toEqual([seller.id]);
		})
	);

	test.effect('a named HTML layout exports the saved order through the print renderer', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const admin = yield* t.as(t.admin);
			const html =
				'<!doctype html><html><style>@page{size:A4;margin:20mm}</style><body>' +
				'<h1>{{title}}</h1><p>{{reference}} · {{party}} · {{detail_buyer_reference}} · {{customer_po_no}} · {{detail_freight}} · {{payment_timing}}</p><ul>' +
				'{{#lines}}<li>{{product_code}}: {{quantity_tonnes}} t · {{gross_unit_price_per_tonne}} · {{detail_brand}}</li>{{/lines}}</ul><b>{{total}}</b><p>{{terms}}</p></body></html>';
			const upload = yield* admin.upload('document_templates.print_layout', {
				name: 'approved-print.html',
				mime: 'text/html',
				bytes: new TextEncoder().encode(html)
			});
			if (upload.kind !== 'committed') throw new Error('Print layout upload required');
			const layout = committed(
				'document_templates',
				yield* admin.act({
					'document_templates.create': [
						{
							kind: 'purchase_contract',
							title: 'Approved print layout',
							locale: 'en',
							body: '{agreement}\nDelivery by arrangement.',
							print_layout: upload.output,
							print_fields: [
								{
									key: 'buyer_reference',
									label: 'Buyer reference',
									scope: 'order',
									multiline: true
								},
								{
									key: 'freight',
									label: 'Freight',
									translation: '运费',
									scope: 'order',
									options: 'Prepaid | 预付\nCollect | 到付',
									default_value: 'Prepaid'
								},
								{ key: 'brand', label: 'Brand', scope: 'line', default_value: 'Standard' }
							]
						}
					]
				})
			);
			yield* admin.act({
				'document_templates.update': [
					{ target: yield* t.at('document_templates', layout), set: { status: 'published' } }
				]
			});
			const { order, line } = yield* draft(t, 'purchasing');
			yield* admin.act({
				'orders.update': [
					{
						target: yield* t.at('orders', order),
						set: {
							trade: { kind: 'foreign' },
							customer_po_no: 'PO-77',
							contract_remarks: 'Ship with certificate of analysis.',
							ai_remarks: 'Internal AI note never printed.',
							print_values: [{ key: 'buyer_reference', value: 'BUY <42>\nNorth entrance' }]
						}
					}
				]
			});
			yield* admin.act({
				'order_lines.update': [
					{
						target: yield* t.at('order_lines', line),
						set: { print_values: [{ key: 'brand', value: 'Synthetic & Co' }] }
					}
				]
			});
			yield* confirm(t, order);
			const document = yield* documentOf(admin, { order, mode: 'contract' });
			const print = document.print;
			expect(print?.file.id).toBe(upload.output.id);
			if (!print) throw new Error('Print layout required');
			expect(print.fields.contract_remarks).toBe('Ship with certificate of analysis.');
			expect(Object.values(print.fields).join('\n')).not.toContain(
				'Internal AI note never printed.'
			);
			printed.length = 0;
			const renderedLayout = yield* renderPrintLayout(html, print.fields, print.lines);
			expect(yield* renderPreview(t, document)).toBe(renderedLayout);
			expect(printed).toEqual([renderedLayout]);
			expect(printed[0]).toContain('<h1>Approved print layout</h1>');
			expect(printed[0]).toContain('<b>21.80</b><p>Delivery by arrangement.</p>');
			expect(printed[0]).toContain('0.010 t · 2,180.00 · Synthetic &amp; Co');
			expect(printed[0]).toContain(
				'BUY &lt;42&gt;\nNorth entrance · PO-77 · Prepaid · after_delivery'
			);
			const saved = firstRow((yield* admin.query(documentRead([order]))).orders.rows);
			if (!saved.party) throw new Error('Expected the saved print fixture');
			const sealed = snapshot(
				saved,
				saved.party,
				saved.lines.flatMap(({ product, packaging: _packaging, ...line }) =>
					product ? [{ ...line, product: product.id }] : []
				),
				'1',
				3,
				{
					payment_terms: saved.payment_terms?.name ?? '',
					buyer: { name: '', phone: '', email: '' }
				}
			);
			const lineBasis = firstRow(sealed.lines);
			const kg = { ...lineBasis, quantity: '81000.000', unit_price: '1.6532', unit: 'kg' };
			expect(printAmounts({ ...sealed, lines: [kg] })).toMatchObject({
				fields: { quantity_grouped: '81,000' },
				lines: [{ quantity_grouped: '81,000', unit_price_grouped: '1.6532', unit_export: 'KGS' }]
			});
			// a quotation shows a kilogram line in tonnes, priced per tonne to two places
			expect(printAmounts({ ...sealed, lines: [kg] }, 'zh')).toMatchObject({
				fields: { currency_symbol: '$' },
				lines: [
					{
						line_number: '1',
						quantity_display: '81',
						unit_display: '吨',
						unit_price_display: '1,653.20',
						tax_rate_display: '9.00'
					}
				]
			});
			expect(
				printAmounts({ ...sealed, lines: [{ ...kg, quantity: '1234.500', unit: 'pcs' }] }, 'en')
					.lines[0]
			).toMatchObject({
				quantity_display: '1,234.500',
				unit_display: 'pcs',
				unit_price_display: '1.65'
			});
			// the seller prints by name, also for teams that read orders but not people
			yield* t.db.write({
				text: 'UPDATE sys_user SET name = $1 WHERE id = $2',
				params: ['Sample Seller', saved.owner]
			});
			for (const policy of ['procurement', 'manager'] as const) {
				const reader = yield* t.as(t.member([policy]));
				expect((yield* documentOf(reader, { order })).print?.fields).toMatchObject({
					owner: 'Sample Seller',
					logistics_handler: ''
				});
			}
			expect(print.lines[0]).toMatchObject({ line_number: '1', brand: '', producing_area: '' });
			expect(
				printAmounts({ ...sealed, lines: [kg, { ...kg, quantity: '1.250', unit: '吨' }] })
			).toMatchObject({
				fields: { quantity_grouped: '' },
				lines: [{}, { quantity_grouped: '1.25', unit_export: 'MT' }]
			});
			yield* admin.act({
				'orders.update': [
					{
						target: yield* t.at('orders', order),
						set: { print_values: [{ key: 'buyer_reference', value: 'BUY 43' }] }
					}
				]
			});
			yield* admin.act({
				'order_lines.update': [
					{
						target: yield* t.at('order_lines', line),
						set: { quantity: '20', print_values: [{ key: 'brand', value: '' }] }
					}
				]
			});
			const next = yield* documentOf(admin, { order });
			expect(next.print?.fields).toMatchObject({ detail_buyer_reference: 'BUY 43' });
			expect(next.print?.lines[0]).toMatchObject({ detail_brand: '', quantity_tonnes: '0.020' });
		})
	);
	test.effect('a document lists lines in the order they were entered', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const admin = yield* t.as(t.admin);
			// the purchase contract published above has an HTML print layout; lines are entered a second apart
			const start = t.clock.now();
			const { order, line } = yield* draft(t, 'purchasing');
			yield* admin.act({
				'orders.update': [
					{ target: yield* t.at('orders', order), set: { trade: { kind: 'foreign' } } }
				]
			});
			const entered = [line];
			for (const quantity of ['20', '30', '40', '50']) {
				t.clock.advance('1s');
				entered.push(
					committed(
						'order_lines',
						yield* admin.act({
							'order_lines.create': [
								{
									order,
									product: PRODUCT,
									quantity,
									unit_price: '2',
									discount_pct: '0',
									tax_rate: '9'
								}
							]
						})
					)
				);
			}
			t.clock.set(start);
			const { order_lines } = yield* admin.query({
				order_lines: { where: { order: { eq: order } }, fields: ['quantity'] }
			});
			const quantity = new Map(order_lines.rows.map((row) => [row.id, row.quantity]));
			expect((yield* documentOf(admin, { order })).print?.lines.map((row) => row.quantity)).toEqual(
				entered.map((id) => quantity.get(id))
			);
		})
	);
	test.effect('a published layout cannot be changed', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const admin = yield* t.as(t.admin);
			const published = (yield* admin.query({
				document_templates: { where: { status: { eq: 'published' } }, limit: 1 }
			})).document_templates.rows;
			expect(
				yield* Effect.flip(
					admin.act({
						'document_templates.update': [
							{
								target: yield* t.at('document_templates', firstRow(published).id),
								set: { body: '{agreement}\nOverwrite' }
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused' });
		})
	);
	test.effect(
		'a synced order prints its contract in the newest published version; logistics cannot export it',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'sys_integration.update': [
						{ target: { id: fixtureId('sys_integration', 'kingdee') }, set: { active: false } }
					]
				});
				const { order } = yield* draft(t);
				yield* admin.act({
					'orders.update': [
						{ target: yield* t.at('orders', order), set: { trade: { kind: 'foreign' } } }
					]
				});
				// quotation and contract previews work independently of whether the order is linked
				expect((yield* documentOf(admin, { order, mode: 'quotation' })).title).toBe('Quotation');
				expect((yield* documentOf(admin, { order, mode: 'contract' })).title).toBe(
					'Sales contract'
				);
				yield* confirm(t, order);
				expect((yield* documentOf(admin, { order, mode: 'quotation' })).title).toBe('Quotation');
				const preview = yield* documentOf(admin, { order, mode: 'contract' });
				expect(preview.title).toBe('Sales contract');
				const newer = committed(
					'document_templates',
					yield* admin.act({
						'document_templates.create': [
							{
								kind: 'sales_contract',
								locale: 'en',
								title: 'New contract heading',
								body: '{agreement}\nNew contract wording'
							}
						]
					})
				);
				const next = yield* draft(t);
				yield* admin.act({
					'orders.update': [
						{ target: yield* t.at('orders', next.order), set: { trade: { kind: 'foreign' } } }
					]
				});
				// an unpublished revision changes nothing
				yield* confirm(t, next.order);
				expect((yield* documentOf(admin, { order: next.order, mode: 'contract' })).title).toBe(
					'Sales contract'
				);
				yield* admin.act({
					'document_templates.update': [
						{ target: yield* t.at('document_templates', newer), set: { status: 'published' } }
					]
				});
				expect(
					(yield* admin.query({
						document_templates: { where: { id: { eq: newer } }, fields: ['version'], limit: 1 }
					})).document_templates.rows[0]?.version
				).toBe('2');
				// a published version reaches every order, synced earlier or not
				for (const synced of [order, next.order]) {
					const revised = yield* documentOf(admin, { order: synced, mode: 'contract' });
					expect(revised.title).toBe('New contract heading');
					expect(revised.html).toContain('New contract wording');
				}
				expect(preview.html).toContain('21.80');
				// Logistics reads no order terms through the default document query.
				expect(
					yield* Effect.flip(documentOf(yield* t.as(t.member(['logistics'])), { order }))
				).toBeDefined();
				converted.length = 0;
				expect(yield* renderPreview(t, preview)).toBe(preview.html);
				expect(converted).toEqual([preview.html]);
			})
	);
	test.effect(
		'the seller stamps its quotations and sales contracts, never a purchase contract',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				const png = Result.getOrThrow(
					Base64.decode(
						'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
					)
				);
				const upload = yield* admin.upload('document_templates.contract_stamp', {
					name: 'sample-mark.png',
					mime: 'image/png',
					bytes: png
				});
				if (upload.kind !== 'committed') throw new Error('Stamp upload required');
				const layout = committed(
					'document_templates',
					yield* admin.act({
						'document_templates.create': [
							{
								kind: 'sales_contract',
								locale: 'en',
								title: 'Stamped sales agreement',
								body: '{agreement}',
								contract_stamp: upload.output
							}
						]
					})
				);
				yield* admin.act({
					'document_templates.update': [
						{ target: yield* t.at('document_templates', layout), set: { status: 'published' } }
					]
				});
				const { order } = yield* draft(t);
				yield* admin.act({
					'orders.update': [
						{ target: yield* t.at('orders', order), set: { trade: { kind: 'foreign' } } }
					]
				});
				expect((yield* documentOf(admin, { order, mode: 'quotation' })).stamp).toBeNull();
				expect((yield* documentOf(admin, { order, mode: 'contract' })).stamp?.id).toBe(
					upload.output.id
				);
				yield* confirm(t, order);
				expect((yield* documentOf(admin, { order, mode: 'contract' })).stamp?.id).toBe(
					upload.output.id
				);
				const purchase = yield* draft(t, 'purchasing');
				yield* confirm(t, purchase.order);
				expect(
					(yield* documentOf(admin, { order: purchase.order, mode: 'contract' })).stamp
				).toBeNull();
				converted.length = 0;
				yield* renderPreview(t, yield* documentOf(admin, { order, mode: 'contract' }));
				expect(converted).toHaveLength(1);
				expect(converted[0]).toContain('data:image/png;base64,');
			})
	);
	test.effect(
		'an order prints quotation or contract in the language of its trade kind, regardless of link state',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				const print = (
					direction: 'sales' | 'purchasing',
					tradeKind: 'domestic' | 'foreign',
					mode: 'quotation' | 'contract',
					confirmed: boolean
				) =>
					Effect.gen(function* () {
						const { order } = yield* draft(t, direction);
						yield* admin.act({
							'orders.update': [
								{
									target: yield* t.at('orders', order),
									set: { currency: 'USD', trade: { kind: tradeKind } }
								}
							]
						});
						if (confirmed) yield* confirm(t, order);
						return yield* documentOf(admin, { order, mode });
					});
				// domestic -> zh, foreign -> en; mode chooses quotation vs contract independently of linked state
				const cases = [
					[
						'sales',
						'foreign',
						'quotation',
						false,
						'Quotation',
						'This quotation is valid for the period'
					],
					[
						'sales',
						'foreign',
						'quotation',
						true,
						'Quotation',
						'This quotation is valid for the period'
					],
					['sales', 'domestic', 'quotation', false, '报价单', '本报价在以上有效期内有效'],
					['sales', 'domestic', 'contract', false, '销售合同', '卖方按上述数量'],
					['sales', 'domestic', 'contract', true, '销售合同', '卖方按上述数量'],
					['purchasing', 'domestic', 'contract', false, '采购合同', '供应商：'],
					['purchasing', 'domestic', 'contract', true, '采购合同', '供应商：']
				] as const;
				for (const [direction, tradeKind, mode, confirmed, title, clause] of cases) {
					const document = yield* print(direction, tradeKind, mode, confirmed);
					expect(document.title).toBe(title);
					expect(document.html).toContain(clause);
					if (direction === 'purchasing') expect(document.stamp).toBeNull();
				}
				// after the seeded cases print: a stamped quotation layout stamps the next quotation preview
				const stamp = yield* admin.upload('document_templates.contract_stamp', {
					name: 'sample-mark.png',
					mime: 'image/png',
					bytes: Result.getOrThrow(
						Base64.decode(
							'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
						)
					)
				});
				if (stamp.kind !== 'committed') throw new Error('Stamp upload required');
				const quotation = committed(
					'document_templates',
					yield* admin.act({
						'document_templates.create': [
							{
								kind: 'quotation',
								locale: 'en',
								title: 'Stamped quotation',
								body: '{agreement}',
								contract_stamp: stamp.output
							}
						]
					})
				);
				yield* admin.act({
					'document_templates.update': [
						{ target: yield* t.at('document_templates', quotation), set: { status: 'published' } }
					]
				});
				const quoted = yield* draft(t);
				yield* admin.act({
					'orders.update': [
						{ target: yield* t.at('orders', quoted.order), set: { trade: { kind: 'foreign' } } }
					]
				});
				expect(
					(yield* documentOf(admin, { order: quoted.order, mode: 'quotation' })).stamp?.id
				).toBe(stamp.output.id);
			})
	);
	test.effect(
		'a purchase PDF prints the newest published table, its artwork and the saved SKU specification',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				const png = Result.getOrThrow(
					Base64.decode(
						'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
					)
				);
				const file = yield* admin.upload('document_templates.letterhead', {
					name: 'synthetic-letterhead.png',
					mime: 'image/png',
					bytes: png
				});
				if (file.kind !== 'committed') throw new Error('Letterhead upload required');
				const publish = (title: string, body: string) =>
					Effect.gen(function* () {
						const id = committed(
							'document_templates',
							yield* admin.act({
								'document_templates.create': [
									{
										kind: 'purchase_contract',
										locale: 'en',
										title,
										body,
										layout: 'table_v1',
										letterhead: file.output
									}
								]
							})
						);
						yield* admin.act({
							'document_templates.update': [
								{ target: yield* t.at('document_templates', id), set: { status: 'published' } }
							]
						});
						return id;
					});
				yield* publish(
					'Purchase commitment',
					'Reference {reference}\n{agreement}\nRetained terms.'
				);
				yield* t.db.write({
					text: 'UPDATE products SET spec = $1 WHERE id = $2',
					params: ['A-110 <grade>', PRODUCT]
				});
				const { order } = yield* draft(t, 'purchasing', undefined, '2026-10-09');
				yield* admin.act({
					'orders.update': [
						{
							target: yield* t.at('orders', order),
							set: {
								trade: {
									kind: 'foreign',
									shipment: {
										from: PlainDate.make('2026-10-15'),
										to: PlainDate.make('2026-10-20')
									}
								}
							}
						}
					]
				});
				const draftPdf = yield* documentOf(admin, { order, mode: 'contract' });
				expect(draftPdf.filename).toMatch(/-contract\.pdf$/);
				expect(draftPdf.html).toContain('A-110 &lt;grade&gt;');
				expect(draftPdf.html).toContain('Order date:</strong> 2026-10-09');
				expect(draftPdf.html).toContain('Approx. 2026-10-15 – 2026-10-20');
				yield* confirm(t, order);
				const original = yield* documentOf(admin, { order, mode: 'contract' });
				expect(original.html).toContain('<thead>');
				expect(original.html).toContain('21.80 SGD');
				expect(original.html).toContain('Retained terms.');
				expect(original.letterhead?.id).toBe(file.output.id);
				expect(original.stamp).toBeNull();
				yield* publish('New purchase layout', '{agreement}\nChanged terms.');
				yield* t.db.write({
					text: 'UPDATE products SET spec = $1 WHERE id = $2',
					params: ['A-120', PRODUCT]
				});
				// a newer version reaches the synced order too; its line keeps the specification it was saved with
				const revised = yield* documentOf(admin, { order, mode: 'contract' });
				expect(revised.title).toBe('New purchase layout');
				expect(revised.html).toContain('Changed terms.');
				expect(revised.html).toContain('A-110 &lt;grade&gt;');
				converted.length = 0;
				yield* renderPreview(t, original);
				expect(converted).toHaveLength(1);
				expect(converted[0]).toContain('Company letterhead');
				expect(converted[0]).toContain('Retained terms.');
				expect(converted[0]).not.toContain('A-120');
				// and so does a purchase order not yet synced
				const next = yield* draft(t, 'purchasing');
				yield* admin.act({
					'orders.update': [
						{ target: yield* t.at('orders', next.order), set: { trade: { kind: 'foreign' } } }
					]
				});
				expect((yield* documentOf(admin, { order: next.order, mode: 'contract' })).html).toContain(
					'Changed terms.'
				);
			})
	);
});
