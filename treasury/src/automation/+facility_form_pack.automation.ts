import { automation } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { PDFDocument, PageSizes, ParseSpeeds, StandardFonts } from 'pdf-lib';

const escapeHtml = (value: string) =>
	value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const signOffHtml = (locale: 'en' | 'zh', poNumber: string | null) => {
	const copy =
		locale === 'zh'
			? {
					heading: '融资申请签批页',
					ref: poNumber === null ? '' : `采购订单号：${escapeHtml(poNumber)}`,
					roles: ['确认人', '审批人', '资金部签收'],
					name: '姓名',
					date: '日期',
					signature: '签名'
				}
			: {
					heading: 'Facility requisition sign-off',
					ref: poNumber === null ? '' : `PO reference: ${escapeHtml(poNumber)}`,
					roles: ['Affirmed by', 'Approved by', 'Acknowledged by Treasury'],
					name: 'Name',
					date: 'Date',
					signature: 'Signature'
				};
	const blocks = copy.roles
		.map(
			(role) => `<section style="margin-top:36px;padding-top:16px;border-top:1px solid #cbd5e1;">
				<h2 style="font-size:13pt;margin:0 0 28px 0;">${role}</h2>
				<div style="display:flex;gap:32px;margin-bottom:28px;font-size:10pt;">
					<div style="flex:1;">${copy.name}: <span style="display:inline-block;width:70%;border-bottom:1px solid #334155;">&nbsp;</span></div>
					<div style="flex:1;">${copy.date}: <span style="display:inline-block;width:70%;border-bottom:1px solid #334155;">&nbsp;</span></div>
				</div>
				<div style="font-size:10pt;">${copy.signature}: <span style="display:inline-block;width:82%;border-bottom:1px solid #334155;">&nbsp;</span></div>
			</section>`
		)
		.join('');
	return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>@page{size:A4;margin:20mm;}body{font-family:system-ui,-apple-system,"Noto Sans SC",sans-serif;color:#0f172a;margin:0;}</style></head><body><h1 style="font-size:18pt;margin:0 0 6px 0;">${copy.heading}</h1>${copy.ref ? `<p style="font-size:10pt;color:#475569;margin:0 0 12px 0;">${copy.ref}</p>` : ''}${blocks}</body></html>`;
};

export default automation({
	description: 'automations.facility_form_pack.description',
	input: {
		form: { kind: 'rows', of: 'facility_form' },
		locale: { kind: 'enum', values: ['en', 'zh'], optional: true }
	},
	output: {
		kind: 'object',
		fields: { file: { kind: 'file', accept: ['application/pdf'], max: '4MiB' } }
	},
	policies: ['facility_forms'],
	starters: ['treasury', 'finance', 'purchasing', 'viewer'],
	run: function* ({ form, locale }, ctx) {
		const f = form[0];
		if (f === undefined || form.length !== 1) return yield* ctx.refuse('errors.one_form');
		const facility_attachment = yield* ctx.query.facility_attachment({
			name: 'row',
			where: { form: { eq: f.id } },
			order_by: { created_at: 'asc' }
		});
		const cover = yield* ctx.convert.record('facility_form', f.id, { to: 'pdf' });
		const signOffRef = yield* ctx.convert
			.document(
				{ html: signOffHtml(locale ?? 'en', f.po_number) },
				{ to: 'pdf', name: 'sign-off.pdf', for: 'facility_form_pack' }
			)
			.pipe(Effect.catchTag('Unavailable', () => Effect.succeed(null)));
		const signOffBytes = signOffRef === null ? null : yield* ctx.files.get(signOffRef);
		const attachments = [];
		let held = cover.bytes.byteLength + (signOffBytes?.byteLength ?? 0);
		for (const attachment of facility_attachment.rows) {
			const bytes = yield* ctx.files.get(attachment.file);
			held += bytes.byteLength;
			if (held > 4 * 1024 * 1024) return yield* ctx.refuse('errors.pack_large');
			attachments.push({
				name: attachment.title ?? attachment.file.name,
				mime: attachment.file.mime,
				bytes
			});
		}
		const bytes = yield* pdfPack(cover.bytes, signOffBytes, attachments).pipe(
			Effect.catchTag('PdfPackFailure', (error) =>
				ctx.refuse('errors.pack_failed', { values: { file: error.file, detail: error.detail } })
			)
		);
		if (bytes.byteLength > 4 * 1024 * 1024) return yield* ctx.refuse('errors.pack_large');
		const file = yield* ctx.files.put(bytes, {
			name: `Facility form-${f.po_number ?? 'draft'}-pack.pdf`,
			mime: 'application/pdf',
			for: 'facility_form_pack'
		});
		return { file };
	}
});

class PdfPackFailure extends Schema.TaggedError<PdfPackFailure>()('PdfPackFailure', {
	file: Schema.String,
	detail: Schema.String
}) {}

const pdfPack = (
	cover: Uint8Array,
	signOff: Uint8Array | null,
	attachments: readonly {
		readonly name: string;
		readonly mime: string;
		readonly bytes: Uint8Array;
	}[]
) => {
	let current = 'printed form';
	return Effect.tryPromise({
		try: async () => {
			const result = await PDFDocument.create();
			const append = async (bytes: Uint8Array) => {
				const source = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
				for (const page of await result.copyPages(source, source.getPageIndices()))
					result.addPage(page);
			};
			await append(cover);
			if (signOff !== null) {
				await append(signOff);
			} else {
				const signature = result.addPage(PageSizes.A4);
				const font = await result.embedFont(StandardFonts.Helvetica);
				signature.drawText('Facility requisition sign-off', { x: 40, y: 785, size: 18, font });
				for (const [i, title] of [
					'Affirmed by',
					'Approved by',
					'Acknowledged by Treasury'
				].entries()) {
					const y = 690 - i * 190;
					signature.drawText(title, { x: 40, y, size: 12, font });
					signature.drawText('Name: ____________________    Date: ____________________', {
						x: 40,
						y: y - 45,
						size: 10,
						font
					});
					signature.drawText('Signature: ___________________________________________', {
						x: 40,
						y: y - 90,
						size: 10,
						font
					});
				}
			}
			for (const attachment of attachments) {
				current = attachment.name;
				if (attachment.mime === 'application/pdf') await append(attachment.bytes);
				else {
					const image =
						attachment.mime === 'image/png'
							? await result.embedPng(attachment.bytes)
							: await result.embedJpg(attachment.bytes);
					const page = result.addPage(PageSizes.A4);
					const scale = Math.min(
						(page.getWidth() - 80) / image.width,
						(page.getHeight() - 80) / image.height
					);
					const width = image.width * scale,
						height = image.height * scale;
					page.drawImage(image, {
						x: (page.getWidth() - width) / 2,
						y: (page.getHeight() - height) / 2,
						width,
						height
					});
				}
			}
			return await result.save({ objectsPerTick: Infinity });
		},
		catch: (error) =>
			new PdfPackFailure({
				file: current,
				detail: error instanceof Error ? error.message : String(error)
			})
	});
};
