// Direct-import formal verification of construction message intake: refiling transitions, handle query escaping,
// project attribution, System 1 confidence/fallback routing, prior-window partitioning, and fallback extraction writes.
import { Instant, PlainDate } from '@norbital-ai/fuselage/pure';
import {
	buildFallbackExtractionWrites,
	buildFallbackInferenceMaterial,
	buildIgnoredRoutingPatch,
	buildSys1ClassificationRequest,
	buildSys2IntakeTask,
	chunkWindowSources,
	collectIntakeHandles,
	collectIntakeSourceLookups,
	evidentProject,
	formatBoundedMessage,
	handlesOf,
	isReadyForExtraction,
	mentions,
	needsAttention,
	partitionPriorWindowBatch,
	partnerProjectIds,
	preparePendingRouting,
	refile,
	resolveMessageContact,
	resolveSys1RoutingPatch,
	selectCandidateProjects,
	singlePartnerProject,
	type ProjectRef
} from './+service.ts';

type RefileState =
	'has_project_ok' | 'has_project_unheard' | 'no_project_unheard' | 'no_project_ok';
type Sys1Outcome = 'confident_useful' | 'confident_ignored' | 'low_confidence' | 'unavailable';
type FallbackMode = 'matched_task' | 'new_task' | 'empty';

let refileState: RefileState = 'has_project_ok';
let sys1Outcome: Sys1Outcome = 'confident_useful';
let fallbackMode: FallbackMode = 'matched_task';

export function setRefileState(next: RefileState) {
	refileState = next;
}

export function setSys1Outcome(next: Sys1Outcome) {
	sys1Outcome = next;
}

export function setFallbackMode(next: FallbackMode) {
	fallbackMode = next;
}

const PROJ_1: ProjectRef<string> = {
	id: 'proj_1',
	project_name: 'Harbour Tower',
	project_number: 'PRJ-01',
	status: 'active'
};
const PROJ_2: ProjectRef<string> = {
	id: 'proj_2',
	project_name: 'River Depot',
	project_number: 'PRJ-02',
	status: 'on_hold'
};

/** Refiling transitions, handle normalization/escaping, project attribution, routing confidence gating, window batching, and extraction writes hold. */
export function messageIntakeSound() {
	if (needsAttention.classification?.ne !== 'ignored') return false;

	const recording =
		refileState === 'has_project_unheard' || refileState === 'no_project_unheard'
			? { id: 'f1', name: 'v.ogg', mime: 'audio/ogg', size: 120 }
			: null;
	const transcription =
		refileState === 'has_project_unheard' || refileState === 'no_project_unheard'
			? ('failed' as const)
			: ('done' as const);
	const projectRef =
		refileState === 'has_project_ok' || refileState === 'has_project_unheard'
			? { id: 'proj_1' }
			: null;
	const refiled = refile({
		recording,
		transcription,
		project_id: projectRef
	});
	if (refileState === 'no_project_ok' && refiled !== null) return false;
	if (refileState === 'no_project_unheard') {
		if (
			refiled === null ||
			refiled.transcription !== 'pending' ||
			refiled.classification !== 'pending'
		) {
			return false;
		}
	}
	if (refileState === 'has_project_ok' || refileState === 'has_project_unheard') {
		if (
			refiled === null ||
			refiled.classification !== 'useful' ||
			refiled.extraction_status !== 'pending'
		) {
			return false;
		}
		if (refileState === 'has_project_unheard' && refiled.transcription !== 'pending') return false;
	}

	const bounded = formatBoundedMessage('Msg', ['hello   world']);
	if (!bounded.includes('## Msg') || !bounded.includes('- hello world')) return false;

	if (!mentions('Update on PRJ-01 slab', PROJ_1) || mentions('Update on PRJ-01 slab', PROJ_2)) {
		return false;
	}
	if (evidentProject('Update on PRJ-01 slab', null, [PROJ_1, PROJ_2])?.id !== 'proj_1') {
		return false;
	}
	if (evidentProject('General update', 'proj_2', [PROJ_1, PROJ_2])?.id !== 'proj_2') return false;
	if (evidentProject('General update', null, [PROJ_1, PROJ_2])?.id !== 'proj_1') return false;

	const whereHandles = handlesOf([
		{ email: 'Site_Ops@Example.com', phone: '+65 8123 4567' },
		{ email: null, phone: null }
	]);
	if (whereHandles === null || whereHandles.or === undefined || whereHandles.or.length !== 2) {
		return false;
	}
	if (handlesOf([{ email: null, phone: null }]) !== null) return false;

	const partnerSet = partnerProjectIds(
		'c1',
		[{ contact_id: 'c1', project_id: 'proj_1' }],
		[{ id: 'proj_1', client_id: { id: 'c1' } }]
	);
	if (partnerSet.size !== 1 || !partnerSet.has('proj_1')) return false;
	if (
		singlePartnerProject(
			'c1',
			[{ contact_id: 'c1', project_id: 'proj_1' }],
			[{ id: 'proj_1', client_id: { id: 'c1' } }]
		) !== 'proj_1'
	) {
		return false;
	}

	const candidates = selectCandidateProjects('PRJ-01', partnerSet, [PROJ_1, PROJ_2], 1);
	if (candidates.length !== 1 || candidates[0]?.id !== 'proj_1') return false;

	const contacts = [{ id: 'c1', email_key: 'a@b.com', phone_key: '6581234567' }];
	const matchedContact = resolveMessageContact(null, ['whatsapp:+65 8123 4567'], contacts);
	if (matchedContact?.id !== 'c1') return false;

	const intakeHandles = collectIntakeHandles(
		[{ id: 'm1', handle: 'a@b.com', source_message: 's1' }],
		new Map([['s1', { conversation: 'conv1' }]]),
		[{ id: 'conv1', kind: 'group', participants: [{ handle: '+65 8123 4567' }] }]
	);
	if (intakeHandles.keys.length !== 2) return false;

	const lookups = collectIntakeSourceLookups(
		[{ classification: 'pending', source_message: 's1' }],
		[{ id: 's1', integration: 'int1', conversation: 'conv1', seq: 5 }]
	);
	if (
		lookups.integrationIds.length !== 1 ||
		lookups.rawConversationIds.length !== 1 ||
		lookups.windowed.length !== 1
	) {
		return false;
	}

	const prepOff = preparePendingRouting({
		hasSourceMessage: true,
		classifierEnabled: false,
		keptOutByFilter: false,
		subject: 'Hi',
		detail: 'PRJ-01',
		contactId: null,
		partnerContracts: [],
		projects: [PROJ_1]
	});
	const prepFilter = preparePendingRouting({
		hasSourceMessage: true,
		classifierEnabled: true,
		keptOutByFilter: true,
		subject: 'Hi',
		detail: 'PRJ-01',
		contactId: null,
		partnerContracts: [],
		projects: [PROJ_1]
	});
	const prepClassify = preparePendingRouting({
		hasSourceMessage: true,
		classifierEnabled: true,
		keptOutByFilter: false,
		subject: 'Hi',
		detail: 'PRJ-01',
		contactId: null,
		partnerContracts: [],
		projects: [PROJ_1]
	});
	if (
		prepOff.kind !== 'ignored' ||
		prepFilter.kind !== 'ignored' ||
		prepClassify.kind !== 'classify' ||
		prepClassify.evident?.id !== 'proj_1'
	) {
		return false;
	}
	if (
		!isReadyForExtraction({
			hasRoutingWrite: false,
			classification: 'useful',
			projectId: 'proj_1',
			extractionStatus: 'pending'
		}) ||
		isReadyForExtraction({
			hasRoutingWrite: true,
			classification: 'useful',
			projectId: 'proj_1',
			extractionStatus: 'pending'
		})
	) {
		return false;
	}

	const chunks = chunkWindowSources(
		[
			{ id: 's1', conversation: 'c1', seq: 5 },
			{ id: 's2', conversation: 'c1', seq: 10 }
		],
		2
	);
	if (chunks.length !== 1) return false;
	const partitionedSplit = partitionPriorWindowBatch(
		chunks[0] ?? [],
		[
			{ conversation: 'c1', seq: 9 },
			{ conversation: 'c1', seq: 4 }
		],
		true,
		3
	);
	if (partitionedSplit.nextBatches.length !== 2 || partitionedSplit.resolved.length !== 0) {
		return false;
	}
	const partitionedPartial = partitionPriorWindowBatch(
		chunks[0] ?? [],
		[
			{ conversation: 'c1', seq: 9 },
			{ conversation: 'c1', seq: 4 }
		],
		true,
		2
	);
	if (
		partitionedPartial.resolved.length !== 1 ||
		partitionedPartial.resolved[0]?.[0] !== 's2' ||
		partitionedPartial.nextBatches.length !== 1
	) {
		return false;
	}
	const partitionedSingle = partitionPriorWindowBatch(
		[{ id: 's1', conversation: 'c1', seq: 5 }],
		[
			{ conversation: 'c1', seq: 4 },
			{ conversation: 'c1', seq: 2 }
		],
		false,
		2
	);
	if (partitionedSingle.resolved.length !== 1 || partitionedSingle.resolved[0]?.[1][0]?.seq !== 2) {
		return false;
	}

	const sys1Req = buildSys1ClassificationRequest({
		guidance: 'Filter site updates',
		priorWindow: [
			{
				sender_name: 'Alice',
				sender: null,
				direction: 'inbound',
				text: 'Earlier note',
				source_at: '2026-06-01T00:00:00Z',
				created_at: '2026-06-01T00:00:00Z'
			}
		],
		transport: 'whatsapp',
		senderName: 'Alice',
		handle: '+6581234567',
		subject: 'Slab pour',
		detail: 'Done 50%',
		attachments: [],
		matchedContactProject: 'proj_1',
		choices: [PROJ_1]
	});
	if (sys1Req.questions.relevance.type !== 'choice') return false;

	const nowInstant = Instant.unsafe('2026-06-01T10:00:00Z');
	const ignoredPatch = buildIgnoredRoutingPatch('Off', null, nowInstant);
	if (ignoredPatch.classification !== 'ignored' || ignoredPatch.extraction_status !== 'none') {
		return false;
	}

	const answer =
		sys1Outcome === 'confident_useful'
			? {
					relevance: { choice: 'useful', confidence: 0.9 },
					project: { choice: 'proj_1' },
					certainty: { level: 'Clear direct evidence', confidence: 0.9 }
				}
			: sys1Outcome === 'confident_ignored'
				? {
						relevance: { choice: 'ignored', confidence: 0.9 },
						project: { choice: 'none' },
						certainty: { level: 'Clear direct evidence', confidence: 0.9 }
					}
				: sys1Outcome === 'low_confidence'
					? {
							relevance: { choice: 'useful', confidence: 0.4 },
							project: { choice: 'proj_1' },
							certainty: { level: 'Some evidence but needs review', confidence: 0.5 }
						}
					: null;
	const routed = resolveSys1RoutingPatch({
		answer,
		choices: [PROJ_1],
		evident: sys1Outcome === 'low_confidence' ? PROJ_1 : undefined,
		aiUnavailable: sys1Outcome === 'unavailable' ? 'System 1 unavailable.' : null,
		contactId: 'c1',
		now: nowInstant
	});
	if (
		sys1Outcome === 'confident_useful' &&
		(routed.classification !== 'useful' || routed.project_id !== 'proj_1')
	) {
		return false;
	}
	if (sys1Outcome === 'confident_ignored' && routed.classification !== 'ignored') return false;
	if (
		sys1Outcome === 'low_confidence' &&
		(routed.classification !== 'useful' || routed.classified_by !== 'hard_filter')
	) {
		return false;
	}
	if (sys1Outcome === 'unavailable' && routed.classification !== 'review') return false;

	const sys2Task = buildSys2IntakeTask({
		entries: [
			{
				projectId: 'proj_1',
				revision: 1,
				detail: 'Slab pour done',
				conversationId: 'conv1',
				item: {
					id: 'msg_1',
					source_message: 'src_1',
					transport: 'whatsapp',
					sender_name: 'Alice',
					handle: '+6581234567',
					occurred_at: '2026-06-01T10:00:00Z',
					subject: 'Slab',
					attachments: [{ id: 'f1', name: 'photo.jpg', mime: 'image/jpeg', size: 100 }]
				}
			}
		],
		projectById: new Map([
			['proj_1', { project_name: 'Harbour Tower', project_number: 'PRJ-01', currency: 'SGD' }]
		]),
		now: '2026-06-01T10:00:00Z'
	});
	if (sys2Task.files.length !== 1 || !sys2Task.prompt.includes('msg_1')) return false;

	const material = buildFallbackInferenceMaterial({
		project: {
			project_number: 'PRJ-01',
			project_name: 'Harbour Tower',
			currency: 'SGD',
			zones: []
		},
		today: '2026-06-01',
		item: {
			transport: 'whatsapp',
			sender_name: 'Alice',
			handle: null,
			occurred_at: '2026-06-01T10:00:00Z',
			subject: 'Update'
		},
		detail: 'Slab 50%',
		attachments: [],
		tasks: [],
		contracts: []
	});
	if (!material.includes('Harbour Tower')) return false;

	const safeDate = PlainDate.unsafe('2026-06-01');
	let taskSeq = 0;
	const extractedWrites = buildFallbackExtractionWrites({
		messageId: 'msg_1',
		occurredAt: nowInstant,
		safeDate,
		now: nowInstant,
		contactId: null,
		attachments: [],
		project: { id: 'proj_1', currency: 'SGD', zones: [{ code: 'Z1', name: 'Zone 1' }] },
		tasks: [
			{
				id: 't1',
				revision: 1,
				task_code: 'T-01',
				schedule_range: { from: PlainDate.unsafe('2026-05-01'), to: PlainDate.unsafe('2026-06-10') }
			}
		],
		contracts: [{ id: 'ctr_1' }],
		taskRevision: new Map([['t1', 2]]),
		taskFiles: new Map(),
		nextTaskId: () => `new_t_${++taskSeq}`,
		inferred:
			fallbackMode === 'empty'
				? {
						summary: 'No changes',
						task_updates: [],
						activities: [],
						variation_orders: [],
						commercial_documents: []
					}
				: fallbackMode === 'matched_task'
					? {
							summary: 'Progressed slab',
							task_updates: [
								{
									task_id: 't1',
									title: 'Slab',
									progress_pct: 120,
									zone: 'Z1'
								},
								// Duplicate update on same task must be ignored
								{
									task_id: 't1',
									title: 'Slab dup',
									progress_pct: 50
								}
							],
							activities: [],
							variation_orders: [],
							commercial_documents: []
						}
					: {
							summary: 'New defect & VO',
							task_updates: [{ title: 'Fix crack', zone: 'INVALID_ZONE', progress_pct: -5 }],
							activities: [{ title: 'Site visit', description: 'Checked', contract_id: 'ctr_1' }],
							variation_orders: [
								{
									title: 'VO 1',
									direction: 'downstream',
									parent_contract_id: 'ctr_1',
									contract_value: 250,
									scope_notes: 'Extra rebar'
								}
							],
							commercial_documents: [
								{
									doc_type: 'invoice',
									direction: 'outflow',
									contract_id: 'ctr_1',
									subtotal: 100,
									description: 'Progress invoice'
								}
							]
						}
	});
	if (fallbackMode === 'empty') {
		return extractedWrites.extracted.extraction_status === 'none';
	}
	if (fallbackMode === 'matched_task') {
		return (
			extractedWrites.taskUpdates.length === 1 &&
			extractedWrites.taskUpdates[0]?.target.revision === 2 &&
			extractedWrites.taskUpdates[0]?.set.progress_pct === '100' &&
			extractedWrites.extracted.extraction_status === 'extracted'
		);
	}
	return (
		extractedWrites.newTasks.length === 1 &&
		extractedWrites.newTasks[0]?.zone === null &&
		extractedWrites.newTasks[0]?.progress_pct === '0' &&
		extractedWrites.variations.length === 1 &&
		extractedWrites.documents.length === 1 &&
		extractedWrites.extracted.extraction_status === 'extracted'
	);
}
