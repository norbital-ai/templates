import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'Message intake authority: classifies WhatsApp/email messages, updates project tasks, logs activities, and creates draft variation orders and commercial documents without modifying projects, cost estimates, or existing contracts/documents.',
	grants: {
		projects: { read: true },
		contacts: { read: true },
		project_messages: {
			read: true,
			update: {
				fields: [
					'detail',
					'transcription',
					'transcription_error',
					'classification',
					'classified_by',
					'classified_at',
					'reason',
					'project_id',
					'contact_id',
					'extraction_status',
					'extraction_summary',
					'extracted_at'
				]
			}
		},
		tasks: {
			read: true,
			create: {},
			update: {
				fields: [
					'progress_pct',
					'status',
					'priority',
					'trade_specialty',
					'zone',
					'schedule_range',
					'attachments',
					'last_updated_on',
					'source_message_id'
				],
				moves: {
					status: [
						'todo->in_progress',
						'todo->blocked',
						'todo->done',
						'in_progress->blocked',
						'in_progress->done',
						'in_progress->todo',
						'blocked->in_progress',
						'blocked->todo'
					]
				}
			}
		},
		activities: { read: true, create: {} },
		contracts: { read: true, create: {} },
		commercial_documents: { read: true, create: {} },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true }
	}
});
