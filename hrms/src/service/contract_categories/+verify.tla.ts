// Direct-import formal verification of law-derived contract category lookup precedence (`./+service.ts`).
import type { Law } from '../law_fold/+service.ts';
import { categoryValues } from './+service.ts';

type LawMode = 'none' | 'settings_override' | 'rule_nested' | 'rule_with_pass';

let lawMode: LawMode = 'none';
let hasRegions = false;

export function setCategoryCase(nextMode: LawMode, nextRegions: boolean) {
	lawMode = nextMode;
	hasRegions = nextRegions;
}

const makeLaw = (mode: Exclude<LawMode, 'none'>, withRegions: boolean): Law => ({
	code: 'MY',
	on: '2026-06-01',
	set_by: {},
	strays: [],
	settings: {
		lookup: mode === 'settings_override' ? { statutory_work_categories: ['CAT_SETTINGS'] } : {},
		work_regions: withRegions ? { MY_WEST: 'Peninsular', MY_EAST: 'East' } : {}
	},
	rows: {
		subtotal: [],
		allowance_catalog: [],
		overtime_catalog: [],
		statutory_contribution_catalog: [],
		leave_catalog: [],
		claim_catalog: [],
		adhoc_catalog: [],
		loan_catalog: [],
		work_event_catalog: [],
		workplace_case_catalog: [],
		registered_rule: [
			{
				code: 'CONTRACT_CATEGORIES',
				lookup:
					mode === 'rule_nested'
						? {
								categories: {
									residency_status: ['RESIDENT', 'NON_RESIDENT'],
									statutory_work_category: ['CAT_NESTED']
								},
								work_classifications: ['WC_IGNORED_WITHOUT_PASS']
							}
						: mode === 'rule_with_pass'
							? {
									residency_statuses: ['CITIZEN', 'PR'],
									work_pass_categories: ['EP', 'WP'],
									work_classifications: ['SKILLED', 'GENERAL']
								}
							: {
									statutory_work_categories: ['CAT_RULE']
								}
			}
		],
		registered_effect: []
	}
});

/** Settings lookup takes precedence over rule lookup, `work_classification` is gated by pass categories, and empty regions stay open. */
export function categoryValuesPrecedenceSound() {
	const law = lawMode === 'none' ? undefined : makeLaw(lawMode, hasRegions);
	const values = categoryValues(law);

	if (lawMode === 'none') {
		return (
			values.residency_status === undefined &&
			values.statutory_work_category === undefined &&
			values.work_classification === undefined &&
			values.work_authorisation_category === undefined &&
			values.work_region === undefined
		);
	}

	if (hasRegions) {
		if (values.work_region?.length !== 2) return false;
	} else if (values.work_region !== undefined) {
		return false;
	}

	if (lawMode === 'settings_override') {
		return (
			values.statutory_work_category?.[0] === 'CAT_SETTINGS' &&
			values.work_classification === undefined
		);
	}
	if (lawMode === 'rule_nested') {
		return (
			values.residency_status?.[0] === 'RESIDENT' &&
			values.statutory_work_category?.[0] === 'CAT_NESTED' &&
			values.work_classification === undefined &&
			values.work_authorisation_category === undefined
		);
	}
	return (
		values.residency_status?.[0] === 'CITIZEN' &&
		values.statutory_work_category?.[0] === 'SKILLED' &&
		values.work_classification?.[0] === 'SKILLED' &&
		values.work_authorisation_category?.[0] === 'EP'
	);
}
