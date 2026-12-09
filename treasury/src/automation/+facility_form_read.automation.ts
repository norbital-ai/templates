import { automation, type ActInput, type ValueOf } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Result } from 'effect';
import { decimal } from '../lib/calculations.js';
import { CITE, PRINTED, blank, documentSource, type Printed } from '../lib/documents.js';

const KINDS = ['purchase_order', 'proforma', 'customer_po', 'planning_detail', 'other'] as const;
/** The kinds whose facts fill the form; the newest attachment of each is read. */
const FILLS: readonly string[] = ['purchase_order', 'proforma', 'customer_po'];

const READ = {
	kind: 'object',
	fields: {
		kind: { kind: 'enum', values: KINDS, optional: true },
		po_number: { kind: 'text', optional: true },
		po_date: { kind: 'date', optional: true },
		ship_date: { kind: 'date', optional: true },
		payment_terms: { kind: 'text', optional: true },
		shipping_terms: { kind: 'text', optional: true },
		requested_by: { kind: 'text', optional: true },
		buyer: { kind: 'text', optional: true },
		vendor: { kind: 'text', optional: true },
		vendor_country: { kind: 'text', optional: true },
		consignee_country: { kind: 'text', optional: true },
		currency: { kind: 'currency', optional: true },
		total_amount: { kind: 'decimal', scale: 2, optional: true },
		supplier_payment_terms: { kind: 'text', optional: true },
		customer_po_number: { kind: 'text', optional: true },
		customer: { kind: 'text', optional: true },
		printed: PRINTED
	}
} as const;

/**
 * Fills a facility form from its attachments, scheduled whenever one is attached or replaced. An attachment left as
 * `other` is first named: its kind from the document, its title from the file. The PO gives the PO number, the top
 * table, vendor, amount, currency, T/T or LC, and where the goods ship from and to; the proforma its payment terms
 * (into the remarks); the customer's PO its number and the purpose. Only empty fields are filled, never the pay-by
 * date. The form links to the purchase order with the same number.
 */
export default automation({
	description:
		'Fill a facility form from its PO, proforma and customer PO; the purchaser checks it.',
	input: { form: { kind: 'rows', of: 'facility_form' } },
	policies: ['facility_forms'],
	run: function* ({ form }, ctx) {
		const { facility_attachment: allAttachments } = yield* ctx.query({
			facility_attachment: {
				where: { form: { in: form.map((f) => f.id) } },
				fields: ['form', 'revision', 'kind', 'title', 'file'],
				order_by: [{ created_at: 'desc' }, { kind: 'asc' }],
				limit: Math.max(500, form.length * 50)
			}
		});
		const attachmentsByForm = new Map<string, (typeof allAttachments.rows)[number][]>();
		for (const att of allAttachments.rows) {
			const list = attachmentsByForm.get(att.form) ?? [];
			list.push(att);
			attachmentsByForm.set(att.form, list);
		}
		const failed = form.filter((f) => f.read_status === 'failed');
		// one being read again says so
		const waiting =
			failed.length === 0
				? []
				: (yield* ctx.act({
						'facility_form.update': failed.map((target) => ({
							target,
							set: { read_status: 'uploaded' as const }
						}))
					})).records;
		const targetOf = (f: (typeof form)[number]) => ({
			id: f.id,
			revision: waiting.find((one) => one.id === f.id)?.revision ?? f.revision
		});
		const planned = [];
		const updates: Extract<ActInput<'facility_form.update'>, readonly unknown[]>[number][] = [];
		const attachments: Extract<
			ActInput<'facility_attachment.update'>,
			readonly unknown[]
		>[number][] = [];
		const failures = [];
		for (const f of form) {
			const formAttachments = attachmentsByForm.get(f.id) ?? [];
			if (formAttachments.length === 0) return yield* ctx.refuse('errors.form_no_attachments');
			const extracted = yield* Effect.gen(function* () {
				const readings: { kind: string; read: ValueOf<typeof READ> }[] = [];
				const read_attachments: Extract<
					ActInput<'facility_attachment.update'>,
					readonly unknown[]
				>[number][] = [];
				for (const attachment of formAttachments) {
					const known = attachment.kind !== 'other';
					let kind: (typeof KINDS)[number] = attachment.kind;
					let printed: readonly Printed[] | undefined;
					// ponytail: an attachment that reads as `other` is read again on each run; few forms carry one.
					if (!known || (FILLS.includes(kind) && !readings.some((r) => r.kind === kind))) {
						const source = yield* documentSource(attachment.file, 'facility_form_read', ctx);
						const read = yield* ctx.ai.sys_2.infer({
							mode: 'multi',
							label: `facility form · ${attachment.kind}`,
							system:
								'Read only this document. Copy what is printed; never guess or return bank account numbers.',
							prompt: `${known ? `This attachment is a ${attachment.kind}.` : "First set kind: purchase_order (our purchase order to the supplier), proforma (the supplier's proforma invoice), customer_po (our customer's purchase order to us), planning_detail (a sales or shipment plan), or other."} For a purchase_order, extract the supplier PO fields. For a proforma, extract only supplier_payment_terms, currency and total_amount. For a customer_po, extract only customer_po_number and customer. Leave unrelated fields empty. ${CITE} Use the attached page images for scanned text.\n\n${source.text}`,
							files: source.files,
							output: READ
						});
						kind = known ? kind : (read.kind ?? 'other');
						printed = read.printed ?? [];
						if (FILLS.includes(kind) && !readings.some((r) => r.kind === kind))
							readings.push({ kind, read });
					}
					if (kind !== attachment.kind || attachment.title === null || printed !== undefined)
						read_attachments.push({
							target: attachment,
							set: {
								kind,
								title: attachment.title ?? attachment.file.name,
								...(printed === undefined ? {} : { printed })
							}
						});
				}
				return { readings, read_attachments };
			}).pipe(Effect.result);
			if (Result.isFailure(extracted)) {
				updates.push({
					target: targetOf(f),
					set: { read_status: 'failed', read_note: null }
				});
				failures.push(extracted.failure);
				continue;
			}
			const { readings } = extracted.success;
			attachments.push(...extracted.success.read_attachments);
			const po = readings.find((r) => r.kind === 'purchase_order')?.read;
			const proforma = readings.find((r) => r.kind === 'proforma')?.read;
			const customer = readings.find((r) => r.kind === 'customer_po')?.read;
			const notes = [
				'Filled empty fields from the latest attachment of each kind; check them against the documents.'
			];
			if (f.po_number !== null && po?.po_number != null && po.po_number !== f.po_number)
				notes.push(
					'The attached PO number differs from this form. Check the PO number before linking it.'
				);
			if (f.currency !== null && po?.currency != null && po.currency !== f.currency)
				notes.push(
					`The PO currency is ${po.currency}; the form currency is ${f.currency}. Review the currency.`
				);
			const facility: 'lc' | 'tt' | null =
				po?.payment_terms == null
					? null
					: /\bL\/?C\b|LETTER OF CREDIT/i.test(po.payment_terms)
						? 'lc'
						: 'tt';
			if (f.facility_required !== null && facility !== null && facility !== f.facility_required)
				notes.push('The PO payment terms differ from the selected facility. Review T/T versus LC.');
			const amount = f.amount ?? po?.total_amount;
			const currency = f.currency ?? po?.currency;
			if (
				proforma?.total_amount != null &&
				amount != null &&
				!BigDecimal.equals(decimal(proforma.total_amount), decimal(amount))
			)
				notes.push('The proforma total differs from the PO amount.');
			if (proforma?.currency != null && currency != null && proforma.currency !== currency)
				notes.push('The proforma currency differs from the PO currency.');
			const po_number = f.po_number ?? po?.po_number ?? null;
			const facility_required: 'lc' | 'tt' | null = blank(f.facility_required, facility);
			planned.push({ f, po, proforma, customer, facility_required, notes, po_number });
		}
		const lookupPoNumbers = [
			...new Set(
				planned.flatMap(({ f, po_number }) =>
					po_number === null || f.purchase_order !== null ? [] : [po_number]
				)
			)
		];
		const poRows =
			lookupPoNumbers.length === 0
				? []
				: (yield* ctx.query({
						purchase_order: {
							where: { po_number: { in: lookupPoNumbers } },
							fields: ['po_number'],
							limit: lookupPoNumbers.length
						}
					})).purchase_order.rows;
		const poByNumber = new Map(poRows.map((row) => [row.po_number, row.id]));
		for (const { f, po, proforma, customer, facility_required, notes, po_number } of planned)
			updates.push({
				target: targetOf(f),
				set: {
					po_number,
					po_date: blank(f.po_date, po?.po_date),
					ship_date: blank(f.ship_date, po?.ship_date),
					payment_terms: blank(f.payment_terms, po?.payment_terms),
					shipping_terms: blank(f.shipping_terms, po?.shipping_terms),
					requested_by: blank(f.requested_by, po?.requested_by),
					buyer: blank(f.buyer, po?.buyer),
					vendor: blank(f.vendor, po?.vendor),
					facility_required,
					currency: blank(f.currency, po?.currency),
					shipment_from: blank(f.shipment_from, po?.vendor_country?.toUpperCase()),
					shipment_to: blank(f.shipment_to, po?.consignee_country?.toUpperCase()),
					amount: blank(f.amount, po?.total_amount),
					remarks: blank(f.remarks, proforma?.supplier_payment_terms),
					customer_po_number: blank(f.customer_po_number, customer?.customer_po_number),
					purpose: blank(
						f.purpose,
						customer?.customer_po_number == null
							? null
							: `For ${customer.customer ?? 'the customer'} PO ${customer.customer_po_number}`
					),
					purchase_order:
						f.purchase_order ?? (po_number === null ? null : (poByNumber.get(po_number) ?? null)),
					read_status: notes.length > 1 ? 'differs' : 'checked',
					read_note: notes.join('\n')
				}
			});
		if (updates.length > 0)
			yield* ctx.act({
				'facility_form.update': updates,
				...(attachments.length === 0 ? {} : { 'facility_attachment.update': attachments })
			});
		if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
	}
});
