// Pure zero-runtime-dep bank advice completeness, field-presence guard, and charge stage replacement service.
import type { ValueOf } from '@norbital-ai/fuselage';
import { PRODUCT_CODES } from '../products/+service.ts';

export const CHARGE_TYPES = [
	'commission',
	'cable',
	'swift',
	'cost_of_funds_transfer',
	'processing',
	'tr_extension',
	'penalty',
	'other'
] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];

const ADVICE_CHARGES = {
	kind: 'object',
	many: true,
	optional: true,
	fields: {
		charge_type: { kind: 'enum', values: CHARGE_TYPES },
		description: { kind: 'text', optional: true },
		amount_usd: { kind: 'decimal', scale: 2 }
	}
} as const;

const ADVICE_COMMON = {
	bank_reference: { kind: 'text', optional: true },
	lc_number: { kind: 'text', optional: true },
	bill_number: { kind: 'text', optional: true },
	product: { kind: 'enum', values: PRODUCT_CODES, optional: true },
	supplier_name: { kind: 'text', optional: true },
	currency: { kind: 'currency', optional: true },
	principal: { kind: 'decimal', scale: 2, optional: true },
	charges: ADVICE_CHARGES,
	uncertain: { kind: 'text', many: true, optional: true }
} as const;

const ADVICE_FINANCING = {
	...ADVICE_COMMON,
	interest_rate_pct: { kind: 'decimal', scale: 6, optional: true },
	interest_amount: { kind: 'decimal', scale: 2, optional: true },
	interest_days: { kind: 'int', optional: true },
	start_date: { kind: 'date', optional: true },
	due_date: { kind: 'date', optional: true },
	total_debited: { kind: 'decimal', scale: 2, optional: true }
} as const;

export const ADVICE = {
	kind: 'union',
	by: 'doc_type',
	arms: {
		drawdown_advice: ADVICE_FINANCING,
		settlement_advice: ADVICE_FINANCING,
		other: {
			bank_reference: { kind: 'text', optional: true },
			lc_number: { kind: 'text', optional: true },
			bill_number: { kind: 'text', optional: true },
			supplier_name: { kind: 'text', optional: true },
			currency: { kind: 'currency', optional: true },
			principal: { kind: 'decimal', scale: 2, optional: true },
			charges: ADVICE_CHARGES,
			uncertain: { kind: 'text', many: true, optional: true }
		}
	}
} as const;

export type AdviceExtracted = ValueOf<typeof ADVICE>;

export const ADVICE_NEEDS = {
	drawdown_advice: ['bank_reference', 'start_date', 'due_date'],
	settlement_advice: ['due_date', 'principal', 'interest_amount'],
	other: []
} as const;

export const gives = <T extends object, F extends keyof T>(
	read: T,
	figures: readonly F[]
): read is T & { readonly [figure in F]-?: NonNullable<T[figure]> } =>
	figures.every((figure) => read[figure] != null);

export type AdviceShape =
	| {
			readonly doc_type: 'drawdown_advice' | 'settlement_advice';
			readonly bank_reference?: string | null;
			readonly start_date?: string | null;
			readonly due_date?: string | null;
			readonly principal?: string | null;
			readonly interest_amount?: string | null;
	  }
	| { readonly doc_type: 'other' };

export function missingAdviceFields(
	docType: 'drawdown_advice' | 'settlement_advice' | 'other',
	extracted: AdviceShape | null | undefined
): readonly string[] {
	if (extracted == null || docType === 'other') return [];
	if (extracted.doc_type === 'other') return [...ADVICE_NEEDS[docType]];
	if (docType === 'drawdown_advice')
		return ADVICE_NEEDS.drawdown_advice.filter((figure) => extracted[figure] == null);
	return ADVICE_NEEDS.settlement_advice.filter((figure) => extracted[figure] == null);
}

export function adviceComplete(
	docType: 'drawdown_advice' | 'settlement_advice' | 'other',
	extracted: AdviceShape | null | undefined
): boolean {
	return (
		docType !== 'other' && extracted != null && missingAdviceFields(docType, extracted).length === 0
	);
}

export const CHARGES_INPUT = {
	kind: 'object',
	many: true,
	optional: true,
	fields: {
		charge_type: { kind: 'enum', values: CHARGE_TYPES },
		amount: { kind: 'decimal', scale: 2 },
		description: { kind: 'text', optional: true }
	}
} as const;

export function replaceStage<
	T extends { readonly id: string; readonly revision: number; readonly stage: string }
>(
	existing: readonly T[],
	stage: 'drawdown' | 'settlement',
	given: readonly {
		readonly charge_type: ChargeType;
		readonly amount: string;
		readonly description?: string | null;
	}[]
) {
	return {
		delete: existing.filter((c) => c.stage === stage),
		create: given.map((c) => ({
			charge_type: c.charge_type,
			stage,
			currency: 'USD' as const,
			amount: c.amount,
			description: c.description ?? null
		}))
	};
}
