import { automation, type WriteInput } from '@norbital-ai/fuselage';
import { Effect, Result } from 'effect';
import { ADVICE } from '../service/charges/+service.ts';
import { CITE, PRINTED } from '../service/documents/+service.js';
import { documentSource } from '../service/documents/io.js';

const key = (value: string | null | undefined) =>
	(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const INFER_EXTRA = {
	bank_code: { kind: 'text', optional: true },
	advice_date: { kind: 'date', optional: true },
	printed: PRINTED
} as const;

const ADVICE_INFER = {
	kind: 'union',
	by: 'doc_type',
	arms: {
		drawdown_advice: { ...ADVICE.arms.drawdown_advice, ...INFER_EXTRA },
		settlement_advice: { ...ADVICE.arms.settlement_advice, ...INFER_EXTRA },
		other: { ...ADVICE.arms.other, ...INFER_EXTRA }
	}
} as const;

export default automation({
	description: 'automations.bank_document_read.description',
	concurrency: { max: 4 },
	input: { advice: { kind: 'ref', to: 'bank_document', many: true, optional: true } },
	policies: ['bank_advices'],
	starters: ['treasury'],
	run: function* ({ advice }, ctx) {
		const { bank_document, bank } = yield* Effect.all(
			{
				bank_document: ctx.query.bank_document({
					name: 'row',
					where: advice == null ? { read_status: { eq: 'uploaded' } } : { id: { in: advice } },
					limit: 100
				}),
				bank: ctx.query.bank({ name: 'codes', limit: 200 })
			},
			{ concurrency: 'unbounded' }
		);
		const banks = bank.rows.map((b) => `${b.code}: ${b.name}`).join('\n');
		const openDrawdowns: {
			readonly id: (typeof bank_document.rows)[number]['drawdown'] & string;
			readonly bank_reference: string | null;
			readonly lc_number: string | null;
			readonly bill_number: string | null;
			readonly currency: string;
			readonly facility: {
				readonly name: string;
				readonly bank: {
					readonly id: (typeof bank.rows)[number]['id'];
					readonly code: string;
				} | null;
			} | null;
			readonly invoices: readonly { readonly bank_bill_number: string | null }[];
		}[] = [];
		if (bank_document.rows.some((doc) => doc.drawdown === null)) {
			yield* ctx.query.drawdown(
				{
					name: 'default',
					where: { status: { in: ['earmarked', 'applied', 'active', 'unclear'] } },
					limit: 1000,
					omit: ['supplier', 'converted_from', 'charges', 'documents', 'financings']
				},
				function* (batch) {
					openDrawdowns.push(...batch);
				}
			);
		}
		const failures = [];
		const updates: Extract<WriteInput<'bank_document.update'>, readonly unknown[]>[number][] = [];
		for (const doc of bank_document.rows) {
			const parsed = yield* Effect.gen(function* () {
				const source = yield* documentSource(doc.file, 'bank_document_read', ctx);
				return yield* ctx.ai.sys_2.infer({
					mode: 'single',
					label: 'advice',
					system:
						'You read bank drawdown and settlement advices. Classify doc_type as drawdown_advice, settlement_advice or other from the document, never guess. Copy figures exactly as printed; never calculate. bill_number is the customer-side reference the bank quotes back (printed as Your ref, Old bill ref or Invoice no.). Leave a field empty rather than guess, and list every field you are unsure of in `uncertain`. Never return account numbers. Charges are in USD; leave a charge out when its USD amount is not printed.',
					prompt: `Read this advice. Set bank_code to the issuing bank's code from this list, or leave it empty:\n${banks}\nSet advice_date to the date the advice is issued. ${CITE} Its parsed text follows; use the attached page images for scanned text.\n\n${source.text}`,
					files: source.files,
					output: ADVICE_INFER
				});
			}).pipe(Effect.result);
			if (Result.isFailure(parsed)) {
				updates.push({
					target: doc,
					set: { read_status: 'failed', read_note: null }
				});
				failures.push(parsed.failure);
				continue;
			}
			const { bank_code, advice_date, printed, ...read } = parsed.success;
			const issuer = doc.bank ?? bank.rows.find((b) => key(b.code) === key(bank_code))?.id ?? null;
			const refs = [read.bank_reference, read.lc_number, read.bill_number]
				.map(key)
				.filter((k) => k.length >= 6);
			const matches =
				doc.drawdown !== null || refs.length === 0
					? []
					: openDrawdowns.filter(
							(d) =>
								(issuer === null || d.facility?.bank?.id === issuer) &&
								(read.currency == null || read.currency === d.currency) &&
								[
									d.bank_reference,
									d.lc_number,
									d.bill_number,
									...d.invoices.map((i) => i.bank_bill_number)
								].some((r) => refs.includes(key(r)) && key(r) !== '')
						);
			const match = matches.length === 1 ? matches[0] : undefined;
			updates.push({
				target: doc,
				set: {
					extracted: read,
					printed: printed ?? null,
					read_status: 'checked' as const,
					read_note: null,
					...(doc.doc_type === 'other' ? { doc_type: read.doc_type } : {}),
					advice_reference: doc.advice_reference ?? read.bank_reference ?? null,
					advice_date: doc.advice_date ?? advice_date ?? null,
					bank: issuer ?? match?.facility?.bank?.id ?? null,
					...(match === undefined ? {} : { drawdown: match.id })
				}
			});
		}
		if (updates.length > 0) {
			yield* ctx.update.bank_document(updates);
		}
		if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
	}
});
