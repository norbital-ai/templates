import { model } from '@norbital-ai/fuselage';
import { recomputeCostEstimateTotals } from '../../../../service/bim_pricing/+service.js';

const DERIVED = [
	'bim_asset_count',
	'classified_asset_count',
	'unmatched_asset_count',
	'bim_subtotal',
	'contingency_amount',
	'total_estimate',
	'carbon_total'
] as const;

export default model('cost_estimates', {
	description: 'models.cost_estimates.description',
	icon: 'lucide:calculator',
	record_label:
		"record.estimate_number != null ? record.estimate_number + ' · ' + record.title : record.title",
	fields: {
		estimate_number: { kind: 'seq', pattern: 'EST-{yyyy}-{000}', per: ['project_id'] },
		title: { kind: 'text' },
		status: {
			kind: 'state',
			initial: 'draft',
			states: {
				draft: { to: ['reviewed', 'baselined', 'void'] },
				reviewed: { to: ['baselined', 'draft', 'void'] },
				baselined: { to: ['draft', 'void'] },
				void: { to: ['draft'] }
			}
		},
		currency: { kind: 'currency', default: 'SGD' },
		bim_asset_count: { kind: 'int', min: 0, default: 0 },
		classified_asset_count: { kind: 'int', min: 0, default: 0 },
		unmatched_asset_count: { kind: 'int', min: 0, default: 0 },
		bim_assets: { kind: 'custom', of: 'bim_takeoff', optional: true },
		bim_subtotal: { kind: 'money', currency: 'currency', default: 0 },
		contingency_pct: { kind: 'decimal', scale: 2, default: 5 },
		contingency_amount: { kind: 'money', currency: 'currency', default: 0 },
		total_estimate: { kind: 'money', currency: 'currency', default: 0 },
		carbon_total: { kind: 'decimal', scale: 2, default: 0 },
		analyzed_at: { kind: 'instant', optional: true },
		bim_revision: { kind: 'text', optional: true, hidden: true },
		notes: { kind: 'text', format: 'markdown', optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'cost_estimates', owned: true }
	},
	constraints: {
		one_per_project: { unique: ['project_id'] },
		valid_contingency: { check: { contingency_pct: { gte: 0, lte: 100 } } },
		baselined_locked: {
			locked: { status: { eq: 'baselined' } },
			except: ['status', 'notes']
		}
	},
	indexes: {
		by_project_status: { on: ['project_id', 'status'] },
		find: { text: ['estimate_number', 'title', 'notes'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] }
		},
		row: { fields: 'all' },
		/** The priced takeoff alone. */
		takeoff: { fields: ['project_id', 'status', 'bim_assets'] },
		/** Where an estimate stands, without its takeoff. */
		summary: { fields: ['project_id', 'status', 'contingency_pct'] }
	},
	create: {
		fields: { exclude: ['status', ...DERIVED] },
		transform: function* (changes) {
			return changes.map(({ set, after }) => {
				const computed = recomputeCostEstimateTotals({
					bim_assets: after.bim_assets,
					contingency_pct: after.contingency_pct
				});
				return {
					...set,
					bim_asset_count: computed.bim_asset_count,
					classified_asset_count: computed.classified_asset_count,
					unmatched_asset_count: computed.unmatched_asset_count,
					...(computed.bim_assets ? { bim_assets: computed.bim_assets } : {}),
					bim_subtotal: computed.bim_subtotal,
					contingency_amount: computed.contingency_amount,
					total_estimate: computed.total_estimate,
					carbon_total: computed.carbon_total
				};
			});
		}
	},
	update: {
		fields: { exclude: DERIVED },
		transform: function* (changes) {
			return changes.map((c) => {
				const recompute = c.changed('bim_assets', 'contingency_pct');
				if (!recompute) return c.set;
				const computed = recomputeCostEstimateTotals({
					bim_assets: c.after.bim_assets,
					contingency_pct: c.after.contingency_pct
				});
				return {
					...c.set,
					bim_asset_count: computed.bim_asset_count,
					classified_asset_count: computed.classified_asset_count,
					unmatched_asset_count: computed.unmatched_asset_count,
					...(computed.bim_assets ? { bim_assets: computed.bim_assets } : {}),
					bim_subtotal: computed.bim_subtotal,
					contingency_amount: computed.contingency_amount,
					total_estimate: computed.total_estimate,
					carbon_total: computed.carbon_total
				};
			});
		}
	}
});
