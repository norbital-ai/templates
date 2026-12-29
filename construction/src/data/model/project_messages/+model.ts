import { Effect } from 'effect';
import {
	model,
	type CreateInput,
	type Row,
	type StoredTree,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { MESSAGE_PARTS } from '../../../service/message_import/+service.js';
import { messageImportAllows } from '../../../service/message_import/io.js';

const SOURCE = [
	'source_message',
	'source_user',
	'source_key',
	'thread_key',
	'source_seq',
	'transport',
	'handle',
	'direction'
] as const;

type Patch = Partial<CreateInput<'project_messages'>>;
type Entry = {
	readonly input: Patch;
	readonly after: Patch;
	readonly before: StoredTree<'project_messages', 'update'> | undefined;
};

/** What still waits to be filed: a voice note to transcribe, a route to find, or useful content to extract. */
const needsFiling = (row: Row<'project_messages'>) =>
	row.transcription === 'pending' ||
	row.classification === 'pending' ||
	(row.classification === 'useful' &&
		row.project_id != null &&
		row.extraction_status === 'pending');

const ids = <T>(values: readonly (T | null | undefined)[]) => [
	...new Set(values.filter((v): v is T => v != null))
];

const derived = Effect.fnUntraced(function* (
	entries: readonly Entry[],
	ctx: WriteCtx<'project_messages'>
) {
	const member = ctx.actor.kind === 'member' ? ctx.actor : null;
	const sourceIds = ids(entries.map(({ after }) => after.source_message));
	const sourceMessages =
		sourceIds.length === 0
			? []
			: (yield* ctx.query.sys_message({
					name: 'default',
					where: { id: { in: sourceIds } },
					limit: sourceIds.length,
					omit: ['text', 'email', 'addressed', ...MESSAGE_PARTS],
					as_of: 'write'
				})).rows;
	const integrationIds = ids(sourceMessages.map((m) => m.integration));
	const sourceAccounts =
		integrationIds.length === 0
			? []
			: (yield* ctx.query.sys_integration({
					name: 'default',
					where: { id: { in: integrationIds } },
					limit: integrationIds.length,
					as_of: 'write'
				})).rows;

	const result: Patch[] = [];
	for (const [row, { input, before, after }] of entries.entries()) {
		const source = sourceMessages.find((m) => m.id === after.source_message);
		const account = sourceAccounts.find((a) => a.id === source?.integration);
		if (before === undefined && source !== undefined && account !== undefined) {
			if (!(yield* messageImportAllows(account, source, ctx))) {
				return yield* ctx.refuse('errors.source_outside_import', { field: 'source_message', row });
			}
		}
		const byHand =
			member !== null && before !== undefined && input.classified_by === undefined ? before : null;
		const manualFiled =
			byHand !== null && input.project_id != null && input.project_id !== byHand.project_id;
		// a person's own answer stands: no classifier or directory change routes the message again
		const manualAnswer =
			byHand !== null &&
			input.classification !== undefined &&
			input.classification !== 'pending' &&
			input.classification !== byHand.classification;
		result.push({
			...(account?.owner != null ? { source_user: account.owner } : {}),
			...(source == null
				? {}
				: {
						source_key: source.integration,
						thread_key: source.conversation ?? source.thread ?? source.id
					}),
			...(manualFiled
				? {
						classification: 'useful' as const,
						classified_by: 'manual' as const,
						classified_at: ctx.now,
						reason: input.reason ?? 'Project assigned manually.',
						extraction_status: 'pending' as const
					}
				: manualAnswer
					? { classified_by: 'manual' as const, classified_at: ctx.now }
					: {})
		});
	}
	return result;
});

export default model('project_messages', {
	description: 'models.project_messages.description',
	icon: 'lucide:message-square-text',
	record_label: 'record.subject',
	fields: {
		subject: { kind: 'text' },
		transport: {
			kind: 'enum',
			values: ['whatsapp', 'email', 'manual'],
			default: 'whatsapp'
		},
		direction: { kind: 'enum', values: ['inbound', 'outbound'], default: 'inbound' },
		handle: { kind: 'text', optional: true },
		sender_name: { kind: 'text', optional: true },
		detail: { kind: 'text', format: 'markdown', optional: true },
		occurred_at: { kind: 'instant', default: { var: 'now' } },
		attachments: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true, optional: true },
		recording: { kind: 'file', accept: ['audio/*', 'video/*'], max: '20MiB', optional: true },
		transcription: {
			kind: 'enum',
			values: ['none', 'pending', 'done', 'failed', 'unavailable'],
			default: 'none'
		},
		transcription_error: { kind: 'text', optional: true },
		classification: {
			kind: 'enum',
			values: ['pending', 'useful', 'ignored', 'review'],
			default: 'pending'
		},
		classified_by: {
			kind: 'enum',
			values: ['hard_filter', 'model', 'manual'],
			optional: true
		},
		classified_at: { kind: 'instant', optional: true },
		reason: { kind: 'text', optional: true },
		extraction_status: {
			kind: 'enum',
			values: ['pending', 'extracted', 'none', 'failed'],
			default: 'pending'
		},
		extraction_summary: { kind: 'text', optional: true },
		extracted_at: { kind: 'instant', optional: true },
		source_key: { kind: 'text', optional: true, hidden: true },
		thread_key: { kind: 'text', optional: true, hidden: true },
		source_seq: { kind: 'int', optional: true, hidden: true },
		source_message: {
			kind: 'ref',
			to: 'sys_message',
			inverse: 'project_messages',
			optional: true
		},
		source_user: { kind: 'ref', to: 'sys_user', optional: true },
		project_id: {
			kind: 'ref',
			to: 'projects',
			inverse: 'messages',
			optional: true,
			on_delete: 'set_null'
		},
		contact_id: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'messages',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		one_message_per_native_message: { unique: ['source_message'] }
	},
	indexes: {
		by_occurred_at: { on: ['occurred_at'] },
		by_classification_seq: { on: ['classification', 'source_seq'] },
		by_thread: { on: ['source_key', 'thread_key', 'occurred_at'] },
		find: { text: ['subject', 'detail', 'sender_name', 'handle'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] },
			contact_id: { fields: ['full_name', 'company_name', 'role', 'trade_specialty'] },
			source_message: {
				fields: ['conversation', 'integration', 'source_at', 'sent_at', 'created_at', 'deleted_at']
			}
		},
		row: { fields: 'all' },
		/** What filing a message reads of it: it waits on AI for minutes, and an edit of anything here meanwhile stops its write. */
		intake: {
			fields: [
				'subject',
				'detail',
				'attachments',
				'recording',
				'transcription',
				'transport',
				'handle',
				'sender_name',
				'source_message',
				'occurred_at',
				'project_id',
				'contact_id',
				'classification',
				'extraction_status'
			]
		},
		/** Where a message's filing stands, without its text and files. */
		filing: {
			fields: [
				'source_message',
				'source_key',
				'handle',
				'occurred_at',
				'project_id',
				'recording',
				'transcription',
				'classification',
				'classified_by',
				'extraction_status'
			]
		}
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const patches = yield* derived(
				changes.map(({ set, after }) => ({ input: set, before: undefined, after })),
				ctx
			);
			return changes.map(({ set }, i) => ({ ...set, ...patches[i] }));
		},
		effect: function* (changes, ctx) {
			const pending = changes.flatMap(({ after }) => (needsFiling(after) ? [after.id] : []));
			if (pending.length > 0) {
				yield* ctx.schedule('file_project_messages', { ids: pending });
			}
		}
	},
	update: {
		fields: { exclude: SOURCE },
		transform: function* (changes, ctx) {
			const patches = yield* derived(
				changes.map(({ before, set, after }) => ({ input: set, before, after })),
				ctx
			);
			return changes.map(({ set }, i) => ({ ...set, ...patches[i] }));
		},
		effect: function* (changes, ctx) {
			const pending = changes.flatMap(({ before, after }) =>
				needsFiling(after) &&
				(before.classification !== after.classification ||
					before.extraction_status !== after.extraction_status ||
					before.transcription !== after.transcription ||
					before.project_id !== after.project_id)
					? [after.id]
					: []
			);
			if (pending.length > 0) {
				yield* ctx.schedule('file_project_messages', { ids: pending });
			}
		}
	}
});
