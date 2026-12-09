import { automation } from '@norbital-ai/fuselage';
import {
	failStalled,
	fileMessages,
	requeueMessages
} from '../data/model/project_messages/intake.js';

export default automation({
	description:
		'Classifies and files pending WhatsApp/email project messages using each connection’s classifier settings and 30-message conversation window, replays previously routed messages when a connection’s classifier changes, and fails an extraction that stopped.',
	on: [
		{ model: 'sys_integration', verbs: ['update'], changed: ['classifier'] },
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
			ctx.trigger.model === 'sys_integration' &&
			ctx.trigger.records.length > 0
		) {
			const changed = (yield* ctx.query({
				sys_integration: {
					where: {
						id: { in: [...ctx.trigger.records] },
						integration: { in: ['whatsapp', 'email', 'personal_whatsapp', 'personal_email'] }
					},
					fields: ['integration'],
					limit: ctx.trigger.records.length
				}
			})).sys_integration.rows;
			if (changed.length > 0) {
				yield* requeueMessages({ source_key: { in: changed.map((c) => c.id) } }, ctx);
			}
		}
		if (ctx.trigger?.kind === 'system' && ctx.trigger.cause === 'time')
			yield* failStalled(ctx.trigger.records, ctx);
		if (input.ids != null && input.ids.length > 0) {
			yield* fileMessages(input.ids, ctx);
		}
	}
});
