// Direct-import formal verification of Treasury document extraction fill helper and constants (`./+service.ts`).
import {
	CITE,
	DEFAULT_PO_DOCUMENT_KIND,
	MAX_SINGLE_INFER_FILES,
	PRINTED,
	blank
} from './+service.ts';

type CurrentState = 'null' | 'empty' | 'filled';
type IncomingState = 'null' | 'undefined' | 'value';

let currentState: CurrentState = 'null';
let incomingState: IncomingState = 'value';

export function setBlankCase(nextCurrent: CurrentState, nextIncoming: IncomingState) {
	currentState = nextCurrent;
	incomingState = nextIncoming;
}

/** `blank` fills only missing (`null` or `''`) fields with non-nullish values and never overwrites filled fields. */
export function blankFillAndConstantsSound() {
	const current = currentState === 'null' ? null : currentState === 'empty' ? '' : 'EXISTING';
	const incoming =
		incomingState === 'null' ? null : incomingState === 'undefined' ? undefined : 'EXTRACTED';
	const result = blank(current, incoming);

	const expected = (current === null || current === '') && incoming != null ? incoming : current;
	if (result !== expected) return false;
	if (currentState === 'filled' && result !== 'EXISTING') return false;
	if (incomingState !== 'value' && result !== current) return false;
	if (currentState !== 'filled' && incomingState === 'value' && result !== 'EXTRACTED')
		return false;

	return (
		DEFAULT_PO_DOCUMENT_KIND === 'purchase_order' &&
		MAX_SINGLE_INFER_FILES === 16 &&
		PRINTED.kind === 'object' &&
		PRINTED.many &&
		CITE.includes('printed')
	);
}
