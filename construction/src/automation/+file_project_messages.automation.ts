import { automation } from '@norbital-ai/fuselage';
import {
	failStalled,
	fileMessages,
	handlesOf,
	requeueMessages
} from '../service/message_intake/io.js';

export default automation({
	description: 'automations.file_project_messages.description',
	on: [
		{ model: 'sys_integration', verbs: ['update'], changed: ['classifier'] },
		{ model: 'contacts', verbs: ['create'] },
		{ model: 'contacts', verbs: ['update'], changed: ['phone', 'email'] },
		// an hour on and still not extracted: whatever was extracting it stopped
		{
			model: 'project_messages',
			at: 'updated_at',
			offset: '1h',
			where: { classification: { eq: 'useful' }, extraction_status: { eq: 'pending' } }
		}
	],
	input: {
		ids: { kind: 'ref', to: 'project_messages', many: true, optional: true }
	},
	policies: ['construction_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		if (
			ctx.trigger?.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.changes.length > 0
		) {
			const integrationIds = ctx.trigger.changes.flatMap((c) =>
				c.model === 'sys_integration' ? [c.id] : []
			);
			if (integrationIds.length > 0) {
				const changed = (yield* ctx.query.sys_integration({
					name: 'default',
					where: {
						id: { in: integrationIds },
						integration: { in: ['whatsapp', 'email', 'personal_whatsapp', 'personal_email'] }
					},
					limit: integrationIds.length
				})).rows;
				if (changed.length > 0) {
					yield* requeueMessages({ source_key: { in: changed.map((c) => c.id) } }, ctx);
				}
			}
			const contactIds = ctx.trigger.changes.flatMap((c) => (c.model === 'contacts' ? [c.id] : []));
			if (contactIds.length > 0) {
				const changed = (yield* ctx.query.contacts({
					name: 'default',
					where: { id: { in: contactIds } },
					limit: contactIds.length
				})).rows;
				const where = handlesOf(changed);
				if (where !== null) yield* requeueMessages(where, ctx);
			}
		}
		if (ctx.trigger?.kind === 'system' && ctx.trigger.cause === 'time')
			yield* failStalled(ctx.trigger.records, ctx);
		if (input.ids != null && input.ids.length > 0) {
			yield* fileMessages(input.ids, ctx);
		}
	}
});
