import { sync, type Finding } from '@norbital-ai/fuselage';
import { BigDecimal, Option } from 'effect';
import { TRADE_SPECIALTIES } from '../../../lib/trades.js';

const CATEGORIES = ['bim_asset', 'additional_cost'] as const;
const DISCIPLINES = [
	'architecture',
	'structural',
	'mep',
	'civil',
	'preliminaries',
	'general'
] as const;
const UNITS = ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct'] as const;
const BASES = [
	'count',
	'length',
	'area',
	'volume',
	'weight',
	'lump_sum',
	'pct_of_bim',
	'derived'
] as const;
const INSULATED_MODES = ['any', 'insulated', 'uninsulated'] as const;
const TOPOLOGY_MODES = ['auto', 'discontiguous', 'contiguous_linear', 'contiguous_planar'] as const;

const splitTokens = (raw: string | null | undefined): string[] =>
	(raw ?? '')
		.split(/[;,]/)
		.map((s) => s.trim())
		.filter(Boolean);

/**
 * Bulk XLSX / CSV import and export for the Item Matrix.
 */
export default sync('item_matrix', 'matrix', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: {
		code: { kind: 'text' },
		name: { kind: 'text' },
		category: { kind: 'enum', values: CATEGORIES, optional: true },
		discipline: { kind: 'enum', values: DISCIPLINES, optional: true },
		trade_specialty: { kind: 'enum', values: TRADE_SPECIALTIES, optional: true },
		ifc_classes: { kind: 'text', optional: true },
		match_keywords: { kind: 'text', optional: true },
		system_services: { kind: 'text', optional: true },
		min_size_mm: { kind: 'text', optional: true },
		max_size_mm: { kind: 'text', optional: true },
		insulated: { kind: 'enum', values: INSULATED_MODES, optional: true },
		topology_mode: { kind: 'enum', values: TOPOLOGY_MODES, optional: true },
		unit: { kind: 'enum', values: UNITS, optional: true },
		quantity_basis: { kind: 'enum', values: BASES, optional: true },
		currency: { kind: 'currency', optional: true },
		unit_rate: { kind: 'text' },
		waste_factor_pct: { kind: 'text', optional: true },
		carbon_factor: { kind: 'text', optional: true },
		derived_from: { kind: 'text', optional: true },
		ratio: { kind: 'text', optional: true },
		stands_in_for: { kind: 'text', optional: true },
		active: { kind: 'bool', optional: true }
	},
	read: function* ({ records }) {
		const findings: Finding[] = [];
		const rows = [];
		for (const r of records) {
			const code = r.code.trim();
			const name = r.name.trim();
			const unitRate = r.unit_rate.trim();
			if (!code) {
				findings.push({
					at: r.$at,
					field: 'code',
					message: 'Item code is required.',
					severity: 'refuse'
				});
			}
			if (!name) {
				findings.push({
					at: r.$at,
					field: 'name',
					message: 'Item name is required.',
					severity: 'refuse'
				});
			}
			if (!unitRate || Option.isNone(BigDecimal.fromString(unitRate))) {
				findings.push({
					at: r.$at,
					field: 'unit_rate',
					message: 'Unit rate must be a valid decimal number.',
					severity: 'refuse'
				});
			}
			const waste = r.waste_factor_pct?.trim();
			if (waste && Option.isNone(BigDecimal.fromString(waste))) {
				findings.push({
					at: r.$at,
					field: 'waste_factor_pct',
					message: 'Waste factor must be a valid decimal number.',
					severity: 'refuse'
				});
			}
			const carbon = r.carbon_factor?.trim();
			if (carbon && Option.isNone(BigDecimal.fromString(carbon))) {
				findings.push({
					at: r.$at,
					field: 'carbon_factor',
					message: 'Carbon factor must be a valid decimal number.',
					severity: 'refuse'
				});
			}
			if (findings.length > 0) continue;
			rows.push({
				code,
				name,
				category: r.category ?? 'bim_asset',
				discipline: r.discipline ?? 'mep',
				trade_specialty: r.trade_specialty ?? 'general',
				ifc_classes: splitTokens(r.ifc_classes),
				match_keywords: splitTokens(r.match_keywords),
				system_services: splitTokens(r.system_services),
				min_size_mm: r.min_size_mm?.trim() || null,
				max_size_mm: r.max_size_mm?.trim() || null,
				insulated: r.insulated ?? 'any',
				topology_mode: r.topology_mode ?? 'auto',
				unit: r.unit ?? 'ea',
				quantity_basis: r.quantity_basis ?? 'count',
				currency: r.currency ?? ('SGD' as const),
				unit_rate: unitRate,
				waste_factor_pct: waste || '0',
				carbon_factor: carbon || '0',
				derived_from: r.derived_from?.trim() || null,
				ratio: r.ratio?.trim() || null,
				stands_in_for: r.stands_in_for?.trim() || null,
				active: r.active ?? true
			});
		}
		return findings.length > 0 ? { rows: [], findings } : { rows };
	},
	write: function* (_input, ctx) {
		const { item_matrix } = yield* ctx.query({
			item_matrix: {
				fields: [
					'code',
					'name',
					'category',
					'discipline',
					'trade_specialty',
					'ifc_classes',
					'match_keywords',
					'system_services',
					'min_size_mm',
					'max_size_mm',
					'insulated',
					'topology_mode',
					'unit',
					'quantity_basis',
					'currency',
					'unit_rate',
					'waste_factor_pct',
					'carbon_factor',
					'derived_from',
					'ratio',
					'stands_in_for',
					'active'
				],
				order_by: { code: 'asc' },
				limit: 10000
			}
		});
		return item_matrix.rows.map((r) => ({
			code: r.code,
			name: r.name,
			category: r.category,
			discipline: r.discipline,
			trade_specialty: r.trade_specialty,
			ifc_classes: (r.ifc_classes ?? []).join('; '),
			match_keywords: (r.match_keywords ?? []).join('; '),
			system_services: (r.system_services ?? []).join('; '),
			min_size_mm: r.min_size_mm,
			max_size_mm: r.max_size_mm,
			insulated: r.insulated,
			topology_mode: r.topology_mode,
			unit: r.unit,
			quantity_basis: r.quantity_basis,
			currency: r.currency,
			unit_rate: r.unit_rate,
			waste_factor_pct: r.waste_factor_pct,
			carbon_factor: r.carbon_factor,
			derived_from: r.derived_from,
			ratio: r.ratio,
			stands_in_for: r.stands_in_for,
			active: r.active
		}));
	}
});
