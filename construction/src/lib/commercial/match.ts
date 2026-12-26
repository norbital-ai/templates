import type { Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { moneyStr, toDecimal, ZERO, type DecimalLike } from './decimal.js';

export type CommercialDocType = Row<'commercial_documents'>['doc_type'];
export type CommercialDocStatus = Row<'commercial_documents'>['status'];
export type MatchStatus = Row<'commercial_documents'>['match_status'];

export type MatchVerdict = {
	readonly match_status: MatchStatus;
	readonly match_notes: string | null;
};

export type ThreeWayMatchParent =
	| { readonly kind: 'unlinked' }
	| { readonly kind: 'cancelled' }
	| {
			readonly kind: 'linked';
			readonly total: DecimalLike;
			readonly sibling_total: DecimalLike;
	  };

export type MatchParentSummary = {
	readonly id: string;
	readonly status: CommercialDocStatus;
	readonly total_amount: DecimalLike;
};

export type MatchChildInput = {
	readonly id: string;
	readonly doc_type: CommercialDocType;
	readonly status: CommercialDocStatus;
	readonly total_amount: DecimalLike;
	readonly parent_document_id: string | null;
	readonly match_status?: MatchStatus;
	readonly match_notes?: string | null;
};

export function evaluateThreeWayMatch(input: {
	readonly doc_type: CommercialDocType;
	readonly total_amount: DecimalLike;
	readonly parent: ThreeWayMatchParent;
}): MatchVerdict {
	if (input.parent.kind === 'unlinked') {
		return { match_status: 'unmatched', match_notes: 'Not linked to a parent PO or DO.' };
	}
	if (input.parent.kind === 'cancelled') {
		return { match_status: 'unmatched', match_notes: 'Parent commitment is cancelled.' };
	}
	const parentAmt = toDecimal(input.parent.total);
	const cumulative = BigDecimal.sum(
		toDecimal(input.parent.sibling_total),
		toDecimal(input.total_amount)
	);
	if (BigDecimal.isGreaterThan(cumulative, parentAmt)) {
		return {
			match_status: 'variance',
			match_notes: `Cumulative ${input.doc_type} exceeds parent commitment by ${moneyStr(BigDecimal.subtract(cumulative, parentAmt))}.`
		};
	}
	if (BigDecimal.equals(cumulative, parentAmt)) {
		return { match_status: 'matched', match_notes: 'Fully matched to parent commitment.' };
	}
	return {
		match_status: 'partial',
		match_notes: `Partially matched (${moneyStr(BigDecimal.subtract(parentAmt, cumulative))} remaining on parent commitment).`
	};
}

export function reconcileThreeWayMatchGroup(input: {
	readonly parent: MatchParentSummary | null;
	readonly doc_type: CommercialDocType;
	readonly children: readonly MatchChildInput[];
	readonly overflowSiblingTotal?: DecimalLike;
}): ReadonlyMap<string, MatchVerdict> {
	const verdicts = new Map<string, MatchVerdict>();
	const active: MatchChildInput[] = [];
	for (const child of input.children) {
		if (child.status === 'cancelled' || child.parent_document_id === null) {
			verdicts.set(child.id, { match_status: 'unmatched', match_notes: null });
		} else {
			active.push(child);
		}
	}
	if (active.length === 0) return verdicts;

	if (input.parent === null) {
		const verdict: MatchVerdict = {
			match_status: 'unmatched',
			match_notes: 'Not linked to a parent PO or DO.'
		};
		for (const child of active) verdicts.set(child.id, verdict);
		return verdicts;
	}
	if (input.parent.status === 'cancelled') {
		const verdict: MatchVerdict = {
			match_status: 'unmatched',
			match_notes: 'Parent commitment is cancelled.'
		};
		for (const child of active) verdicts.set(child.id, verdict);
		return verdicts;
	}

	let cumulative = toDecimal(input.overflowSiblingTotal);
	for (const child of active) {
		cumulative = BigDecimal.sum(cumulative, toDecimal(child.total_amount));
	}
	const groupVerdict = evaluateThreeWayMatch({
		doc_type: input.doc_type,
		total_amount: BigDecimal.format(cumulative),
		parent: {
			kind: 'linked',
			total: input.parent.total_amount,
			sibling_total: BigDecimal.format(ZERO)
		}
	});
	for (const child of active) verdicts.set(child.id, groupVerdict);
	return verdicts;
}

export function reconcileThreeWayMatchGroups(input: {
	readonly parentsById: ReadonlyMap<string, MatchParentSummary>;
	readonly children: readonly MatchChildInput[];
	readonly overflowByGroup?: ReadonlyMap<string, DecimalLike>;
}): ReadonlyMap<string, MatchVerdict> {
	const verdicts = new Map<string, MatchVerdict>();
	const byGroup = new Map<
		string,
		{ parentId: string; docType: CommercialDocType; items: MatchChildInput[] }
	>();

	for (const child of input.children) {
		if (child.status === 'cancelled' || child.parent_document_id === null) {
			verdicts.set(child.id, { match_status: 'unmatched', match_notes: null });
			continue;
		}
		const key = `${child.parent_document_id}:${child.doc_type}`;
		const existing = byGroup.get(key);
		if (existing) existing.items.push(child);
		else
			byGroup.set(key, {
				parentId: child.parent_document_id,
				docType: child.doc_type,
				items: [child]
			});
	}

	for (const [key, group] of byGroup) {
		const groupVerdicts = reconcileThreeWayMatchGroup({
			parent: input.parentsById.get(group.parentId) ?? null,
			doc_type: group.docType,
			children: group.items,
			overflowSiblingTotal: input.overflowByGroup?.get(key)
		});
		for (const [id, verdict] of groupVerdicts) verdicts.set(id, verdict);
	}
	return verdicts;
}
