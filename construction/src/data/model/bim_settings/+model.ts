import { model } from '@norbital-ai/fuselage';
import { Schema } from 'effect';
import {
	DEFAULT_BIM_CONFIG,
	DEFAULT_EXCLUDE_IFC_CLASSES,
	DEFAULT_MATERIAL_DENSITIES,
	DEFAULT_SERVICE_ALIASES,
	DEFAULT_SIZE_BANDS_MM
} from '../../../service/bim_config/+service.js';

const MaterialDensitiesSchema = Schema.Record(
	Schema.String,
	Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0))
);
const ServiceAliasesSchema = Schema.Record(Schema.String, Schema.Array(Schema.String));
const isValidMaterialDensities = Schema.is(MaterialDensitiesSchema);
const isValidServiceAliases = Schema.is(ServiceAliasesSchema);

export default model('bim_settings', {
	description: 'models.bim_settings.description',
	icon: 'lucide:sliders-horizontal',
	record_label: 'record.name',
	fields: {
		code: { kind: 'text', default: 'default' },
		name: { kind: 'text', default: 'Default BIM Takeoff & Cleanup Policy' },
		min_confidence: { kind: 'decimal', scale: 2, default: DEFAULT_BIM_CONFIG.min_confidence },
		duplicate_center_tol_m: {
			kind: 'decimal',
			scale: 3,
			default: DEFAULT_BIM_CONFIG.duplicate_center_tol_m
		},
		shape_tolerance_pct: {
			kind: 'decimal',
			scale: 1,
			default: DEFAULT_BIM_CONFIG.shape_tolerance_pct
		},
		size_band_step_mm: {
			kind: 'decimal',
			scale: 1,
			default: DEFAULT_BIM_CONFIG.size_band_step_mm
		},
		connection_gap_tol_m: {
			kind: 'decimal',
			scale: 3,
			default: DEFAULT_BIM_CONFIG.connection_gap_tol_m
		},
		variance_flag_pct: {
			kind: 'decimal',
			scale: 1,
			default: DEFAULT_BIM_CONFIG.variance_flag_pct
		},
		auto_reclassify_generic: { kind: 'bool', default: true },
		auto_split_multi_storey: { kind: 'bool', default: true },
		auto_deduplicate: { kind: 'bool', default: true },
		exclude_ifc_classes: { kind: 'text', many: true, default: [...DEFAULT_EXCLUDE_IFC_CLASSES] },
		size_bands_mm: { kind: 'int', many: true, default: [...DEFAULT_SIZE_BANDS_MM] },
		material_densities: {
			kind: 'json',
			optional: true,
			default: { ...DEFAULT_MATERIAL_DENSITIES }
		},
		service_aliases: {
			kind: 'json',
			optional: true,
			default: Object.fromEntries(
				Object.entries(DEFAULT_SERVICE_ALIASES).map(([k, v]) => [k, [...v]])
			)
		},
		extra_property_keys: { kind: 'text', many: true, optional: true },
		max_visual_archetypes: { kind: 'int', min: 1, max: 2000, default: 200 },
		max_proposals: { kind: 'int', min: 0, max: 200, default: 30 },
		max_candidates: { kind: 'int', min: 10, max: 250, default: 80 },
		notes: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: {
		unique_code: { unique: ['code'], import_key: true },
		valid_confidence: { check: { min_confidence: { gte: 0.1, lte: 0.99 } } },
		valid_variance: { check: { variance_flag_pct: { gte: 1, lte: 100 } } },
		non_negative_tolerances: {
			check: {
				duplicate_center_tol_m: { gte: 0 },
				shape_tolerance_pct: { gte: 0 },
				size_band_step_mm: { gte: 0 },
				connection_gap_tol_m: { gte: 0 }
			}
		}
	},
	queries: {
		default: 'all',
		/** What a BIM analysis is set to, without the setting's name and notes. */
		analysis: { fields: { exclude: ['name', 'notes', 'updated_at', 'updated_by'] } }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				if (
					after.material_densities != null &&
					!isValidMaterialDensities(after.material_densities)
				) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'material_densities',
						row,
						values: { field: 'material_densities' }
					});
				}
				if (after.service_aliases != null && !isValidServiceAliases(after.service_aliases)) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'service_aliases',
						row,
						values: { field: 'service_aliases' }
					});
				}
				if (after.size_bands_mm?.some((n) => !Number.isFinite(n) || n <= 0)) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'size_bands_mm',
						row,
						values: { field: 'size_bands_mm' }
					});
				}
			}
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				if (
					after.material_densities != null &&
					!isValidMaterialDensities(after.material_densities)
				) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'material_densities',
						row,
						values: { field: 'material_densities' }
					});
				}
				if (after.service_aliases != null && !isValidServiceAliases(after.service_aliases)) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'service_aliases',
						row,
						values: { field: 'service_aliases' }
					});
				}
				if (after.size_bands_mm?.some((n) => !Number.isFinite(n) || n <= 0)) {
					return yield* ctx.refuse('errors.invalid_bim_settings', {
						field: 'size_bands_mm',
						row,
						values: { field: 'size_bands_mm' }
					});
				}
			}
			return changes.map(({ set }) => set);
		}
	}
});
