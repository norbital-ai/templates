import { model } from '@norbital-ai/fuselage';

/**
 * One engagement idea for a company, proposed by `research_lead` or written by hand.
 * A cohort's `{{potential_projects}}` renders kept items ordered by `rank`.
 */
export default model('potential_projects', {
	description: 'models.potential_projects.description',
	icon: 'lucide:lightbulb',
	record_label: 'record.summary',
	fields: {
		company: { kind: 'ref', to: 'companies', inverse: 'potential_projects', on_delete: 'cascade' },
		summary: { kind: 'text' },
		rank: { kind: 'int', min: 1, default: 1 },
		status: { kind: 'enum', values: ['proposed', 'kept', 'discarded'], default: 'proposed' }
	},
	indexes: { by_company: { on: ['company', 'rank'] } },
	queries: { default: { fields: 'all', company: { fields: ['name'] } }, row: { fields: 'all' } },
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
