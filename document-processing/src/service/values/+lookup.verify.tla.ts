// Direct-import formal verification of lookup comparator bounds (`listed`, `equal_to`, `at_most`, `at_least`, `within_percent`).
import { lookedUp, type PureLookup } from './+service.ts';

type CmpKind = PureLookup['compare'];
type ValKind = 'null' | 'bad_text' | '90' | '100' | '105' | '120';

let cmpKind: CmpKind = 'within_percent';
let valKind: ValKind = '105';
let hasEntry = true;

export function setLookupCase(cmp: CmpKind, val: ValKind, entryPresent: boolean) {
	cmpKind = cmp;
	valKind = val;
	hasEntry = entryPresent;
}

/** Lookup comparator enforces exact boundary rules (`listed`, `equal_to`, `at_most`, `at_least`, `within_percent`). */
export function lookupComparisonExact() {
	const value = valKind === 'null' ? null : valKind === 'bad_text' ? 'abc' : Number(valKind);
	const problem = lookedUp(
		{ compare: cmpKind, attribute: 'limit', percent: 10 },
		{ value, code: 'SKU1' },
		hasEntry ? { attributes: { limit: 100 } } : undefined
	);
	if (!hasEntry) return problem === 'not_listed';
	if (cmpKind === 'listed') return problem === null;
	if (value === null) return problem === 'no_value';
	if (valKind === 'bad_text') {
		return problem === (cmpKind === 'equal_to' ? 'different' : 'not_a_number');
	}
	const n = Number(valKind);
	if (cmpKind === 'equal_to') return problem === (n === 100 ? null : 'different');
	if (cmpKind === 'at_most') return problem === (n <= 100 ? null : 'too_high');
	if (cmpKind === 'at_least') return problem === (n >= 100 ? null : 'too_low');
	return problem === (Math.abs(n - 100) <= 10 ? null : 'too_far');
}
