import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { use_act } from '@norbital-ai/ui';
import { Effect } from 'effect';

type Reading<M extends 'bank_document' | 'fx_document' | 'fx_proposal'> = {
	readonly model: M;
	readonly id: Id<M>;
	readonly revision: number;
	readonly read_status: string;
};
/** A document a page can send back to its reader, and where its last reading stands. */
export type ReadDocument =
	| { readonly model: 'facility_form'; readonly id: Id<'facility_form'> }
	| { readonly model: 'purchase_order'; readonly id: Id<'purchase_order'> }
	| Reading<'bank_document'>
	| Reading<'fx_document'>
	| Reading<'fx_proposal'>;

/**
 * Reads a document again. One still waiting (and every order and financing request, read from documents of their own)
 * starts its reader; any other goes back to waiting, and its model's effect schedules the reader. The record shows how
 * the reading ends, so the run's own words for a failure are never toasted.
 */
export function readAgain(ctx: PageContext, act: ReturnType<typeof use_act>, doc: ReadDocument) {
	const asked = { saved: ctx.t('app.reading.started') };
	if (doc.model === 'facility_form')
		return act.run(Effect.asVoid(ctx.run('facility_form_read', { form: [doc.id] })), asked);
	if (doc.model === 'purchase_order')
		return act.run(Effect.asVoid(ctx.run('purchase_order_read', { po: [doc.id] })), asked);
	const waiting = doc.read_status === 'uploaded';
	const set = { read_status: 'uploaded', read_note: null } as const;
	switch (doc.model) {
		case 'bank_document':
			return waiting
				? act.run(Effect.asVoid(ctx.run('bank_document_read', { advice: [doc.id] })), asked)
				: act.run(
						ctx.act({
							'bank_document.update': [{ target: { id: doc.id, revision: doc.revision }, set }]
						}),
						asked
					);
		case 'fx_document':
			return waiting
				? act.run(Effect.asVoid(ctx.run('fx_document_read', { document: [doc.id] })), asked)
				: act.run(
						ctx.act({
							'fx_document.update': [{ target: { id: doc.id, revision: doc.revision }, set }]
						}),
						asked
					);
		case 'fx_proposal':
			return waiting
				? act.run(Effect.asVoid(ctx.run('fx_proposal_read', { proposal: [doc.id] })), asked)
				: act.run(
						ctx.act({
							'fx_proposal.update': [{ target: { id: doc.id, revision: doc.revision }, set }]
						}),
						asked
					);
	}
}
