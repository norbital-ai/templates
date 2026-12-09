import { Effect } from 'effect';
import { isArray } from 'effect/Array';
import { automation, files_of, new_id, type Id, type Where } from '@norbital-ai/fuselage';
import { conversationId, jsonField, sentMailHandle, voiceNote } from '../lib/conversations.js';
import {
	messageImportWhere,
	newestOf,
	selectBatch,
	skipRacedWrite
} from '../lib/message-import.js';
import { readClassifier } from '../lib/classifier.js';

/** Old history read per run: filed rows past the prefix drop out, and still a full batch unfiled can remain. */
const OLDEST_PAGE = 50;
/** Messages filed per run unless a start names a smaller catch-up batch. */
const BATCH = 25;
/** The conversation definitions whose messages HQ files: the workspace's accounts and members' own (`personal_*`). */
const TRANSPORTS = [
	'email',
	'whatsapp',
	'telegram',
	'slack',
	'discord',
	'personal_email',
	'personal_whatsapp'
] as const;

export default automation({
	description:
		'Mirrors members’ WhatsApp and mailbox accounts and the workspace’s WhatsApp, email, Telegram, Slack and Discord accounts into the shared CRM intake table; a voice note is filed as its transcript, images and documents as its attachments.',
	// captured messages, a burst at a time; a widened import start or a connection whose classifier is turned on
	// admits stored history, which the backlog scan files
	on: [
		{ model: 'sys_message', verbs: ['create'] },
		{ model: 'sys_integration', verbs: ['update'], changed: ['import_start', 'classifier'] }
	],
	batch: '2s',
	input: { batch: { kind: 'int', optional: true } },
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		const batch = Math.min(input.batch ?? BATCH, BATCH);
		const connections = (yield* ctx.query({
			sys_integration: {
				// a member's own accounts and the workspace's (Telegram, Slack and Discord bots are always the workspace's)
				where: { integration: { in: [...TRANSPORTS] } },
				fields: ['integration', 'import_start', 'classifier']
			}
		})).sys_integration;
		const owned = yield* Effect.filter(connections.rows, (r) =>
			readClassifier(r.classifier).pipe(Effect.map((cfg) => cfg.enabled))
		);
		if (owned.length === 0) return;
		// a member's own mailbox or number files under its platform, as the workspace's does
		const transportOf = new Map(owned.map((r) => [r.id, r.integration.replace(/^personal_/, '')]));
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
		/** The candidates an activity already names (filed past the prefix, or by a run since): not filed again. */
		const filedOf = Effect.fnUntraced(function* (candidates: readonly Id<'sys_message'>[]) {
			return new Set(
				(yield* ctx.query({
					activities: {
						where: { source_message: { in: candidates } },
						fields: ['source_message'],
						limit: Math.max(candidates.length, 1)
					}
				})).activities.rows.map((row) => row.source_message)
			);
		});
		/** The messages just captured, oldest first: the run reads no history (a raced or larger burst queues the backlog scan). */
		const intake = Effect.fnUntraced(function* (records: readonly Id<'sys_message'>[]) {
			const fresh = (yield* ctx.query({
				sys_message: {
					where: { ...boundary, id: { in: records } },
					fields,
					order_by: { seq: 'asc' },
					limit: Math.max(records.length, 1)
				}
			})).sys_message.rows;
			const taken = yield* filedOf(fresh.map((row) => row.id));
			const unfiled = fresh.filter((row) => !taken.has(row.id));
			return { messages: unfiled.slice(0, batch), more: unfiled.length > batch };
		});
		/** Stored history the boundary admits, past its longest filed prefix, beside each provider's newest. */
		const backlog = Effect.fnUntraced(function* () {
			// a message is filed when an activity names it: the activity's `source_message` layer (a system model has no tenant layer)
			const filed = { source_message: { is: boundary } } as const;
			/** Whether every message of the boundary up to `seq` is filed: as many activities name one as there are. */
			const filedThrough = Effect.fnUntraced(function* (seq: number) {
				const counts = yield* ctx.query({
					sys_message: { where: { ...boundary, seq: { lte: seq } }, aggregate: { count: true } },
					activities: { where: { ...filed, source_seq: { lte: seq } }, aggregate: { count: true } }
				});
				return counts.sys_message.count === counts.activities.count;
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
			if (last === undefined) return { messages: [], more: false };
			// a whole page of filed history: every lane reads past the longest filed prefix (by sequence), so it never fills one
			let low = 0;
			if (page.length === OLDEST_PAGE && (yield* filedThrough(last.seq))) {
				const newest = (yield* ctx.query({
					sys_message: { where: boundary, fields: ['seq'], order_by: { seq: 'desc' }, limit: 1 }
				})).sys_message.rows[0];
				if (newest === undefined || (yield* filedThrough(newest.seq)))
					return { messages: [], more: false };
				let high = newest.seq;
				low = last.seq;
				while (high - low > 1) {
					const mid = Math.floor((low + high) / 2);
					if (yield* filedThrough(mid)) low = mid;
					else high = mid;
				}
			}
			const where: Where<'sys_message'> = { ...boundary, seq: { gt: low } };
			/** Each lane narrows the shared import boundary; an explicit type keeps the merged predicate checkable. */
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
							// Two differently ordered pages: a read request names a model once.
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
												where: narrowed({
													integration,
													source_at: { is_null: true }
												}),
												fields,
												order_by: [{ created_at: 'desc' }, { seq: 'desc' }],
												limit: 4
											}
										})
										.pipe(Effect.map((answer) => answer.sys_message))
								],
								{ concurrency: 3 }
							);
							return newestOf([...dated.rows, ...undated.rows], 4);
						}),
						{ concurrency: 3 }
					)
				],
				{ concurrency: 2 }
			);
			const taken = yield* filedOf([...oldest.rows, ...recent.flat()].map((row) => row.id));
			const messages = selectBatch(oldest.rows, recent, taken, batch);
			return {
				messages,
				more: messages.length === batch || oldest.rows.length === OLDEST_PAGE
			};
		});
		const trigger = ctx.trigger;
		const { messages, more } =
			trigger.kind === 'system' &&
			trigger.cause === 'write' &&
			trigger.model === 'sys_message' &&
			!trigger.overflow
				? yield* intake([...trigger.records])
				: yield* backlog();
		if (messages.length === 0) {
			if (more) yield* ctx.schedule('sync_messages', input, { key: 'crm-message-sync-backlog' });
			return;
		}
		const messageIds = messages.map((m) => m.id);
		const contentRows = (yield* ctx.query({
			sys_message: {
				where: { id: { in: messageIds } },
				fields: ['text', 'email', 'conversation'],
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
		const voiceNotes: {
			id: ReturnType<typeof new_id<'activities'>>;
			note: NonNullable<ReturnType<typeof voiceNote>>;
		}[] = [];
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
				yield* Effect.logWarning(
					`Skipping message ${m.id}: unmapped integration ${m.integration ?? 'null'}`
				);
				continue;
			}
			// a voice note with no text is filed as its transcript, the audio kept as the activity's recording
			const inputs = conversation?.inputs;
			const own = isArray(inputs)
				? inputs.filter((file) => jsonField(file, 'message') === m.id)
				: [];
			const note = (m.text ?? '') === '' ? voiceNote(own) : null;
			// images and documents the message carried, read with its text when its job's scope is extracted
			const attachments = files_of(own).filter((file) => file.id !== note?.id);
			const id = new_id('activities');
			if (note !== null) voiceNotes.push({ id, note });
			creates.push({
				id,
				kind: 'message' as const,
				external_id: m.id,
				source_message: m.id,
				source_seq: m.seq,
				transport,
				subject: String(jsonField(m.email, 'subject') ?? m.sender_name ?? m.sender ?? 'Message'),
				// a Telegram, Slack or Discord sender is a user id: prefixed so it is never read as a phone number
				handle:
					transport === 'email' && m.direction === 'outbound'
						? sentMailHandle(m.email)
						: (transport === 'telegram' || transport === 'slack' || transport === 'discord') &&
							  m.sender != null
							? `${transport}:${m.sender}`
							: (m.sender ?? ''),
				detail: m.text ?? '',
				direction: m.direction === 'outbound' ? ('outbound' as const) : ('inbound' as const),
				occurred_at: m.source_at ?? m.sent_at ?? m.created_at,
				...(attachments.length > 0 ? { attachments: attachments.map(file_ref) } : {}),
				// a voice note awaits classification until its transcript is the detail; the meeting transcriber never queues it
				...(note === null
					? { classification: 'pending' as const }
					: { recording: file_ref(note), transcription: 'none' as const })
			});
		}
		let raced = false;
		if (creates.length > 0) {
			// the account, its member and the thread are the source message's own (the activities transform derives them)
			// the import selection may change after this run read it: that batch is skipped, not the run
			const outcome = yield* skipRacedWrite(ctx.act({ 'activities.create': creates }));
			raced = outcome === null;
			if (outcome !== null) {
				if (outcome.kind !== 'committed')
					return yield* ctx.refuse('errors.intake_failed', { values: { kind: outcome.kind } });
				if (voiceNotes.length > 0) {
					const revisionById = new Map(
						outcome.records.filter((r) => r.model === 'activities').map((r) => [r.id, r.revision])
					);
					const voiceUpdates = [];
					for (const { id, note } of voiceNotes) {
						const revision = revisionById.get(id);
						if (revision === undefined) continue;
						const heard = yield* ctx.convert.ingest(file_ref(note), { diarize: false }).pipe(
							Effect.map(
								(got) => (got.kind === 'document' ? got.transcript : undefined)?.segments ?? []
							),
							Effect.map((segments) => ({
								detail: segments.map((segment) => segment.text.trim()).join(' '),
								transcription: 'done' as const
							})),
							Effect.catchTags({
								Unavailable: (error) =>
									Effect.succeed({
										detail: '[voice note — transcription unavailable]',
										transcription: 'unavailable' as const,
										transcription_error: error.reason
									}),
								FacilityFailure: (error) =>
									Effect.succeed({
										detail: '[voice note — transcription failed]',
										transcription: 'failed' as const,
										transcription_error: error.message
									})
							})
						);
						voiceUpdates.push({
							target: { id, revision },
							set: { ...heard, classification: 'pending' as const }
						});
					}
					if (voiceUpdates.length > 0) {
						yield* ctx.act({ 'activities.update': voiceUpdates });
					}
				}
			}
		}
		yield* ctx.schedule('classify_messages', {}, { key: 'crm-message-classification-backlog' });
		yield* ctx.progress({ text: `${messages.length} personal account items synced` });
		if (more || raced)
			yield* ctx.schedule('sync_messages', input, { key: 'crm-message-sync-backlog' });
	}
});
