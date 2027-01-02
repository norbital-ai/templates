import { automation, type WriteInput, type ValueOf } from '@norbital-ai/fuselage';
import { cmpDecimal } from '@norbital-ai/fuselage/pure';
import { Effect, Result } from 'effect';
import { decimal } from '../service/calculations/+service.ts';
import { CITE, PRINTED, blank, type Printed } from '../service/documents/+service.js';
import { documentSource } from '../service/documents/io.js';
import { encodeNote } from '../service/notes/+service.ts';

const KINDS = ['purchase_order', 'proforma', 'customer_po', 'planning_detail', 'other'] as const;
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

export default automation({
	description: 'automations.facility_form_read.description',
	concurrency: { max: 4 },
	input: { form: { kind: 'rows', of: 'facility_form' } },
	policies: ['facility_forms'],
	starters: ['treasury', 'purchasing'],
	run: function* ({ form }, ctx) {
		const facility_form = yield* ctx.query.facility_form({
			name: 'row',
			where: { id: { in: form.map((f) => f.id) } }
		});
		const ownerByForm = new Map(facility_form.rows.map((r) => [r.id, r.created_by]));
		if (ctx.trigger.kind === 'person') {
			const starter = ctx.starter;
			if (starter === null) return yield* ctx.refuse('errors.form_owner');
			if (!starter.policies.includes('treasury') && starter.policies.includes('purchasing')) {
				const away = form.findIndex((f) => ownerByForm.get(f.id) !== starter.id);
				if (away >= 0) return yield* ctx.refuse('errors.form_owner', { row: away });
			}
		}
		const allAttachments = yield* ctx.query.facility_attachment({
			name: 'row',
			where: { form: { in: form.map((f) => f.id) } },
			order_by: [{ created_at: 'desc' }, { kind: 'asc' }],
			limit: Math.max(500, form.length * 50)
		});
		const attachmentsByForm = new Map<string, (typeof allAttachments.rows)[number][]>();
		for (const att of allAttachments.rows) {
			const list = attachmentsByForm.get(att.form) ?? [];
			list.push(att);
			attachmentsByForm.set(att.form, list);
		}
		const failed = form.filter((f) => f.read_status === 'failed');
		const waiting =
			failed.length === 0
				? []
				: (yield* ctx.update.facility_form(
						failed.map((target) => ({
							target,
							set: { read_status: 'uploaded' as const }
						}))
					)).records;
		const targetOf = (f: (typeof form)[number]) => ({
			id: f.id,
			revision: waiting.find((one) => one.id === f.id)?.revision ?? f.revision
		});
		const planned = [];
		const updates: Extract<WriteInput<'facility_form.update'>, readonly unknown[]>[number][] = [];
		const attachments: Extract<
			WriteInput<'facility_attachment.update'>,
			readonly unknown[]
		>[number][] = [];
		const failures = [];
		for (const f of form) {
			const formAttachments = attachmentsByForm.get(f.id) ?? [];
			if (formAttachments.length === 0) return yield* ctx.refuse('errors.form_no_attachments');
			const extracted = yield* Effect.gen(function* () {
				const readings: { kind: string; read: ValueOf<typeof READ> }[] = [];
				const read_attachments: Extract<
					WriteInput<'facility_attachment.update'>,
					readonly unknown[]
				>[number][] = [];
				for (const attachment of formAttachments) {
					const known = attachment.kind !== 'other';
					const alreadyClassifiedOther = attachment.kind === 'other' && attachment.printed !== null;
					let kind: (typeof KINDS)[number] = attachment.kind;
					let printed: readonly Printed[] | undefined;
					if (
						!alreadyClassifiedOther &&
						(!known || (FILLS.includes(kind) && !readings.some((r) => r.kind === kind)))
					) {
						const source = yield* documentSource(attachment.file, 'facility_form_read', ctx);
						const read = yield* ctx.ai.sys_2.infer({
							mode: 'single',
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
			const notes = [encodeNote('notes.form_filled')];
			if (f.po_number !== null && po?.po_number != null && po.po_number !== f.po_number)
				notes.push(encodeNote('notes.form_po_differs'));
			if (f.currency !== null && po?.currency != null && po.currency !== f.currency)
				notes.push(
					encodeNote('notes.form_currency_differs', { po: po.currency, form: f.currency })
				);
			const facility: 'lc' | 'tt' | null =
				po?.payment_terms == null
					? null
					: /\bL\/?C\b|LETTER OF CREDIT/i.test(po.payment_terms)
						? 'lc'
						: 'tt';
			if (f.facility_required !== null && facility !== null && facility !== f.facility_required)
				notes.push(encodeNote('notes.form_facility_differs'));
			const amount = f.amount ?? po?.total_amount;
			const currency = f.currency ?? po?.currency;
			if (
				proforma?.total_amount != null &&
				amount != null &&
				cmpDecimal(decimal(proforma.total_amount), decimal(amount)) !== 0
			)
				notes.push(encodeNote('notes.form_proforma_total'));
			if (proforma?.currency != null && currency != null && proforma.currency !== currency)
				notes.push(encodeNote('notes.form_proforma_currency'));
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
				: (yield* ctx.query.purchase_order({
						name: 'row',
						where: { po_number: { in: lookupPoNumbers } },
						limit: lookupPoNumbers.length
					})).rows;
		for (const { f, po, proforma, customer, facility_required, notes, po_number } of planned) {
			const formOwner = ownerByForm.get(f.id);
			const matchedPoId =
				po_number === null
					? null
					: (poRows.find(
							(row) =>
								row.po_number === po_number && (formOwner == null || row.created_by === formOwner)
						)?.id ?? null);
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
							: customer.customer == null
								? `PO ${customer.customer_po_number}`
								: `${customer.customer} · PO ${customer.customer_po_number}`
					),
					purchase_order: f.purchase_order ?? matchedPoId,
					read_status: notes.length > 1 ? 'differs' : 'checked',
					read_note: notes.join('\n')
				}
			});
		}
		if (updates.length > 0)
			yield* ctx.transaction([
				ctx.update.facility_form(updates),
				...(attachments.length === 0 ? [] : [ctx.update.facility_attachment(attachments)])
			]);
		if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
	}
});
