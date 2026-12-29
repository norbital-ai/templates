import { model } from '@norbital-ai/fuselage';
import { STEPS_FIELD } from '../../../service/outreach/+service.js';

/**
 * The owner's outreach template: ordered steps (`day_offset` from enrolment, email or call, subject, body). Subject and
 * body use `{{first_name}}`, `{{company}}`, `{{potential_projects}}` (the company's kept projects as bullets) and
 * `{{sender_name}}`. Every member of a cohort gets the same sequence; only the substitutions differ. The workspace is the one
 * place it is authored: `launch_cohort` pushes the steps to the cohort's Apollo sequence.
 */
export default model('sequences', {
	description: 'models.sequences.description',
	icon: 'lucide:list-ordered',
	record_label: 'record.name',
	fields: { name: { kind: 'text' }, steps: STEPS_FIELD },
	queries: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
