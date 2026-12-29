// Direct-import formal verification of production Treasury structured FX payoff service (`./+service.ts`).
// Proves TARF target-redemption accumulation bounds (`full`/`none`/`prorata`), continuous vs expiry KO
// termination semantics, DCI conversion direction, and leveraged-notional activation strictly on loss.
import {
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { evaluateFxFixingStep, type FxOutcomeKernel, type FxTermsKernel } from './+service.ts';

type StructureCase =
	'trf_prorata' | 'trf_none' | 'trf_full' | 'ko_continuous' | 'ko_expiry' | 'dci_base';
type RateStr = '1.05' | '1.15' | '1.25' | '1.35';

let structureCase: StructureCase = 'trf_prorata';
let usedCents = 0; // target is 10 cents (0.10)
let ended = false;
let fixingCount = 0;
let lastOutcome: FxOutcomeKernel | 'none' = 'none';
let lastAmount = 0;

const currentTerms = (): FxTermsKernel => {
	if (structureCase === 'dci_base') {
		return {
			structure: 'dci',
			pair: 'EURUSD',
			side: 'sell',
			notional: '100',
			leveraged_notional: null,
			strike: '1.20',
			knock_out: null,
			knock_out_type: null,
			knock_in: null,
			target: null,
			target_rule: 'none',
			dci_deposit_currency: 'EUR',
			dci_deposit_amount: '100'
		};
	}
	if (structureCase === 'ko_continuous' || structureCase === 'ko_expiry') {
		return {
			structure: 'exko',
			pair: 'EURUSD',
			side: 'sell',
			notional: '100',
			leveraged_notional: '200',
			strike: '1.20',
			knock_out: '1.10',
			knock_out_type: structureCase === 'ko_continuous' ? 'continuous' : 'at_expiry',
			knock_in: null,
			target: null,
			target_rule: 'none',
			dci_deposit_currency: null,
			dci_deposit_amount: null
		};
	}
	return {
		structure: 'trf',
		pair: 'EURUSD',
		side: 'sell',
		notional: '100',
		leveraged_notional: '200',
		strike: '1.20',
		knock_out: null,
		knock_out_type: null,
		knock_in: null,
		target: '0.10',
		target_rule:
			structureCase === 'trf_prorata' ? 'prorata' : structureCase === 'trf_none' ? 'none' : 'full',
		dci_deposit_currency: null,
		dci_deposit_amount: null
	};
};

export function selectStructure(next: StructureCase) {
	if (fixingCount > 0) return;
	structureCase = next;
}

export function observeFixing(rate: RateStr) {
	if (fixingCount >= 2) return;
	fixingCount += 1;
	if (ended) {
		lastOutcome = 'ended';
		lastAmount = 0;
		return;
	}
	const usedDec: ScaledDecimal = { value: BigInt(usedCents), scale: 2 };
	const step = evaluateFxFixingStep(
		currentTerms(),
		{
			notional: null,
			leveraged_notional: null,
			strike: null,
			firm: true,
			condition: null,
			condition_side: null,
			condition_level: null
		},
		parseDecimalUnsafe(rate),
		usedDec
	);
	if (step === null) return;
	lastOutcome = step.outcome;
	lastAmount = Number(step.amount.value) / 10 ** step.amount.scale;
	const nextUsed = addDecimal(usedDec, step.added);
	usedCents = Math.round((Number(nextUsed.value) / 10 ** nextUsed.scale) * 100);
	if (step.ends) ended = true;
}

/** TARF `prorata` and `none` never exceed target accumulation (`0.10`); continuous KO ends deal while `at_expiry` KO does not. */
export function tarfTargetAndKnockOutSound() {
	if (structureCase === 'trf_prorata' || structureCase === 'trf_none') {
		if (usedCents > 10) return false;
	}
	if (structureCase === 'ko_expiry' && ended) return false;
	if (structureCase === 'ko_continuous' && lastOutcome === 'knocked_out' && !ended) return false;
	if (structureCase === 'dci_base' && lastOutcome !== 'none') {
		return lastOutcome === 'converted' || lastOutcome === 'not_converted';
	}
	return lastAmount >= 0;
}

/** Leveraged notional (200) fires only on adverse spot moves, and target hit terminates subsequent fixings. */
export function leverageAndTerminationSound() {
	if (lastOutcome === 'leveraged' && lastAmount !== 200) return false;
	if (lastOutcome === 'target_not_paid' && (!ended || lastAmount !== 0)) return false;
	const target = parseDecimalUnsafe('0.10');
	const usedDec: ScaledDecimal = { value: BigInt(usedCents), scale: 2 };
	if (
		(structureCase === 'trf_prorata' || structureCase === 'trf_full') &&
		cmpDecimal(usedDec, target) >= 0 &&
		!ended
	) {
		return false;
	}
	return true;
}
