// Direct-import formal verification of spreadsheet cell code normalization (`./+service.ts`).
import { codeNamed } from './+service.ts';

type TypedVariant = 'ANNUAL_LEAVE' | ' annual-leave ' | 'Annual  Leave!' | 'UNKNOWN_CODE';

let variant: TypedVariant = 'ANNUAL_LEAVE';
let hasCatalog = true;

export function setCodeVariant(nextVariant: TypedVariant, nextCatalog: boolean) {
	variant = nextVariant;
	hasCatalog = nextCatalog;
}

/** `codeNamed` resolves case/punctuation variants to the canonical code and falls back verbatim when unmatched. */
export function codeNormalizationSound() {
	const codes = hasCatalog ? (['ANNUAL_LEAVE', 'MEDICAL_LEAVE'] as const) : ([] as const);
	const resolved = codeNamed(codes, variant);
	if (!hasCatalog || variant === 'UNKNOWN_CODE') return resolved === variant;
	return resolved === 'ANNUAL_LEAVE' && codeNamed(codes, resolved) === resolved;
}
