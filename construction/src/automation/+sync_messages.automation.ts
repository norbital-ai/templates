import { Effect } from 'effect';
import { isArray } from 'effect/Array';
import { automation, files_of, type Id, type Where } from '@norbital-ai/fuselage';
import { conversationId, jsonField, sentMailHandle, voiceNote } from '../lib/conversations.js';
import {
	messageImportWhere,
	newestOf,
	selectBatch,
	skipRacedWrite
} from '../lib/message-import.js';
import { readClassifier } from '../lib/classifier.js';

const OLDEST_PAGE = 50;
const BATCH = 25;
/** The conversation definitions whose messages are filed: the workspace's accounts and members' own (`personal_*`). */
const TRANSPORTS = ['whatsapp', 'email', 'personal_whatsapp', 'personal_email'] as const;

type SyncTransport = 'whatsapp' | 'email';
/** A definition's transport: a member's own number or mailbox files as the workspace's does. */
const syncTransport = (definition: string): SyncTransport | undefined => {
	const transport = definition.replace(/^personal_/, '');
	return transport === 'whatsapp' || transport === 'email' ? transport : undefined;
};

export default automation({
	description:
		'Files each WhatsApp and email message as it lands, personal and workspace accounts alike, into project_messages with its voice note and attachments (site photos, PO/DO/invoice PDFs); the message model files it from there. Messages that land are filed by id; a start by hand, a connection change or a burst past the batch scans the backlog.',
	on: [
		{ model: 'sys_message', verbs: ['create'] },
		// a connection that starts filing (or files from an earlier day) has a backlog to scan
		{ model: 'sys_integration', verbs: ['update'], changed: ['classifier', 'import_start'] }
	],
	batch: '2s',
	input: { batch: { kind: 'int', optional: true } },
	policies: ['construction_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		const batch = Math.min(input.batch ?? BATCH, BATCH);
		const connections = (yield* ctx.query({
			sys_integration: {
				where: { integration: { in: [...TRANSPORTS] } },
				fields: ['integration', 'import_start', 'classifier'],
				limit: 200
			}
		})).sys_integration;
		const owned: (typeof connections.rows)[number][] = [];
		const transportOf = new Map<Id<'sys_integration'>, SyncTransport>();
		for (const r of connections.rows) {
			if (!(yield* readClassifier(r.classifier)).enabled) continue;
			const transport = syncTransport(r.integration);
			if (transport === undefined) {
				return yield* ctx.refuse('errors.intake_failed', {
					values: { kind: `unsupported_transport:${r.integration}` }
				});
			}
			owned.push(r);
			transportOf.set(r.id, transport);
		}
		if (owned.length === 0) return;
		const boundary = {
			...(yield* messageImportWhere(owned, ctx)),
			deleted_at: { is_null: true }
		} as const;
		const fields = [
			'seq',
			'integration',
			'direction',
			'sender',
			'sender_name',
			'source_at',
			'sent_at',
			'created_at'
		] as const;
		const filedOf = Effect.fnUntraced(function* (ids: readonly Id<'sys_message'>[]) {
			const taken = (yield* ctx.query({
				project_messages: {
					where: { source_message: { in: [...ids] } },
					fields: ['source_message'],
					limit: Math.max(1, ids.length)
				}
			})).project_messages.rows.map((row) => row.source_message);
			return new Set<string | null>(taken);
		});
		const trigger = ctx.trigger;
		// messages that just landed are filed by id; a person's start, a connection change or an overflowing burst scans
		const landed =
			trigger.kind === 'system' &&
			trigger.cause === 'write' &&
			trigger.model === 'sys_message' &&
			trigger.overflow !== true
				? trigger.records
				: null;
		let messages: readonly { readonly id: Id<'sys_message'>; readonly seq: number }[];
		let backlog: boolean;
		if (landed !== null) {
			if (landed.length === 0) return;
			const rows = (yield* ctx.query({
				sys_message: {
					where: { ...boundary, id: { in: [...landed] } },
					fields,
					order_by: { seq: 'asc' },
					limit: landed.length
				}
			})).sys_message.rows;
			const taken = yield* filedOf(rows.map((row) => row.id));
			const unfiled = rows.filter((row) => !taken.has(row.id));
			messages = unfiled.slice(0, batch);
			backlog = unfiled.length > batch;
		} else {
			const filed = { source_message: { is: boundary } } as const;
			const filedThrough = Effect.fnUntraced(function* (seq: number) {
				const counts = yield* ctx.query({
					sys_message: { where: { ...boundary, seq: { lte: seq } }, aggregate: { count: true } },
					project_messages: {
						where: { ...filed, source_seq: { lte: seq } },
						aggregate: { count: true }
					}
				});
				return counts.sys_message.count === counts.project_messages.count;
			});
			const page = (yield* ctx.query({
				sys_message: {
					where: boundary,
					fields: ['seq'],
					order_by: { seq: 'asc' },
					limit: OLDEST_PAGE
				}
			})).sys_message.rows;
			const last = page.at(-1);
			if (last === undefined) return;
			let low = 0;
			if (page.length === OLDEST_PAGE && (yield* filedThrough(last.seq))) {
				const newest = (yield* ctx.query({
					sys_message: { where: boundary, fields: ['seq'], order_by: { seq: 'desc' }, limit: 1 }
				})).sys_message.rows[0];
				if (newest === undefined || (yield* filedThrough(newest.seq))) return;
				let high = newest.seq;
				low = last.seq;
				while (high - low > 1) {
					const mid = Math.floor((low + high) / 2);
					if (yield* filedThrough(mid)) low = mid;
					else high = mid;
				}
			}
			const where: Where<'sys_message'> = { ...boundary, seq: { gt: low } };
			const narrowed = (lane: Where<'sys_message'>): Where<'sys_message'> => ({
				...where,
				...lane
			});
			const [oldest, recent] = yield* Effect.all(
				[
					ctx
						.query({
							sys_message: {
								where: narrowed({ integration: { in: owned.map((r) => r.id) } }),
								fields,
								order_by: { seq: 'asc' },
								limit: OLDEST_PAGE
							}
						})
						.pipe(Effect.map((answer) => answer.sys_message)),
					Effect.forEach(
						[...new Set(owned.map((r) => r.integration))],
						Effect.fnUntraced(function* (provider) {
							const integration = {
								in: owned.filter((r) => r.integration === provider).map((r) => r.id)
							};
							const [dated, undated] = yield* Effect.all(
								[
									ctx
										.query({
											sys_message: {
												where: narrowed({ integration, source_at: { is_null: false } }),
												fields,
												order_by: [{ source_at: 'desc' }, { seq: 'desc' }],
												limit: 4
											}
										})
										.pipe(Effect.map((answer) => answer.sys_message)),
									ctx
										.query({
											sys_message: {
												where: narrowed({ integration, source_at: { is_null: true } }),
												fields,
												order_by: [{ created_at: 'desc' }, { seq: 'desc' }],
												limit: 4
											}
										})
										.pipe(Effect.map((answer) => answer.sys_message))
								],
								{ concurrency: 3 }
							);
							return yield* newestOf([...dated.rows, ...undated.rows], 4);
						}),
						{ concurrency: 3 }
					)
				],
				{ concurrency: 2 }
			);
			const taken = yield* filedOf([...oldest.rows, ...recent.flat()].map((row) => row.id));
			messages = selectBatch(oldest.rows, recent, taken, batch);
			backlog = messages.length === batch || oldest.rows.length === OLDEST_PAGE;
		}
		if (messages.length === 0) return;

		// Batch-fetch message contents and conversations once instead of N+1 queries inside the loop.
		const messageIds = messages.map((m) => m.id);
		const contentRows = (yield* ctx.query({
			sys_message: {
				where: { id: { in: messageIds } },
				fields: [...fields, 'text', 'email', 'conversation'],
				limit: messageIds.length
			}
		})).sys_message.rows;
		const contentById = new Map(contentRows.map((row) => [row.id, row]));

		const convIds = [
			...new Set(
				contentRows.flatMap((row) =>
					row.conversation === null ? [] : [conversationId(row.conversation)]
				)
			)
		];
		const convRows =
			convIds.length === 0
				? []
				: (yield* ctx.query({
						sys_conversation: {
							where: { id: { in: convIds } },
							fields: ['inputs'],
							limit: convIds.length
						}
					})).sys_conversation.rows;
		const convById = new Map(convRows.map((row) => [row.id, row]));

		const creates = [];
		for (const metadata of messages) {
			const content = contentById.get(metadata.id);
			if (content === undefined) continue;
			const conversation =
				content.conversation === null
					? undefined
					: convById.get(conversationId(content.conversation));
			const m = { ...metadata, ...content };
			const transport = m.integration === null ? undefined : transportOf.get(m.integration);
			if (transport === undefined) {
				return yield* ctx.refuse('errors.intake_failed', { values: { kind: 'unknown_transport' } });
			}
			const direction =
				m.direction === 'outbound'
					? ('outbound' as const)
					: m.direction === 'inbound'
						? ('inbound' as const)
						: null;
			if (direction === null) {
				return yield* ctx.refuse('errors.intake_failed', { values: { kind: 'unknown_direction' } });
			}
			const inputs = conversation?.inputs;
			const own = isArray(inputs)
				? inputs.filter((file) => jsonField(file, 'message') === m.id)
				: [];
			const note = (m.text ?? '') === '' ? voiceNote(own) : null;
			const attachments = files_of(own).filter((file) => file.id !== note?.id);
			const handle =
				transport === 'email' && direction === 'outbound'
					? (sentMailHandle(m.email) ?? '')
					: (m.sender ?? '');
			creates.push({
				source_message: m.id,
				source_seq: m.seq,
				transport,
				direction,
				subject: String(
					jsonField(m.email, 'subject') ?? m.sender_name ?? m.sender ?? 'Site message'
				),
				sender_name: m.sender_name ?? m.sender ?? null,
				handle,
				detail: m.text ?? '',
				occurred_at: m.source_at ?? m.sent_at ?? m.created_at,
				...(attachments.length > 0 ? { attachments: attachments.map(file_ref) } : {}),
				...(note === null
					? { classification: 'pending' as const, transcription: 'none' as const }
					: {
							recording: file_ref(note),
							classification: 'pending' as const,
							transcription: 'pending' as const
						})
			});
		}
		if (creates.length > 0) {
			const outcome = yield* skipRacedWrite(
				ctx.act(
					{ 'project_messages.create': creates },
					{ key: `sync-msg:${creates.map((row) => row.source_message).join(',')}` }
				)
			);
			if (outcome !== null && outcome.kind !== 'committed') {
				return yield* ctx.refuse('errors.intake_failed', { values: { kind: outcome.kind } });
			}
		}

		yield* ctx.progress({ text: `${messages.length} WhatsApp/email messages synced` });
		if (backlog) {
			yield* ctx.schedule('sync_messages', input, {
				key: 'construction-sync-backlog'
			});
		}
	}
});
