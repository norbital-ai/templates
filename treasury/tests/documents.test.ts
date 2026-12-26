import { Effect, Layer, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { Convert } from '@norbital-ai/fuselage/engine';
import {
	JobResult,
	TestWorkspace,
	expect,
	it,
	runAutomation
} from '@norbital-ai/fuselage-cli/test';
import { encodeNote } from '../src/lib/notes.js';

const Filed = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: id_of('po_document'),
			revision: Schema.Number,
			read_status: Schema.String,
			read_note: Schema.NullOr(Schema.String)
		})
	)
});
const pages: (number | undefined)[] = [];
const answer = (value: object) => ({
	content: JSON.stringify(value),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});
const image = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4x8AAAAASUVORK5CYII='
	),
	(c) => c.charCodeAt(0)
);
const ports = Layer.succeed(Convert, {
	targets: [],
	convert: () => Effect.die('This reader uses native ingest, not document export.'),
	ingest: (_file, options) =>
		Effect.sync(() => {
			pages.push(options.page);
			return {
				kind: 'document' as const,
				html:
					options.page === undefined
						? '<section data-page="1">\n<p>No text on this page.</p>\n</section>'
						: '<p><img src="page.png"></p>',
				images:
					options.page === undefined ? [] : [{ name: 'page.png', mime: 'image/png', bytes: image }],
				meta: { stats: { pages: 1, bytes: 100, cpuMs: 0, wallMs: 1 } }
			};
		})
});

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		ports,
		fakes: {
			ai: {
				cassette: {
					default: [
						{
							content: JSON.stringify({
								bank_reference: 'SYNTHETIC-001',
								doc_type: 'settlement_advice',
								bank_code: 'syn',
								advice_date: '2026-11-18',
								currency: 'USD',
								principal: '100000',
								interest_amount: '416.67',
								uncertain: [],
								printed: [{ field: 'principal', page: 1, text: 'Principal USD 100,000.00' }]
							}),
							tool_calls: [],
							finish: 'stop',
							usage: { input: 0, output: 0 }
						},
						answer({
							customer_po_number: 'BUYER-123',
							customer: 'Synthetic Buyer',
							vendor: 'Wrong customer vendor',
							total_amount: '9999'
						}),
						answer({
							supplier_payment_terms: '30% deposit, balance against documents',
							currency: 'USD',
							total_amount: '900',
							vendor: 'Wrong proforma vendor'
						}),
						answer({
							po_number: 'PO-SYN-001',
							vendor: 'Synthetic Supplier',
							currency: 'USD',
							total_amount: '1000',
							payment_terms: 'LC at sight'
						}),
						answer({
							kind: 'purchase_order',
							po_number: 'PO-SYN-002',
							vendor: 'Synthetic Supplier',
							currency: 'EUR',
							total_amount: '5000',
							payment_terms: 'Irrevocable L/C at sight',
							printed: [{ field: 'total_amount', page: 2, text: 'Total EUR 5,000.00' }]
						}),
						answer({
							kind: 'other',
							printed: [{ field: 'remarks', page: 1, text: 'Miscellaneous cover note' }]
						}),
						answer({
							po_number: 'PO-SYN-003',
							po_date: '2026-11-02',
							supplier: 'SYNPOLY',
							currency: 'EUR',
							salesperson: 'A requester',
							ship_to_country: 'Vietnam',
							remarks: 'Ship in two lots',
							items: [{ item: 'Synthetic resin', quantity: '2000', amount: '3400' }],
							printed: [{ field: 'po_number', page: 1, text: 'PO No. PO-SYN-003' }]
						})
					]
				}
			}
		}
	})
)('document readers', (it) => {
	it.effect(
		'reads an advice uploaded as a bare PDF into its type, bank and date, and keeps it out of the book unmatched',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const bank = (yield* treasury.create.bank([{ code: 'SYN', name: 'Synthetic Bank' }]))
					.records[0];
				const upload = yield* treasury.upload('bank_document.file', {
					name: 'synthetic.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF-1.7 synthetic fixture')
				});
				if (upload.kind !== 'committed') throw new Error('Expected the PDF upload.');
				const created = yield* treasury.create.bank_document([{ file: upload.output }]);
				const document = created.records[0];
				if (document === undefined) throw new Error('Expected the uploaded advice.');
				const id = Schema.decodeUnknownSync(id_of('bank_document'))(document.id);
				yield* t.run_due();
				const read = yield* Effect.all(
					{
						bank_document: treasury.query.bank_document({
							name: 'row',
							where: { id: { eq: id } }
						}),
						drawdown: treasury.query.drawdown({ name: 'default', aggregate: { count: true } })
					},
					{ concurrency: 'unbounded' }
				);
				expect(read).toMatchObject({
					bank_document: {
						rows: [
							{
								read_status: 'checked',
								doc_type: 'settlement_advice',
								bank: bank?.id,
								advice_date: '2026-11-18',
								extracted: { bank_reference: 'SYNTHETIC-001', principal: '100000' },
								printed: [{ field: 'principal', page: 1, text: 'Principal USD 100,000.00' }]
							}
						]
					},
					drawdown: { count: 0 }
				});
				expect(pages).toEqual([undefined, 1]);
				expect(t.fakes.ai?.requests[0]?.files).toEqual([
					expect.objectContaining({ mime: 'image/png' })
				]);
			})
	);
	it.effect(
		'keeps each attachment in its business role and preserves values the purchaser has already entered',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const purchaser = yield* t.as(t.member(['purchasing']));
				const treasury = yield* t.as(t.member(['treasury']));
				const supplier = (yield* treasury.create.business_partner([{ name: 'Synthetic Supplier' }]))
					.records[0];
				if (supplier === undefined) throw new Error('Expected the supplier.');
				const po = (yield* purchaser.create.purchase_order([
					{
						po_number: 'PO-SYN-001',
						po_date: PlainDate.make('2026-11-01'),
						supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplier.id),
						lines: [{ item: 'Synthetic item', quantity: '10', amount: '1200' }]
					}
				])).records[0];
				if (po === undefined) throw new Error('Expected the PO.');
				const attachments = [];
				for (const kind of ['purchase_order', 'proforma', 'customer_po'] as const) {
					const upload = yield* purchaser.upload('facility_attachment.file', {
						name: `${kind}.pdf`,
						mime: 'application/pdf',
						bytes: new TextEncoder().encode(`%PDF-1.7 synthetic ${kind}`)
					});
					if (upload.kind !== 'committed') throw new Error('Expected the attachment upload.');
					attachments.push({ kind, title: kind, file: upload.output });
				}
				const form = (yield* purchaser.create.facility_form([
					{
						po_number: 'PO-SYN-001',
						amount: '1200',
						currency: 'EUR',
						facility_required: 'tt',
						payment_terms: 'Manually agreed terms',
						pay_by_date: PlainDate.make('2026-12-01'),
						attachments
					}
				])).records[0];
				if (form === undefined) throw new Error('Expected the facility form.');
				const id = Schema.decodeUnknownSync(id_of('facility_form'))(form.id);
				yield* t.run_due();
				const read = yield* purchaser.query.facility_form({
					name: 'row',
					where: { id: { eq: id } }
				});
				expect(read).toMatchObject({
					rows: [
						{
							amount: '1200',
							currency: 'EUR',
							facility_required: 'tt',
							payment_terms: 'Manually agreed terms',
							pay_by_date: PlainDate.make('2026-12-01'),
							vendor: 'Synthetic Supplier',
							remarks: '30% deposit, balance against documents',
							customer_po_number: 'BUYER-123',
							purpose: 'Synthetic Buyer · PO BUYER-123',
							purchase_order: po.id,
							read_status: 'differs',
							read_note: expect.stringContaining(encodeNote('notes.form_proforma_total'))
						}
					]
				});
			})
	);
	it.effect(
		'starts a facility form from one unlabelled PDF: names the attachment and fills the form from it',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const purchaser = yield* t.as(t.member(['purchasing']));
				const upload = yield* purchaser.upload('facility_attachment.file', {
					name: 'Supplier PO PO-SYN-002.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF-1.7 synthetic unlabelled PO')
				});
				if (upload.kind !== 'committed') throw new Error('Expected the attachment upload.');
				const form = (yield* purchaser.create.facility_form([
					{ attachments: [{ file: upload.output }] }
				])).records[0];
				if (form === undefined) throw new Error('Expected the facility form.');
				const id = Schema.decodeUnknownSync(id_of('facility_form'))(form.id);
				yield* t.run_due();
				const read = yield* Effect.all(
					{
						facility_form: purchaser.query.facility_form({
							name: 'default',
							where: { id: { eq: id } },
							omit: ['purchase_order']
						}),
						facility_attachment: purchaser.query.facility_attachment({
							name: 'row',
							where: { form: { eq: id } }
						})
					},
					{ concurrency: 'unbounded' }
				);
				expect(read).toMatchObject({
					facility_form: {
						rows: [
							{
								po_number: 'PO-SYN-002',
								currency: 'EUR',
								amount: '5000',
								facility_required: 'lc',
								vendor: 'Synthetic Supplier',
								pay_by_date: null,
								read_status: 'checked',
								attachments: [{ kind: 'purchase_order', title: 'Supplier PO PO-SYN-002.pdf' }]
							}
						]
					},
					facility_attachment: {
						rows: [{ printed: [{ field: 'total_amount', page: 2, text: 'Total EUR 5,000.00' }] }]
					}
				});
				const otherUpload = yield* purchaser.upload('facility_attachment.file', {
					name: 'cover-note.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF-1.7 synthetic cover note')
				});
				if (otherUpload.kind !== 'committed') throw new Error('Expected cover note upload.');
				const otherForm = (yield* purchaser.create.facility_form([
					{ attachments: [{ file: otherUpload.output }] }
				])).records[0];
				if (otherForm === undefined) throw new Error('Expected cover-note form.');
				const otherId = Schema.decodeUnknownSync(id_of('facility_form'))(otherForm.id);
				yield* t.run_due();
				const callsBefore = t.fakes.ai?.requests.length ?? 0;
				const reread = yield* runAutomation(
					t,
					purchaser.run('facility_form_read', { form: [otherId] }, JobResult)
				);
				expect(reread).toMatchObject({ state: 'succeeded' });
				expect(t.fakes.ai?.requests.length).toBe(callsBefore);
			})
	);
	it.effect(
		'starts a purchase order from its PDF alone and fills it, matching the supplier by alias',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const purchaser = yield* t.as(t.member(['purchasing']));
				const supplier = (yield* treasury.create.business_partner([
					{ name: 'Synthetic Polymers Co., Ltd.', aliases: ['SynPoly'] }
				])).records[0];
				const upload = yield* purchaser.upload('po_document.file', {
					name: 'PO-SYN-003.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF-1.7 synthetic PO')
				});
				if (upload.kind !== 'committed') throw new Error('Expected the PO upload.');
				const order = (yield* purchaser.create.purchase_order([
					{ documents: [{ file: upload.output }] }
				])).records[0];
				if (order === undefined) throw new Error('Expected the purchase order.');
				yield* t.run_due();
				const po = Schema.decodeUnknownSync(id_of('purchase_order'))(order.id);
				const read = yield* Effect.all(
					{
						po_document: purchaser.query.po_document({
							name: 'row',
							where: { po: { eq: po } }
						}),
						purchase_order: purchaser.query.purchase_order({
							name: 'default',
							where: { id: { eq: po } }
						})
					},
					{ concurrency: 'unbounded' }
				);
				expect(read).toMatchObject({
					purchase_order: {
						rows: [
							{
								po_number: 'PO-SYN-003',
								po_date: '2026-11-02',
								supplier: { id: supplier?.id },
								currency: 'EUR',
								salesperson: 'A requester',
								notes: 'Ship in two lots',
								lc_requested: false,
								lines: [{ item: 'Synthetic resin', quantity: '2000', amount: '3400' }]
							}
						]
					},
					po_document: {
						rows: [
							{
								kind: 'purchase_order',
								read_status: 'checked',
								printed: [{ field: 'po_number', page: 1, text: 'PO No. PO-SYN-003' }]
							}
						]
					}
				});
			})
	);
	it.effect('a facility form whose attachment cannot be read says so', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const purchaser = yield* t.as(t.member(['purchasing']));
			const upload = yield* purchaser.upload('facility_attachment.file', {
				name: 'unreadable.pdf',
				mime: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF-1.7 synthetic unreadable')
			});
			if (upload.kind !== 'committed') throw new Error('Expected the attachment upload.');
			const form = (yield* purchaser.create.facility_form([
				{ attachments: [{ file: upload.output }] }
			])).records[0];
			if (form === undefined) throw new Error('Expected the facility form.');
			const id = Schema.decodeUnknownSync(id_of('facility_form'))(form.id);
			const read = () =>
				purchaser.query.facility_form({
					name: 'row',
					where: { id: { eq: id } },
					limit: 1
				});
			expect(yield* read()).toMatchObject({
				rows: [{ read_status: 'uploaded', read_note: null }]
			});
			expect((yield* Effect.flip(t.run_due())).runs).toHaveLength(1);
			expect(yield* read()).toMatchObject({
				rows: [{ read_status: 'failed', read_note: null }]
			});
		})
	);
	it.effect(
		'a purchase order whose document cannot be read says so, and is read again once replaced',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const purchaser = yield* t.as(t.member(['purchasing']));
				const file = Effect.fnUntraced(function* (name: string) {
					const upload = yield* purchaser.upload('po_document.file', {
						name,
						mime: 'application/pdf',
						bytes: new TextEncoder().encode(`%PDF-1.7 synthetic ${name}`)
					});
					if (upload.kind !== 'committed')
						return yield* Effect.die(new Error('Expected the PO upload.'));
					return upload.output;
				});
				const order = (yield* purchaser.create.purchase_order([
					{ documents: [{ file: yield* file('unreadable.pdf') }] }
				])).records[0];
				if (order === undefined) throw new Error('Expected the purchase order.');
				const po = Schema.decodeUnknownSync(id_of('purchase_order'))(order.id);
				const read = () =>
					purchaser.query
						.po_document({
							name: 'row',
							where: { po: { eq: po } },
							limit: 1
						})
						.pipe(Effect.map((found) => Schema.decodeUnknownSync(Filed)(found).rows[0]));
				expect(yield* read()).toMatchObject({ read_status: 'uploaded', read_note: null });
				expect((yield* Effect.flip(t.run_due())).runs).toHaveLength(1);
				const failed = yield* read();
				expect(failed).toMatchObject({ read_status: 'failed', read_note: null });
				if (failed === undefined) throw new Error('Expected the document.');
				yield* purchaser.update.po_document([
					{ target: failed, set: { file: yield* file('clearer.pdf') } }
				]);
				expect(yield* read()).toMatchObject({ read_status: 'uploaded', read_note: null });
			})
	);
});
