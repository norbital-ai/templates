// Direct-import formal verification of shared contract constants and `settingsConstants` lookup flattening.
import {
	LAW_BLOCK_NAMES,
	ROUNDING_MODES,
	ROUNDING_MODE_NAMES,
	UNITS,
	settingsConstants
} from './+service.ts';
import type { JsonObject } from '../foundation/+service.ts';

type CapState = 'absent' | 'present';
type ConstantsState = 'none' | 'override';

let capState: CapState = 'absent';
let constantsState: ConstantsState = 'none';

export function setSettingsCase(cap: CapState, constants: ConstantsState) {
	capState = cap;
	constantsState = constants;
}

/** `settingsConstants` flattens `lookup.constants` over `lookup`, exposes `deduction_cap` (or `null`), and keeps tables total. */
export function settingsConstantsAndContractsSound() {
	const settings: JsonObject = {
		lookup:
			constantsState === 'override'
				? { base_rate: 10, constants: { base_rate: 25, ceiling: 5000 } }
				: { base_rate: 10 },
		...(capState === 'present' ? { deduction_cap: { share: 0.5, exempt_codes: ['EPF'] } } : {})
	};
	const view = settingsConstants(settings);
	const expectedRate = constantsState === 'override' ? 25 : 10;
	if (view.base_rate !== expectedRate) return false;
	if (constantsState === 'override' && view.ceiling !== 5000) return false;
	if (capState === 'present' && view.deduction_cap === null) return false;
	if (capState === 'absent' && view.deduction_cap !== null) return false;

	const roundingTotal = ROUNDING_MODE_NAMES.every((name) => ROUNDING_MODES[name].length > 0);
	return roundingTotal && UNITS.length === 5 && LAW_BLOCK_NAMES.includes('deduction_cap');
}
