import { model } from '@norbital-ai/fuselage';
import { validateSopRule } from '../../../service/bim_compliance/+service.js';

export default model('sop_rules', {
	description: 'models.sop_rules.description',
	icon: 'lucide:shield-check',
	record_label: "record.code + ' · ' + record.name",
	fields: {
		code: { kind: 'text' },
		name: { kind: 'text' },
		authority: {
			kind: 'enum',
			values: ['corenet_x', 'bca', 'scdf', 'pub', 'ura', 'company_sop'],
			default: 'bca'
		},
		severity: {
			kind: 'enum',
			values: ['error', 'warning', 'info'],
			default: 'error'
		},
		scope: {
			kind: 'enum',
			values: ['model', 'element', 'estimate'],
			default: 'element'
		},
		metric: {
			kind: 'enum',
			values: [
				'schema_version',
				'georef_crs',
				'sgpset_coverage_pct',
				'unassigned_storey_pct',
				'proxy_ratio_pct',
				'duplicate_count',
				'mep_untagged_pct',
				'min_width_mm',
				'min_height_mm',
				'min_thickness_mm',
				'max_thickness_mm',
				'max_riser_mm',
				'min_tread_mm',
				'max_slope_pct',
				'required_property',
				'required_material',
				'required_service',
				'min_classified_pct',
				'max_unmatched_count',
				'max_variance_warnings',
				'semantic_check'
			],
			default: 'min_width_mm'
		},
		operator: {
			kind: 'enum',
			values: ['gte', 'lte', 'eq', 'contains', 'present'],
			default: 'gte'
		},
		threshold_num: { kind: 'decimal', scale: 2, optional: true },
		threshold_text: { kind: 'text', optional: true },
		ifc_classes: { kind: 'text', many: true, optional: true },
		name_contains: { kind: 'text', many: true, optional: true },
		service_filter: { kind: 'text', many: true, optional: true },
		clause_ref: { kind: 'text', optional: true },
		remediation: { kind: 'text', optional: true },
		active: { kind: 'bool', default: true }
	},
	constraints: {
		unique_code: { unique: ['code'], import_key: true }
	},
	indexes: {
		by_authority: { on: ['authority', 'active'] },
		find: { text: ['code', 'name', 'clause_ref', 'remediation'] }
	},
	queries: {
		default: 'all',
		/** A rule's measure and limit, as findings are judged and resolved against it. */
		checks: { fields: ['code', 'metric', 'threshold_num', 'ifc_classes', 'active'] }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				const check = validateSopRule({
					scope: after.scope ?? 'element',
					metric: after.metric ?? 'min_width_mm',
					operator: after.operator ?? 'gte',
					threshold_num: after.threshold_num ?? null,
					threshold_text: after.threshold_text ?? null
				});
				if (!check.ok) {
					return yield* ctx.refuse('errors.invalid_sop_rule', { field: check.field, row });
				}
			}
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				const check = validateSopRule({
					scope: after.scope,
					metric: after.metric,
					operator: after.operator,
					threshold_num: after.threshold_num ?? null,
					threshold_text: after.threshold_text ?? null
				});
				if (!check.ok) {
					return yield* ctx.refuse('errors.invalid_sop_rule', { field: check.field, row });
				}
			}
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
