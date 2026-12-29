/**
 * Thin Effect I/O adapter for construction message intake: voice transcription, System 1
 * routing, System 2 autonomous task filing with fallback structured inference, stalled-run
 * recovery, and contact-driven requeuing.
 */
import { DateTime, Effect, Option, Result } from 'effect';
import {
	classifier_keeps_out,
	classifier_of,
	new_id,
	PlainDate,
	type AutomationCtx,
	type ClassifierConfig,
	type FileRef,
	type Id,
	type QueryRow,
	type Where,
	type WriteInput
} from '@norbital-ai/fuselage';
import { MESSAGE_PARTS } from '../message_import/+service.ts';
import { conversationId, skipRacedWrite } from '../message_import/io.ts';
import {
	buildFallbackExtractionWrites,
	buildFallbackInferenceMaterial,
	buildIgnoredRoutingPatch,
	buildSys1ClassificationRequest,
	buildSys2IntakeTask,
	chunkWindowSources,
	collectIntakeHandles,
	collectIntakeSourceLookups,
	EXTRACTION_OUTPUT,
	handlesOf,
	INTAKE_ITEMS_MAX,
	INTAKE_LIMITS,
	INTAKE_SYSTEM_PROMPT,
	isReadyForExtraction,
	partitionPriorWindowBatch,
	preparePendingRouting,
	READABLE_ATTACHMENT,
	resolveMessageContact,
	resolveSys1RoutingPatch,
	type RoutingPatch,
	type WindowSource
} from './+service.ts';

export { handlesOf };

function instantToLocalDate(instant: string, tz: string, fallback: PlainDate): PlainDate {
	const dt = DateTime.make(instant);
	if (Option.isNone(dt)) return fallback;
	const zone = DateTime.zoneMakeNamed(tz);
	if (Option.isNone(zone)) return fallback;
	return PlainDate.unsafe(DateTime.formatIsoDate(DateTime.setZone(dt.value, zone.value)));
}

type Ctx = Pick<
	AutomationCtx,
	| 'ai'
	| 'convert'
	| 'create'
	| 'now'
	| 'query'
	| 'schedule'
	| 'today'
	| 'transaction'
	| 'tz'
	| 'update'
>;

type IntakeItem = QueryRow<'project_messages', 'intake'>;
type DirectoryProject = QueryRow<'projects', 'directory'>;
type SourceMessageRow = Omit<
	QueryRow<'sys_message', 'default'>,
	'text' | 'email' | (typeof MESSAGE_PARTS)[number]
>;
type PriorMessageRow = Omit<
	QueryRow<'sys_message', 'default'>,
	'email' | (typeof MESSAGE_PARTS)[number]
>;

type TranscriptionPatch =
	| {
			readonly detail: string;
			readonly transcription: 'done';
			readonly transcription_error: null;
	  }
	| {
			readonly detail: string;
			readonly transcription: 'unavailable' | 'failed';
			readonly transcription_error: string;
	  };

type PendingExtraction = {
	readonly item: IntakeItem;
	readonly revision: number;
	readonly detail: string;
	readonly projectId: Id<'projects'>;
	readonly contactId: Id<'contacts'> | null;
	readonly conversationId: string | null;
};

const readWindowBatch = (
	batch: readonly WindowSource<Id<'sys_message'>>[],
	ctx: Pick<Ctx, 'query'>
) =>
	ctx.query.sys_message({
		name: 'default',
		where: {
			or: batch.map(({ conversation, seq }) => ({
				conversation: { eq: conversation },
				seq: { lt: seq }
			})),
			deleted_at: { is_null: true }
		},
		order_by: { seq: 'desc' },
		limit: INTAKE_LIMITS.window * batch.length,
		omit: ['email', ...MESSAGE_PARTS]
	});

const loadPriorWindows = Effect.fnUntraced(function* (
	windowed: readonly WindowSource<Id<'sys_message'>>[],
	ctx: Pick<Ctx, 'query'>
) {
	const found = new Map<Id<'sys_message'>, PriorMessageRow[]>();
	const batches = chunkWindowSources(windowed, INTAKE_ITEMS_MAX);
	while (batches.length > 0) {
		const batch = batches.pop();
		if (batch === undefined) break;
		const page = yield* readWindowBatch(batch, ctx);
		const { resolved, nextBatches } = partitionPriorWindowBatch(
			batch,
			page.rows,
			page.next !== null,
			INTAKE_LIMITS.window
		);
		for (const [id, prior] of resolved) found.set(id, prior);
		for (const nextBatch of nextBatches) batches.push(nextBatch);
	}
	return found;
});

const loadSourceRows = (sourceIds: readonly Id<'sys_message'>[], ctx: Pick<Ctx, 'query'>) => {
	const emptySources: readonly SourceMessageRow[] = [];
	if (sourceIds.length === 0) return Effect.succeed({ rows: emptySources });
	return ctx.query.sys_message({
		name: 'default',
		where: { id: { in: [...sourceIds] } },
		limit: sourceIds.length,
		omit: ['text', 'email', ...MESSAGE_PARTS]
	});
};

const loadAccountsAndGroups = Effect.fnUntraced(function* (
	integrationIds: readonly Id<'sys_integration'>[],
	convIds: readonly Id<'sys_conversation'>[],
	windowed: readonly WindowSource<Id<'sys_message'>>[],
	ctx: Pick<Ctx, 'query'>
) {
	const accountsQuery =
		integrationIds.length === 0
			? Effect.succeed([])
			: ctx.query
					.sys_integration({
						name: 'default',
						where: { id: { in: [...integrationIds] } },
						limit: integrationIds.length,
						// a connection's health moves by itself, and nothing here depends on its settings
						omit: ['name', 'active', 'configuration', 'import_start', 'listen', 'status']
					})
					.pipe(Effect.map((r) => r.rows));
	const groupsQuery =
		convIds.length === 0
			? Effect.succeed([])
			: ctx.query
					.sys_conversation({
						name: 'default',
						where: { id: { in: [...convIds] } },
						limit: convIds.length,
						// what a reply in the thread moves while messages are filed
						omit: [
							'title',
							'envoy',
							'inputs',
							'outputs',
							'status',
							'lease_until',
							'lease_turn',
							'archived_at',
							'model',
							'plan',
							'updated_at'
						]
					})
					.pipe(Effect.map((r) => r.rows));
	const [accounts, groups, windows] = yield* Effect.all([
		accountsQuery,
		groupsQuery,
		loadPriorWindows(windowed, ctx)
	]);
	const classifierByIntegration = new Map<Id<'sys_integration'>, ClassifierConfig>(
		yield* Effect.forEach(accounts, (a) =>
			classifier_of(a.classifier).pipe(Effect.map((cfg) => [a.id, cfg] as const))
		)
	);
	return { classifierByIntegration, groups, windows };
});

const loadIntakeContacts = Effect.fnUntraced(function* (
	keys: readonly string[],
	ctx: Pick<Ctx, 'query'>
) {
	if (keys.length === 0) return { contacts: [], partnerContracts: [] };
	const contacts = (yield* ctx.query.contacts({
		name: 'handles',
		where: { or: [{ email_key: { in: [...keys] } }, { phone_key: { in: [...keys] } }] },
		limit: INTAKE_LIMITS.contacts
	})).rows;
	const contactIds = contacts.map((c) => c.id);
	if (contactIds.length === 0) return { contacts, partnerContracts: [] };
	const partnerContracts = (yield* ctx.query.contracts({
		name: 'parties',
		where: {
			contact_id: { in: contactIds },
			status: { in: ['draft', 'under_review', 'active'] }
		}
	})).rows;
	return { contacts, partnerContracts };
});

const loadIntakeContext = Effect.fnUntraced(function* (
	items: readonly IntakeItem[],
	ctx: Pick<Ctx, 'query'>
) {
	const sourceIds = items.flatMap((m) => (m.source_message == null ? [] : [m.source_message]));
	const first = yield* Effect.all(
		{
			sources: loadSourceRows(sourceIds, ctx),
			projects: ctx.query.projects({
				name: 'directory',
				where: { status: { in: ['tendering', 'active', 'on_hold', 'defects_liability'] } },
				order_by: { project_name: 'asc' }
			})
		},
		{ concurrency: 'unbounded' }
	);
	const { sourceById, integrationIds, rawConversationIds, windowed } = collectIntakeSourceLookups(
		items,
		first.sources.rows
	);
	const convIds = rawConversationIds.map((id) => conversationId(id));
	const { classifierByIntegration, groups, windows } = yield* loadAccountsAndGroups(
		integrationIds,
		convIds,
		windowed,
		ctx
	);
	const { participantHandles, keys } = collectIntakeHandles(items, sourceById, groups);
	const { contacts, partnerContracts } = yield* loadIntakeContacts(keys, ctx);

	return {
		sourceById,
		projects: first.projects.rows,
		classifierByIntegration,
		participantHandles,
		windows,
		contacts,
		partnerContracts
	};
});

type LoadedIntakeContext = Effect.Success<ReturnType<typeof loadIntakeContext>>;

const transcribeIfPending = Effect.fnUntraced(function* (
	item: IntakeItem,
	ctx: Pick<Ctx, 'convert'>
): Effect.fn.Return<TranscriptionPatch | null> {
	if (item.transcription !== 'pending' || item.recording == null) return null;
	return yield* ctx.convert.ingest(item.recording, { diarize: false }).pipe(
		Effect.map((got) => (got.kind === 'document' ? got.transcript : undefined)?.segments ?? []),
		Effect.map((segments): TranscriptionPatch => ({
			detail: segments.map((s) => s.text.trim()).join(' '),
			transcription: 'done',
			transcription_error: null
		})),
		Effect.catchTags({
			Unavailable: (error) =>
				Effect.succeed<TranscriptionPatch>({
					detail: '[voice note — transcription unavailable]',
					transcription: 'unavailable',
					transcription_error: error.reason
				}),
			FacilityFailure: (error) =>
				Effect.succeed<TranscriptionPatch>({
					detail: '[voice note — transcription failed]',
					transcription: 'failed',
					transcription_error: error.message
				})
		})
	);
});

const routePendingMessage = Effect.fnUntraced(function* (input: {
	readonly item: IntakeItem;
	readonly detail: string;
	readonly sourceRow: SourceMessageRow | undefined;
	readonly contactId: Id<'contacts'> | null;
	readonly classifier: ClassifierConfig;
	readonly priorWindow: readonly PriorMessageRow[];
	readonly projects: readonly DirectoryProject[];
	readonly partnerContracts: readonly QueryRow<'contracts', 'parties'>[];
	readonly aiUnavailable: string | null;
	readonly ctx: Pick<Ctx, 'ai' | 'now'>;
}): Effect.fn.Return<{
	readonly routed: RoutingPatch;
	readonly aiUnavailable: string | null;
}> {
	const { item, detail, sourceRow, contactId, classifier, priorWindow, projects, ctx } = input;
	const email = item.transport === 'email';
	const filterText = `${email ? item.subject : ''}\n${detail}`;
	const keptOutByFilter =
		sourceRow !== undefined &&
		classifier_keeps_out(
			classifier,
			{ ...sourceRow, text: filterText },
			{ earlier: priorWindow, email }
		);
	const prep = preparePendingRouting({
		hasSourceMessage: item.source_message != null,
		classifierEnabled: classifier.enabled,
		keptOutByFilter,
		subject: item.subject,
		detail,
		contactId,
		partnerContracts: input.partnerContracts,
		projects
	});
	if (prep.kind === 'ignored') {
		return {
			routed: buildIgnoredRoutingPatch(prep.reason, contactId, ctx.now),
			aiUnavailable: input.aiUnavailable
		};
	}

	let aiUnavailable = input.aiUnavailable;
	let answer = null;
	if (aiUnavailable === null && prep.choices.length > 0) {
		const req = buildSys1ClassificationRequest({
			guidance: classifier.guidance ?? '',
			priorWindow,
			transport: item.transport,
			senderName: item.sender_name,
			handle: item.handle,
			subject: item.subject,
			detail,
			attachments: item.attachments ?? [],
			matchedContactProject: prep.matchedContactProject,
			choices: prep.choices
		});
		const decided = yield* ctx.ai.sys_1.decide(req).pipe(
			Effect.match({
				onFailure: (error) => ({
					failure: `System 1 ${error._tag === 'Unavailable' ? 'unavailable' : error.kind}.`
				}),
				onSuccess: (res) => ({ res })
			})
		);
		if ('failure' in decided) aiUnavailable = decided.failure;
		else answer = decided.res.answers;
	}

	return {
		routed: resolveSys1RoutingPatch({
			answer,
			choices: prep.choices,
			evident: prep.evident,
			aiUnavailable,
			contactId,
			now: ctx.now
		}),
		aiUnavailable
	};
});

const trySys2TaskExtraction = Effect.fnUntraced(function* (
	readyForExtraction: readonly PendingExtraction[],
	projects: readonly DirectoryProject[],
	ctx: Pick<Ctx, 'ai' | 'now'>
) {
	const projectById = new Map(projects.map((p) => [p.id, p] as const));
	const built = buildSys2IntakeTask({
		entries: readyForExtraction,
		projectById,
		now: ctx.now
	});
	return yield* ctx.ai.sys_2
		.task({
			key: 'intake',
			description: built.description,
			prompt: built.prompt,
			...(built.files.length > 0 ? { files: built.files } : {})
		})
		.pipe(
			Effect.map(() => true),
			Effect.catchTag('Unavailable', () => Effect.succeed(false))
		);
});

const recordFallbackConflict = Effect.fnUntraced(function* (
	messageId: Id<'project_messages'>,
	ctx: Pick<Ctx, 'query' | 'update'>
) {
	yield* Effect.logWarning(`ActConflict while filing project_message ${messageId}`);
	const latest = (yield* ctx.query.project_messages({
		name: 'filing',
		where: { id: { eq: messageId } },
		limit: 1
	})).rows[0];
	if (latest === undefined) return null;
	return yield* ctx.update.project_messages([
		{
			target: { id: messageId, revision: latest.revision },
			set: {
				extraction_status: 'failed' as const,
				extraction_summary: 'Not filed: concurrent edit conflict.'
			}
		}
	]);
});

const whenNonEmpty = <T, O>(rows: readonly T[], make: (rows: readonly T[]) => O): O[] =>
	rows.length > 0 ? [make(rows)] : [];

const commitFallbackWrites = Effect.fnUntraced(function* (
	item: IntakeItem,
	revision: number,
	writes: {
		readonly newTasks: WriteInput<'tasks.create'>;
		readonly taskUpdates: WriteInput<'tasks.update'>;
		readonly activities: WriteInput<'activities.create'>;
		readonly variations: WriteInput<'contracts.create'>;
		readonly documents: WriteInput<'commercial_documents.create'>;
		readonly extracted: WriteInput<'project_messages.update'>[number]['set'];
	},
	taskRevision: Map<string, number>,
	ctx: Pick<Ctx, 'create' | 'query' | 'transaction' | 'update'>
) {
	const target = { id: item.id, revision };
	const ops = [
		...whenNonEmpty(writes.newTasks, (rows) => ctx.create.tasks(rows)),
		...whenNonEmpty(writes.taskUpdates, (rows) => ctx.update.tasks(rows)),
		...whenNonEmpty(writes.activities, (rows) => ctx.create.activities(rows)),
		...whenNonEmpty(writes.variations, (rows) => ctx.create.contracts(rows)),
		...whenNonEmpty(writes.documents, (rows) => ctx.create.commercial_documents(rows)),
		ctx.update.project_messages([{ target, set: writes.extracted }])
	];
	const committed = yield* ctx.transaction(ops, { key: `file-msg:${item.id}:${revision}` }).pipe(
		Effect.catchTag('ActRefused', (refused) =>
			ctx.update.project_messages([
				{
					target,
					set: {
						extraction_status: 'failed' as const,
						extraction_summary: `Not filed: ${refused.message}`
					}
				}
			])
		),
		Effect.catchTag('ActConflict', () =>
			recordFallbackConflict(item.id, ctx).pipe(
				Effect.tapCause((cause) =>
					Effect.logWarning(`Failed to record conflict on project_message ${item.id}`, cause)
				),
				Effect.catch(() => Effect.succeed(null))
			)
		)
	);
	if (committed?.kind !== 'committed') return;
	for (const rec of committed.records) {
		if (rec.model === 'tasks' && taskRevision.has(rec.id)) taskRevision.set(rec.id, rec.revision);
	}
});

const runFallbackForEntry = Effect.fnUntraced(function* (input: {
	readonly entry: PendingExtraction;
	readonly project: DirectoryProject;
	readonly tasks: readonly QueryRow<'tasks', 'filing'>[];
	readonly contracts: readonly QueryRow<'contracts', 'filing'>[];
	readonly taskRevision: Map<string, number>;
	readonly taskFiles: Map<string, readonly FileRef[]>;
	readonly ctx: Ctx;
}) {
	const { entry, project, tasks, contracts, taskRevision, taskFiles, ctx } = input;
	const { item, revision, detail, contactId } = entry;
	const allFiles: readonly FileRef[] = item.attachments ?? [];
	const material = buildFallbackInferenceMaterial({
		project,
		today: ctx.today,
		item,
		detail,
		attachments: allFiles,
		tasks,
		contracts
	});
	const inferred = yield* ctx.ai.sys_2
		.infer({
			mode: 'multi',
			system: INTAKE_SYSTEM_PROMPT,
			prompt: `Analyse this WhatsApp/email construction message and extract structured task progression updates, site issues/defects/RFIs, draft variation orders, or PO/DO/Invoice/Progress Claim documents.\n\n${material}`,
			files: allFiles.filter((f) => READABLE_ATTACHMENT.test(f.mime)),
			output: EXTRACTION_OUTPUT
		})
		.pipe(
			Effect.map(Result.succeed),
			Effect.catchTags({
				FacilityFailure: (e) => Effect.succeed(Result.fail(e.message)),
				Unavailable: (e) => Effect.succeed(Result.fail(e.reason))
			})
		);

	const writes = Result.match(inferred, {
		onFailure: (reason) => ({
			newTasks: [],
			taskUpdates: [],
			activities: [],
			variations: [],
			documents: [],
			extracted: {
				extraction_status: 'failed' as const,
				extraction_summary: `Extraction unavailable: ${reason}`
			}
		}),
		onSuccess: (found) =>
			buildFallbackExtractionWrites({
				messageId: item.id,
				occurredAt: item.occurred_at,
				safeDate: instantToLocalDate(item.occurred_at, ctx.tz, ctx.today),
				now: ctx.now,
				contactId,
				attachments: allFiles,
				project,
				tasks,
				contracts,
				taskRevision,
				taskFiles,
				inferred: found,
				nextTaskId: () => new_id('tasks')
			})
	});

	yield* commitFallbackWrites(item, revision, writes, taskRevision, ctx);
});

const runFallbackExtraction = Effect.fnUntraced(function* (
	fallbackQueue: readonly PendingExtraction[],
	projects: readonly DirectoryProject[],
	ctx: Ctx
) {
	const filedProjects = [...new Set(fallbackQueue.map((entry) => entry.projectId))];
	const context = yield* Effect.all(
		{
			contracts: ctx.query.contracts({
				name: 'filing',
				where: {
					project_id: { in: filedProjects },
					status: { in: ['draft', 'under_review', 'active'] }
				}
			}),
			tasks: ctx.query.tasks({
				name: 'filing',
				where: {
					project_id: { in: filedProjects },
					status: { in: ['todo', 'in_progress', 'blocked'] }
				}
			})
		},
		{ concurrency: 'unbounded' }
	);
	const taskRevision = new Map(context.tasks.rows.map((t) => [t.id, t.revision]));
	const taskFiles = new Map<string, readonly FileRef[]>(
		context.tasks.rows.map((t) => [t.id, t.attachments ?? []])
	);

	for (const entry of fallbackQueue) {
		const project = projects.find((p) => p.id === entry.projectId);
		if (project === undefined) continue;
		yield* runFallbackForEntry({
			entry,
			project,
			tasks: context.tasks.rows.filter((t) => t.project_id === project.id),
			contracts: context.contracts.rows.filter((c) => c.project_id === project.id),
			taskRevision,
			taskFiles,
			ctx
		});
	}
});

const classifyIntakeItem = Effect.fnUntraced(function* (
	item: IntakeItem,
	loaded: LoadedIntakeContext,
	aiUnavailable: string | null,
	ctx: Pick<Ctx, 'ai' | 'convert' | 'now'>
) {
	const sourceRow =
		item.source_message == null ? undefined : loaded.sourceById.get(item.source_message);
	const integrationId = sourceRow?.integration;
	const classifier =
		integrationId != null
			? (loaded.classifierByIntegration.get(integrationId) ?? { enabled: true })
			: { enabled: true };
	const heard = yield* transcribeIfPending(item, ctx);
	const detail = heard?.detail ?? item.detail ?? '';
	const contact = resolveMessageContact(
		item.handle,
		loaded.participantHandles.get(item.id) ?? [],
		loaded.contacts
	);

	let routed: RoutingPatch | null = null;
	let nextAiUnavailable = aiUnavailable;
	if (item.classification === 'pending') {
		const res: {
			readonly routed: RoutingPatch;
			readonly aiUnavailable: string | null;
		} = yield* routePendingMessage({
			item,
			detail,
			sourceRow,
			contactId: contact?.id ?? null,
			classifier,
			priorWindow: sourceRow === undefined ? [] : (loaded.windows.get(sourceRow.id) ?? []),
			projects: loaded.projects,
			partnerContracts: loaded.partnerContracts,
			aiUnavailable,
			ctx
		});
		routed = res.routed;
		nextAiUnavailable = res.aiUnavailable;
	}

	return {
		sourceRow,
		heard,
		routed,
		detail,
		aiUnavailable: nextAiUnavailable
	};
});

const flushRoutingWrites = Effect.fnUntraced(function* (
	routingWrites: WriteInput<'project_messages.update'>[number][],
	ctx: Pick<Ctx, 'schedule' | 'update'>
) {
	if (routingWrites.length === 0) return;
	const wave = yield* skipRacedWrite(
		ctx.update.project_messages(routingWrites, {
			key: `route-msg:${routingWrites.map((w) => `${w.target.id}:${w.target.revision}`).join(',')}`
		})
	);
	if (wave === null)
		yield* ctx.schedule('file_project_messages', {
			ids: routingWrites.map((w) => w.target.id)
		});
});

function collectItemStep(
	item: IntakeItem,
	step: {
		readonly sourceRow: SourceMessageRow | undefined;
		readonly heard: TranscriptionPatch | null;
		readonly routed: RoutingPatch | null;
		readonly detail: string;
	},
	routingWrites: WriteInput<'project_messages.update'>[number][],
	readyForExtraction: PendingExtraction[]
) {
	const hasRoutingWrite = step.heard !== null || step.routed !== null;
	if (hasRoutingWrite) {
		routingWrites.push({
			target: { id: item.id, revision: item.revision },
			set: { ...(step.heard ?? {}), ...(step.routed ?? {}) }
		});
		return;
	}
	if (
		item.project_id !== null &&
		isReadyForExtraction({
			hasRoutingWrite,
			classification: item.classification,
			projectId: item.project_id,
			extractionStatus: item.extraction_status
		})
	) {
		readyForExtraction.push({
			item,
			revision: item.revision,
			detail: step.detail,
			projectId: item.project_id,
			contactId: item.contact_id ?? null,
			conversationId: step.sourceRow?.conversation ?? null
		});
	}
}

export const fileMessages = Effect.fnUntraced(function* (
	ids: readonly Id<'project_messages'>[],
	ctx: Ctx
) {
	if (ids.length === 0) return;
	const items = (yield* ctx.query.project_messages({
		name: 'intake',
		where: { id: { in: [...ids] } },
		order_by: { occurred_at: 'asc' },
		limit: ids.length
	})).rows;
	if (items.length === 0) return;

	const loaded = yield* loadIntakeContext(items, ctx);
	let aiUnavailable: string | null = null;
	const readyForExtraction: PendingExtraction[] = [];
	const routingWrites: WriteInput<'project_messages.update'>[number][] = [];

	for (const item of items) {
		const step: {
			readonly sourceRow: SourceMessageRow | undefined;
			readonly heard: TranscriptionPatch | null;
			readonly routed: RoutingPatch | null;
			readonly detail: string;
			readonly aiUnavailable: string | null;
		} = yield* classifyIntakeItem(item, loaded, aiUnavailable, ctx);
		aiUnavailable = step.aiUnavailable;
		collectItemStep(item, step, routingWrites, readyForExtraction);
	}

	yield* flushRoutingWrites(routingWrites, ctx);
	if (readyForExtraction.length === 0) return;
	const spawned = yield* trySys2TaskExtraction(readyForExtraction, loaded.projects, ctx);
	if (!spawned) yield* runFallbackExtraction(readyForExtraction, loaded.projects, ctx);
});

export const failStalled = Effect.fnUntraced(function* (
	ids: readonly Id<'project_messages'>[],
	ctx: Pick<Ctx, 'query' | 'update'>
) {
	const stalled = yield* ctx.query.project_messages({
		name: 'filing',
		where: {
			id: { in: [...ids] },
			classification: { eq: 'useful' },
			extraction_status: { eq: 'pending' }
		},
		limit: Math.max(1, ids.length)
	});
	if (stalled.rows.length === 0) return;
	yield* ctx.update.project_messages(
		stalled.rows.map((row) => ({
			target: { id: row.id, revision: row.revision },
			set: {
				extraction_status: 'failed' as const,
				extraction_summary: 'Extraction stopped before it finished.'
			}
		}))
	);
});

export const requeueMessages = Effect.fnUntraced(function* (
	where: Where<'project_messages', 'filing'>,
	ctx: Pick<Ctx, 'query' | 'update'>
) {
	yield* ctx.query.project_messages(
		{
			name: 'filing',
			where: {
				...where,
				classification: { in: ['review', 'ignored'] },
				classified_by: { ne: 'manual' }
			},
			limit: INTAKE_LIMITS.requeueBatch
		},
		function* (rows) {
			if (rows.length === 0) return;
			yield* skipRacedWrite(
				ctx.update.project_messages(
					rows.map((row) => ({
						target: { id: row.id, revision: row.revision },
						set: { classification: 'pending' as const, reason: 'Queued for reclassification.' }
					}))
				)
			).pipe(
				Effect.catchTag('ActRefused', (refused) =>
					Effect.logWarning('requeueMessages refused; skipping message requeue', {
						code: refused.code,
						field: refused.field,
						message: refused.message
					})
				)
			);
		}
	);
});
