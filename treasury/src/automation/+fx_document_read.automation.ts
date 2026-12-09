import { automation, new_id, type ActInput, type Id } from '@norbital-ai/fuselage';
import { Effect, Result } from 'effect';
import { CITE, PRINTED, documentSource } from '../lib/documents.js';
import { dealFrom, FX_READ, refKey } from '../lib/fx.js';

const SYSTEM = [
	'You read FX hedge documents from banks: term sheets, confirmations, fixing or termination notices and letters.',
	'Copy what is printed; never calculate, never work a spot or forward out from forward points, and leave a field empty rather than guess.',
	'pair is six letters, the base currency first (USDSGD is one USD in SGD); side is whether the company (the bank client) sells or buys the base currency.',
	'Give every fixing, expiry or valuation date with its settlement date; a first firm leg with no fixing date uses its settlement date for both.',
	'target is in quote currency per unit of base: 100 pips is 0.0100 on USD/SGD and 1.00 on USD/JPY; leveraged_notional is an amount, so a leverage of 2x on 300k is 600000.',
	'knock_out_type is continuous when the knock-out can trigger at any time, at_expiry when only on a fixing date.',
	'firm is false for a fixing that happens only if a condition is met; copy that condition word for word.',
	'termination_date is the date an early-termination notice takes effect. For a fixing notice, include each fixing_date and its printed fixing_rate in fixings; other notices and letters usually have no fixings.',
	'Never return account, card or customer numbers. List every field you are unsure of in `uncertain`.'
].join(' ');

/**
 * Reads uploaded hedge documents, scheduled for each upload; without `document` (the seed's first admission) every
 * document still waiting. A document is kept with the deal of the same bank and reference (letters and digits
 * only), else the same bank, pair and trade date when one of the two has no reference. An unmatched term sheet or
 * confirmation becomes a deal to confirm; a termination notice sets its deal's end date if none is set, and a fixing
 * notice the bank's rate on a fixing that has none.
 */
export default automation({
	description: 'Read FX hedge documents and keep each with its deal.',
	input: { document: { kind: 'ref', to: 'fx_document', many: true, optional: true } },
	policies: ['fx_reader'],
	run: function* ({ document }, ctx) {
		const { fx_document, bank } = yield* ctx.query({
			fx_document: {
				where: document == null ? { read_status: { eq: 'uploaded' } } : { id: { in: document } },
				fields: ['revision', 'bank', 'deal', 'kind', 'file'],
				limit: 100
			},
			bank: { fields: ['code', 'name'], limit: 200 }
		});
		const banks = bank.rows.map((b) => `${b.code}: ${b.name}`).join('\n');
		const failures = [];
		const dealCreates: Extract<ActInput<'fx_deal.create'>, readonly unknown[]>[number][] = [];
		const dealUpdates: Extract<ActInput<'fx_deal.update'>, readonly unknown[]>[number][] = [];
		const docUpdates: Extract<ActInput<'fx_document.update'>, readonly unknown[]>[number][] = [];
		const readings = [];
		for (const doc of fx_document.rows) {
			const parsed = yield* Effect.gen(function* () {
				const source = yield* documentSource(doc.file, 'fx_document_read', ctx);
				return yield* ctx.ai.sys_2.infer({
					mode: 'multi',
					label: 'fx document',
					system: SYSTEM,
					prompt: `Read this document. Set bank_code to the issuing bank's code from this list, or leave it empty:\n${banks}\n${CITE} Its parsed text follows; use the attached page images for scanned text.\n\n${source.text}`,
					files: source.files,
					output: { ...FX_READ, fields: { ...FX_READ.fields, printed: PRINTED } }
				});
			}).pipe(Effect.result);
			if (Result.isFailure(parsed)) {
				docUpdates.push({
					target: doc,
					set: { read_status: 'failed', read_note: null }
				});
				failures.push(parsed.failure);
				continue;
			}
			const { printed, ...read } = parsed.success;
			readings.push({
				doc,
				read,
				printed,
				bankId:
					doc.bank ?? bank.rows.find((b) => refKey(b.code) === refKey(read.bank_code))?.id ?? null,
				refs: [read.bank_reference, ...(read.other_references ?? [])]
					.map(refKey)
					.filter((k) => k.length > 0),
				...dealFrom(read)
			});
		}
		// what each reading is matched on
		const wanted = readings.map((r) => ({
			bank: r.bankId,
			refs: r.refs,
			pair: r.pair,
			trade_date: r.read.trade_date ?? null,
			referenced: r.read.bank_reference != null
		}));
		// every deal to confirm or live, in one keyset scan, against each reading: the bank's deals (any bank's when
		// unread) of the same reference, else of the same pair and trade date when one of the two has no reference
		type Hits = {
			readonly byRef: readonly Id<'fx_deal'>[];
			readonly byTrade: readonly Id<'fx_deal'>[];
		};
		const hits =
			wanted.length === 0
				? []
				: yield* ctx.query(
						{
							fx_deal: {
								where: { status: { in: ['draft', 'live'] } },
								fields: ['bank', 'bank_reference', 'pair', 'trade_date'],
								documents: { fields: ['bank_reference'] },
								limit: 1000
							}
						},
						function* (rows, { acc }) {
							return acc.map((found, i): Hits => {
								const r = wanted[i];
								if (r === undefined) return found;
								const scoped = rows.filter((d) => r.bank === null || d.bank === r.bank);
								return {
									byRef: [
										...found.byRef,
										...scoped
											.filter((d) =>
												[d.bank_reference, ...d.documents.map((x) => x.bank_reference)].some(
													(ref) => r.refs.includes(refKey(ref))
												)
											)
											.map((d) => d.id)
									],
									byTrade: [
										...found.byTrade,
										...scoped
											.filter(
												(d) =>
													r.pair !== null &&
													r.trade_date !== null &&
													d.pair === r.pair &&
													d.trade_date === r.trade_date &&
													(!r.referenced || d.bank_reference === null)
											)
											.map((d) => d.id)
									]
								};
							});
						},
						{ initial: wanted.map((): Hits => ({ byRef: [], byTrade: [] })) }
					);
		const matches = readings.map((r, i) => {
			const found = hits[i];
			return (
				r.doc.deal ??
				(found?.byRef.length === 1
					? found.byRef[0]
					: found?.byTrade.length === 1
						? found.byTrade[0]
						: undefined) ??
				null
			);
		});
		for (const [i, r] of readings.entries()) {
			const matched = matches[i] ?? null;
			const kind = r.doc.kind === 'other' ? (r.read.kind ?? 'other') : r.doc.kind;
			const trade = kind === 'term_sheet' || kind === 'confirmation';
			const fresh = matched === null && trade && r.pair !== null ? new_id('fx_deal') : null;
			if (fresh !== null && r.pair !== null)
				dealCreates.push({
					id: fresh,
					bank: r.bankId,
					pair: r.pair,
					status: 'draft' as const,
					...r.terms,
					fixings: r.fixings
				});
			docUpdates.push({
				target: r.doc,
				set: {
					kind,
					bank: r.bankId,
					deal: matched ?? fresh,
					bank_reference: r.read.bank_reference ?? null,
					trade_date: r.read.trade_date ?? null,
					signed: r.read.signed ?? null,
					extracted: r.read,
					printed: r.printed ?? null,
					read_status:
						matched !== null || fresh !== null ? ('filed' as const) : ('checked' as const),
					read_note: null
				}
			});
		}
		// what a notice changes on its deal, still to confirm or live and of the notice's bank: when it ended, and the
		// bank's rate on a fixing date that has one fixing and no rate yet
		const notified = [...new Set(matches.filter((id) => id !== null))];
		const deals =
			notified.length === 0
				? []
				: (yield* ctx.query({
						fx_deal: {
							where: { id: { in: notified }, status: { in: ['draft', 'live'] } },
							fields: ['revision', 'bank', 'ended_on'],
							fixings: { fields: ['revision', 'fixing_date', 'fixing_rate'] },
							limit: notified.length
						}
					})).fx_deal.rows;
		for (const deal of deals) {
			const notices = readings.filter(
				(r, i) => matches[i] === deal.id && (r.bankId === null || r.bankId === deal.bank)
			);
			const ended_on =
				deal.ended_on ??
				notices.find((r) => r.read.termination_date != null)?.read.termination_date ??
				null;
			const printed = notices.flatMap((r) => r.fixings);
			const fixings = deal.fixings.flatMap((target) => {
				const alone = deal.fixings.filter((f) => f.fixing_date === target.fixing_date).length === 1;
				const fixing_rate = printed.find(
					(f) => f.fixing_date === target.fixing_date && f.fixing_rate !== null
				)?.fixing_rate;
				return alone && target.fixing_rate === null && fixing_rate != null
					? [{ target, set: { fixing_rate } }]
					: [];
			});
			if (ended_on === deal.ended_on && fixings.length === 0) continue;
			dealUpdates.push({
				target: deal,
				set: { ended_on, ...(fixings.length === 0 ? {} : { fixings: { update: fixings } }) }
			});
		}
		if (dealCreates.length > 0 || dealUpdates.length > 0 || docUpdates.length > 0) {
			yield* ctx.act({
				...(dealCreates.length > 0 ? { 'fx_deal.create': dealCreates } : {}),
				...(dealUpdates.length > 0 ? { 'fx_deal.update': dealUpdates } : {}),
				...(docUpdates.length > 0 ? { 'fx_document.update': docUpdates } : {})
			});
		}
		if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
	}
});
