import { model } from '@norbital-ai/fuselage';

export default model('entity_hr_controller', {
	description:
		'Assigns an HR controller user to a legal entity. Users holding the entity_hr_controller policy can read and operate only on the entities they are assigned to; an entity may have multiple assigned HR controllers.',
	icon: 'lucide:user-check',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'hr_controllers', on_delete: 'cascade' },
		user_id: { kind: 'ref', to: 'sys_user', on_delete: 'cascade' }
	},
	constraints: {
		one_assignment: { unique: ['entity_id', 'user_id'] }
	},
	outputs: {
		default: {
			fields: 'all',
			entity_id: { fields: ['name', 'code'] },
			user_id: { fields: ['name', 'email'] }
		}
	},
	create: {
		fields: ['entity_id', 'user_id'],
		transform: function* (changes, ctx) {
			const entityIds = [...new Set(changes.map(({ set }) => set.entity_id))];
			const { entity } = yield* ctx.query({
				entity: { where: { id: { in: entityIds } }, fields: ['id', 'confidential'], limit: 10000 }
			});
			const confidentialIds = new Set(
				entity.rows.filter((row) => row.confidential).map((row) => row.id)
			);
			const bad = changes.findIndex(({ set }) => confidentialIds.has(set.entity_id));
			if (bad >= 0) {
				return yield* ctx.refuse('errors.entity_confidential_no_controller', {
					row: bad,
					field: 'entity_id'
				});
			}
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
