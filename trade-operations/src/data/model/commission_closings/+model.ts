import { model } from '@norbital-ai/fuselage';

/**
 * That closing a commission run was agreed to, by whom and when. Until then its salespeople see none of it: a run
 * waiting for approval already says that it is closed.
 */
export default model('commission_closings', {
	description: 'models.commission_closings.description',
	record_label: 'record.run.number',
	fields: { run: { kind: 'ref', to: 'commission_runs', inverse: 'closings' } },
	queries: { default: { fields: 'all', run: { fields: ['number', 'period'] } } },
	constraints: { closed_once: { unique: ['run'] } },
	create: { fields: ['run'] }
});
