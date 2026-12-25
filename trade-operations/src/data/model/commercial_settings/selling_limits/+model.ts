import { model } from '@norbital-ai/fuselage';

/** The most a team may sell in one day. A team without one sells as much as it likes. */
export default model('selling_limits', {
	description: 'models.selling_limits.description',
	icon: 'lucide:gauge',
	record_label: 'record.team.name',
	fields: {
		team: { kind: 'ref', to: 'sys_team', on_delete: 'cascade' },
		/** In tonnes, whatever unit its products are kept in. */
		daily_quantity: { kind: 'decimal', scale: 3, min: 0 }
	},
	queries: { default: { fields: 'all', team: { fields: ['name'] } }, row: { fields: 'all' } },
	constraints: {
		one_a_team: { unique: ['team'], message: 'errors.selling_limit_team' }
	},
	create: { fields: 'all' },
	update: { fields: ['daily_quantity'] },
	delete: {}
});
