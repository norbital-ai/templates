import { model } from '@norbital-ai/fuselage';

export default model('entity_hr_controller', {
	description: 'models.entity_hr_controller.description',
	icon: 'lucide:user-check',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'hr_controllers', on_delete: 'cascade' },
		user_id: { kind: 'ref', to: 'sys_user', on_delete: 'cascade' }
	},
	constraints: {
		one_assignment: { unique: ['entity_id', 'user_id'] }
	},
	queries: {
		default: {
			fields: 'all',
			entity_id: { fields: ['name', 'code'] },
			user_id: { fields: ['name', 'email'] }
		},
		row: { fields: 'all' }
	},
	create: {
		fields: ['entity_id', 'user_id']
	},
	delete: {}
});
