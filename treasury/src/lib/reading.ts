import type { PageContext } from '@norbital-ai/fuselage/page';
import type { use_act } from '@norbital-ai/ui';
import { Effect } from 'effect';
import type { ReadDocument } from '../service/attention/+service.js';

export type { ReadDocument };

/**
 * Reads a document again. One still waiting (and every order and financing request, read from documents of their own)
 * starts its reader; any other goes back to waiting, and its model's effect schedules the reader. The record shows how
 * the reading ends, so the run's own words for a failure are never toasted.
 */
export function readAgain(ctx: PageContext, act: ReturnType<typeof use_act>, doc: ReadDocument) {
	const asked = { saved: ctx.t('app.reading.started') };
	if (doc.model === 'facility_form') {
		const runner = ctx.with({ run: ['facility_form_read'] });
		if (runner === null) return;
		return act.run(Effect.asVoid(runner.run('facility_form_read', { form: [doc.id] })), asked);
	}
	if (doc.model === 'purchase_order') {
		const runner = ctx.with({ run: ['purchase_order_read'] });
		if (runner === null) return;
		return act.run(Effect.asVoid(runner.run('purchase_order_read', { po: [doc.id] })), asked);
	}
	const waiting = doc.read_status === 'uploaded';
	const set = { read_status: 'uploaded', read_note: null } as const;
	switch (doc.model) {
		case 'bank_document': {
			if (waiting) {
				const runner = ctx.with({ run: ['bank_document_read'] });
				if (runner === null) return;
				return act.run(
					Effect.asVoid(runner.run('bank_document_read', { advice: [doc.id] })),
					asked
				);
			}
			const writer = ctx.with({ update: { bank_document: ['read_status', 'read_note'] } });
			if (writer === null) return;
			return act.run(
				writer.update.bank_document([{ target: { id: doc.id, revision: doc.revision }, set }]),
				asked
			);
		}
		case 'fx_document': {
			if (waiting) {
				const runner = ctx.with({ run: ['fx_document_read'] });
				if (runner === null) return;
				return act.run(
					Effect.asVoid(runner.run('fx_document_read', { document: [doc.id] })),
					asked
				);
			}
			const writer = ctx.with({ update: { fx_document: ['read_status', 'read_note'] } });
			if (writer === null) return;
			return act.run(
				writer.update.fx_document([{ target: { id: doc.id, revision: doc.revision }, set }]),
				asked
			);
		}
		case 'fx_proposal': {
			if (waiting) {
				const runner = ctx.with({ run: ['fx_proposal_read'] });
				if (runner === null) return;
				return act.run(
					Effect.asVoid(runner.run('fx_proposal_read', { proposal: [doc.id] })),
					asked
				);
			}
			const writer = ctx.with({ update: { fx_proposal: ['read_status', 'read_note'] } });
			if (writer === null) return;
			return act.run(
				writer.update.fx_proposal([{ target: { id: doc.id, revision: doc.revision }, set }]),
				asked
			);
		}
	}
}
