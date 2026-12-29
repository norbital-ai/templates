import { model } from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';
import { memberKeys } from '../../../../../service/dispatch/io.js';
import { senderMemberId } from '../../../../../service/dispatch/+service.js';

export default model('communication_logs', {
	description: 'models.communication_logs.description',
	icon: 'lucide:message-square-text',
	record_label: 'record.message',
	fields: {
		job_assignment_id: { kind: 'ref', to: 'job_assignments', inverse: 'communication_logs' },
		message: { kind: 'text' },
		sent_at: { kind: 'instant' },
		sender: { kind: 'text', hidden: true },
		sender_user_id: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'set_null' },
		source_message_id: { kind: 'text', hidden: true }
	},
	constraints: { source_message_id: { unique: ['source_message_id'] } },
	indexes: {
		sent_at: { on: ['sent_at'] },
		search: { text: ['message', 'sender'] }
	},
	queries: {
		default: {
			fields: 'all',
			job_assignment_id: { fields: ['title'] },
			sender_user_id: { fields: ['name'] }
		},
		row: { fields: 'all' },
		/** A contractor's view of their job's messages, without the source provenance. */
		contractor: {
			fields: { exclude: ['source_message_id'] },
			sender_user_id: { fields: ['name'] }
		}
	},
	create: {
		fields: { exclude: ['sender_user_id'] },
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			for (const [row, message] of rows.entries())
				for (const field of ['message', 'sender', 'source_message_id'] as const)
					if (message[field].trim() === '')
						return yield* ctx.refuse('errors.message_field_empty', { field, row });
			const keys = memberKeys(rows.map((r) => r.sender));
			const jobIds = [...new Set(rows.map((r) => r.job_assignment_id))];
			const { members, checked } = yield* Effect.all(
				{
					members:
						keys === null
							? Effect.succeed([])
							: ctx.query
									.sys_user({ name: 'default', where: keys.where })
									.pipe(Effect.map(({ rows }) => rows)),
					checked: ctx.query
						.job_assignments({
							name: 'row',
							as_of: 'write',
							where: { id: { in: jobIds }, suspicion_checked_at: { is_null: false } }
						})
						.pipe(Effect.map(({ rows }) => rows))
				},
				{ concurrency: 'unbounded' }
			);
			const sets = rows.map((row) => ({
				...row,
				sender_user_id: senderMemberId(row.sender, members)
			}));
			if (checked.length === 0) return sets;
			return {
				sets,
				with: {
					job_assignments: {
						update: checked.map((job) => ({
							target: { id: job.id, revision: job.revision },
							set: { suspicion_checked_at: null }
						}))
					}
				}
			};
		}
	}
});
