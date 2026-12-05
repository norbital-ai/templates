import { custom_field } from '@norbital-ai/fuselage';
import { BigDecimal, Option } from 'effect';

/**
 * Quantifiable BIM asset takeoff lines extracted from an IFC model and cross-checked against the
 * workspace Item Matrix (`item_matrix`). Each line tracks IFC class, classification, storey,
 * measured quantity, waste factor, matrix unit rate, computed amount, embodied carbon (kgCO2e), classification provenance
 * (deterministic rule vs System 1 / System 2 AI vs manual override), and sample expressIDs.
 */
export default custom_field({
	description: 'Quantified BIM asset classifications cross-checked against the item matrix.',
	shape: {
		kind: 'object',
		many: true,
		fields: {
			asset_key: { kind: 'text' },
			ifc_class: { kind: 'text' },
			classification: { kind: 'text' },
			discipline: {
				kind: 'enum',
				values: ['architecture', 'structural', 'mep', 'civil', 'preliminaries', 'general']
			},
			storey: { kind: 'text' },
			element_count: { kind: 'int' },
			measured_qty: { kind: 'text' },
			unit: {
				kind: 'enum',
				values: ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct']
			},
			quantity_basis: {
				kind: 'enum',
				values: ['count', 'length', 'area', 'volume', 'weight', 'lump_sum', 'pct_of_bim', 'derived']
			},
			matrix_code: { kind: 'text', optional: true },
			unit_rate: { kind: 'text' },
			waste_factor_pct: { kind: 'text' },
			priced_qty: { kind: 'text' },
			amount: { kind: 'text' },
			carbon_factor: { kind: 'text' },
			carbon: { kind: 'text' },
			status: { kind: 'enum', values: ['matched', 'unmatched', 'rate_missing', 'override'] },
			match_method: {
				kind: 'enum',
				values: ['rule', 'ai_sys1', 'ai_sys2', 'override'],
				optional: true
			},
			match_confidence: { kind: 'number', optional: true },
			match_reason: { kind: 'text', optional: true },
			sample_express_ids: { kind: 'int', many: true, optional: true }
		}
	},
	validate: (value) => {
		for (const row of value) {
			if (!row.classification.trim()) return 'Each BIM takeoff row requires a classification.';
			if (
				Option.isNone(BigDecimal.fromString(row.measured_qty.trim())) ||
				Option.isNone(BigDecimal.fromString(row.unit_rate.trim())) ||
				Option.isNone(BigDecimal.fromString(row.waste_factor_pct.trim())) ||
				Option.isNone(BigDecimal.fromString(row.priced_qty.trim())) ||
				Option.isNone(BigDecimal.fromString(row.amount.trim())) ||
				Option.isNone(BigDecimal.fromString(row.carbon_factor.trim())) ||
				Option.isNone(BigDecimal.fromString(row.carbon.trim()))
			) {
				return 'Measured quantity, unit rate, waste factor, priced quantity, amount, carbon factor, and carbon must be valid decimal values.';
			}
			const hasCode = Boolean(row.matrix_code?.trim());
			if ((row.status === 'matched' || row.status === 'rate_missing') && !hasCode) {
				return `BIM takeoff row with status '${row.status}' requires a matrix_code.`;
			}
			if (row.status === 'unmatched' && hasCode) {
				return 'Unmatched BIM takeoff rows cannot carry a matrix_code.';
			}
			if (
				(row.match_method === 'ai_sys1' || row.match_method === 'ai_sys2') &&
				(row.match_confidence == null ||
					!Number.isFinite(row.match_confidence) ||
					row.match_confidence < 0 ||
					row.match_confidence > 1)
			) {
				return 'AI-matched BIM takeoff rows require a match_confidence between 0 and 1.';
			}
		}
		return undefined;
	}
});
