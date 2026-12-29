import type { AutomationCtx, Id } from '@norbital-ai/fuselage';

export function* documentApplied(
	document: Id<'bank_document'>,
	line: Id<'drawdown'>,
	doc_type: 'drawdown_advice' | 'settlement_advice',
	ctx: AutomationCtx
) {
	const bank_document = yield* ctx.query.bank_document({
		name: 'row',
		where: { id: { eq: document } },
		limit: 1
	});
	return bank_document.rows.map((target) => ({
		target,
		set: { drawdown: line, doc_type, read_status: 'applied' as const }
	}));
}
