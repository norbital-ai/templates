import { automation } from '@norbital-ai/fuselage';
import { memberKeys } from '../service/dispatch/io.js';
import { memberByContact } from '../service/dispatch/+service.js';

export default automation({
	description: 'automations.link_contractor_assignments.description',
	policies: ['field_ops_controller'],
	on: [{ model: 'sys_user', verbs: ['create', 'update'], changed: ['email', 'phone'] }],
	batch: '2s',
	output: { kind: 'object', fields: { linked: { kind: 'int' } } },
	run: function* (_input, ctx) {
		const pending = yield* ctx.query.job_assignments({
			name: 'row',
			where: {
				assignee_user_id: { is_null: true },
				assignee_contact: { is_null: false },
				status: { eq: 'pending' }
			},
			limit: 500
		});
		if (pending.rows.length === 0) return { linked: 0 };
		const keys = memberKeys(pending.rows.map((job) => job.assignee_contact));
		if (keys === null) return { linked: 0 };
		const members = yield* ctx.query.sys_user({ name: 'default', where: keys.where, limit: 500 });
		const updates = pending.rows.flatMap((job) => {
			const memberId = memberByContact(members.rows, job.assignee_contact);
			return memberId === null
				? []
				: [
						{
							target: { id: job.id, revision: job.revision },
							set: { assignee_user_id: memberId }
						}
					];
		});
		if (updates.length > 0) {
			yield* ctx.update.job_assignments(updates);
		}
		return { linked: updates.length };
	}
});
