// Direct-import formal verification of Treasury advice completeness and stage charge replacement (`./+service.ts`).
import {
	ADVICE_NEEDS,
	adviceComplete,
	gives,
	missingAdviceFields,
	replaceStage,
	type AdviceShape
} from './+service.ts';

type DocType = 'drawdown_advice' | 'settlement_advice' | 'other';
type Stage = 'drawdown' | 'settlement';

let docType: DocType = 'drawdown_advice';
let completeFields = true;
let replaceTarget: Stage = 'settlement';

export function setChargeCase(nextDoc: DocType, full: boolean, stage: Stage) {
	docType = nextDoc;
	completeFields = full;
	replaceTarget = stage;
}

/** Advice completeness agrees with `gives`, and `replaceStage` deletes only rows matching the target stage. */
export function chargesAndAdviceSound() {
	const shape: AdviceShape =
		docType === 'other'
			? { doc_type: 'other' }
			: {
					doc_type: docType,
					bank_reference: completeFields ? 'REF-1' : null,
					start_date: completeFields ? '2026-06-01' : null,
					due_date: '2026-06-30',
					principal: completeFields ? '1000.00' : null,
					interest_amount: completeFields ? '12.50' : null
				};
	const missing = missingAdviceFields(docType, shape);
	const isComplete = adviceComplete(docType, shape);
	if (docType === 'other' && (isComplete || missing.length !== 0)) return false;
	if (docType !== 'other' && completeFields && !isComplete) return false;
	if (docType !== 'other' && !completeFields && isComplete) return false;
	if (
		docType === 'drawdown_advice' &&
		shape.doc_type === 'drawdown_advice' &&
		gives(shape, ADVICE_NEEDS.drawdown_advice) !== isComplete
	) {
		return false;
	}

	const replaced = replaceStage(
		[
			{ id: 'c1', revision: 1, stage: 'drawdown' },
			{ id: 'c2', revision: 1, stage: 'settlement' }
		],
		replaceTarget,
		[{ charge_type: 'swift', amount: '25.00' }]
	);
	return (
		replaced.delete.length === 1 &&
		replaced.delete[0]?.stage === replaceTarget &&
		replaced.create.length === 1 &&
		replaced.create[0]?.stage === replaceTarget
	);
}
