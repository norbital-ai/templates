<script lang="ts">
	/**
	 * Unified BIM Workbench:
	 * - Before first classification: one clean full-view card (Upload IFC -> Classify & Clean BIM).
	 * - Once classified: ONE persistent 3D IFC model (LHS) + 5 focused lenses (RHS):
	 *   1. Classify & Clean (continuous core bench + tap 3D elements to reclassify / add items)
	 *   2. Costing (live BOQ that auto-updates whenever classifications change)
	 *   3. Tasks (Activity ID only, hover Eye + Expand, 1-click 3D tap binding on agnostic GlobalIds)
	 *   4. Compliance (per-rule & smart-rule `sop_rules` lints only)
	 *   5. Sustainability (embodied carbon + site logs)
	 * - Tunnel (`Steps`): full re-parse / re-run + bulk AI proposal & Clean BIM review.
	 */
	import { new_id, type Id, type Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
		download_blob,
		EmptyState,
		enum_text,
		Icon,
		Input,
		notify_outcome,
		open_record,
		Picker,
		RunStatus,
		Sheet,
		Spinner,
		Table,
		TabStrip,
		toast,
		use_act,
		type ComboboxOption,
		type InsertOf
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { async_action, fork } from '@norbital-ai/ui/effect';
	import {
		Bound,
		Center,
		Cluster,
		Grid,
		Inline,
		Split,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import { Effect, Schema } from 'effect';
	import { TRADE_SPECIALTIES, type TradeSpecialty } from '../../../lib/trades.js';
	import {
		cleanAndOrganizeIfcStep,
		type BimAssetOverride
	} from '../../../services/bim/organizer.js';
	import { recomputeCostEstimateTotals } from '../../../services/bim/pricing.js';
	import {
		recomputeEstimateAfterReclassify,
		resolveTappedElement,
		suggestNewMatrixItemDefaults,
		type AssetMappingRef,
		type ReclassifyOverride
	} from '../../../services/bim/reclassify.js';
	import {
		ExtractedBimModelSchema,
		toMatrixItem,
		type BimTakeoffLine,
		type ContinuityMode,
		type ExtractedBimModel,
		type MatrixItem,
		type SopRule
	} from '../../../services/bim/schema.js';
	import { safeFilename } from '../../../services/ui/download.js';
	import { storeProjectTakeoff, takeoffProgressText } from '../../../services/viewer/takeoff.js';
	import {
		fetchEffect,
		type IFCSelectedElement,
		type IFCViewerFocus,
		type IFCViewerMarkerGroup,
		type IFCViewerTask
	} from '../../../services/viewer/types.js';
	import BimClassifyLens from './BimClassifyLens.svelte';
	import BimComplianceLens from './BimComplianceLens.svelte';
	import BimCostingLens from './BimCostingLens.svelte';
	import BimSustainabilityLens from './BimSustainabilityLens.svelte';

	type WorkbenchLens = 'classify' | 'costing' | 'tasks' | 'compliance' | 'sustainability';
	type MatrixUnit = Row<'item_matrix'>['unit'];
	type DirectMatrixBasis = Exclude<Row<'item_matrix'>['quantity_basis'], 'derived'>;
	type MatrixDiscipline = Row<'item_matrix'>['discipline'];
	type BimViewerFocus =
		| (IFCViewerFocus & { readonly kind: 'highlight' })
		| (IFCViewerFocus & { readonly kind: 'task'; readonly task: Id<'tasks'> });

	type ReclassifyTarget =
		| {
				readonly source: 'tapped_element';
				readonly mapping: AssetMappingRef | null;
				readonly archetypeId: string | null;
				readonly lineKey: string | null;
				readonly expressId: number;
				readonly storey: string | null;
				readonly previousMatrixCode: string | null;
				readonly previousClassification: string | null;
				readonly ifcClass: string;
				readonly service: string | null;
				readonly label: string;
		  }
		| {
				readonly source: 'classify_row';
				readonly mapping: AssetMappingRef | null;
				readonly archetypeId: string | null;
				readonly lineKey: string | null;
				readonly previousMatrixCode: string | null;
				readonly previousClassification: string | null;
				readonly ifcClass: string;
				readonly service: string | null;
				readonly label: string;
		  };

	type NewItemDraft = {
		readonly code: string;
		readonly name: string;
		readonly discipline: MatrixDiscipline;
		readonly trade: TradeSpecialty;
		readonly unit: MatrixUnit;
		readonly basis: DirectMatrixBasis;
		readonly rate: string | number;
		readonly waste: string | number;
		readonly carbon: string | number;
	};

	type AddItemSheetState =
		| { readonly status: 'closed' }
		| {
				readonly status: 'editing' | 'submitting';
				readonly target: ReclassifyTarget | null;
				readonly draft: NewItemDraft;
		  };

	type PipelineState =
		| { readonly status: 'idle'; readonly notice?: string }
		| { readonly status: 'uploading' }
		| { readonly status: 'streaming'; readonly notice: string | null }
		| { readonly status: 'starting'; readonly baselineAt: string | null }
		| {
				readonly status: 'running';
				readonly run: { readonly id: string };
				readonly baselineAt: string | null;
		  }
		| { readonly status: 'failed'; readonly error: string };

	const UNIT_VALUES: readonly MatrixUnit[] = ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct'];
	const BASIS_VALUES: readonly DirectMatrixBasis[] = [
		'count',
		'length',
		'area',
		'volume',
		'weight'
	];
	const DISCIPLINE_VALUES: readonly MatrixDiscipline[] = [
		'architecture',
		'structural',
		'mep',
		'civil',
		'preliminaries',
		'general'
	];

	const decodeTakeoff = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtractedBimModelSchema));

	let {
		ctx,
		record,
		today,
		focus = null,
		onFocusChange,
		onCreateTask,
		onCreateSustainabilityLog
	}: {
		ctx: PageContext;
		record: Row<'projects'>;
		today: string;
		focus: BimViewerFocus | null;
		onFocusChange: (next: BimViewerFocus | null) => void;
		onCreateTask: (values: Partial<InsertOf<'tasks'>>) => void;
		onCreateSustainabilityLog: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	const canUpdateProject = $derived(ctx.catalog?.projects?.update !== undefined);
	const canEditCosting = $derived(ctx.catalog?.cost_estimates?.update !== undefined);
	const canEditMapping = $derived(ctx.catalog?.asset_mappings?.update !== undefined);
	const canCreateItem = $derived(ctx.catalog?.item_matrix?.create !== undefined);
	const canEditTask = $derived(ctx.catalog?.tasks?.update !== undefined);
	const canCreateTask = $derived(ctx.catalog?.tasks?.create !== undefined);
	const canRunAnalyze = $derived(canEditCosting || canUpdateProject);

	// ── Queries ──
	const estimateQuery = $derived(
		ctx.query({
			cost_estimates: {
				where: { project_id: { eq: record.id } },
				fields: [
					'revision',
					'estimate_number',
					'title',
					'status',
					'currency',
					'bim_asset_count',
					'classified_asset_count',
					'unmatched_asset_count',
					'bim_assets',
					'bim_subtotal',
					'contingency_pct',
					'contingency_amount',
					'total_estimate',
					'carbon_total',
					'asset_signatures',
					'analyzed_at'
				],
				limit: 1
			}
		})
	);

	const bimTasksQuery = $derived(
		ctx.query({
			tasks: {
				where: { project_id: { eq: record.id }, kind: { eq: 'bim' } },
				fields: ['revision', 'task_code', 'title', 'status', 'bim_express_ids', 'bim_global_ids'],
				order_by: { task_code: 'asc' },
				limit: 500
			}
		})
	);

	const metaQuery = $derived(
		ctx.query({
			bim_settings: { fields: ['code', 'exclude_ifc_classes'], limit: 10 },
			sop_rules: {
				where: { active: { eq: true } },
				fields: ['code', 'metric', 'threshold_num', 'ifc_classes'],
				limit: 200
			},
			item_matrix: {
				where: { active: { eq: true }, category: { eq: 'bim_asset' } },
				fields: [
					'code',
					'name',
					'category',
					'discipline',
					'trade_specialty',
					'ifc_classes',
					'match_keywords',
					'system_services',
					'min_size_mm',
					'max_size_mm',
					'insulated',
					'topology_mode',
					'unit',
					'quantity_basis',
					'currency',
					'unit_rate',
					'waste_factor_pct',
					'carbon_factor',
					'derived_from',
					'ratio',
					'stands_in_for',
					'active',
					'notes'
				],
				limit: 2000
			}
		})
	);

	const singleEstimate = $derived(estimateQuery.current?.cost_estimates.rows[0] ?? null);
	const activeEstimate = $derived(
		singleEstimate && singleEstimate.status !== 'void' ? singleEstimate : null
	);
	const projectSignatures = $derived<readonly string[]>(
		record.bim_summary?.asset_signatures?.length
			? record.bim_summary.asset_signatures
			: (singleEstimate?.asset_signatures ?? [])
	);

	const mappingsQuery = $derived(
		projectSignatures.length > 0
			? ctx.query({
					asset_mappings: {
						where: { signature: { in: [...projectSignatures] } },
						fields: [
							'revision',
							'signature',
							'label',
							'ifc_class',
							'continuity',
							'service',
							'size_mm',
							'picture',
							'source',
							'review_status',
							'confidence',
							'cleanup_note'
						],
						item_id: { fields: ['code', 'name', 'unit', 'active'] },
						order_by: { label: 'asc' },
						limit: Math.max(projectSignatures.length, 250)
					}
				})
			: null
	);

	const mappings = $derived<readonly AssetMappingRef[]>(
		mappingsQuery?.current?.asset_mappings.rows ?? []
	);

	const matrixRows = $derived(metaQuery.current?.item_matrix.rows ?? []);
	const matrixById = $derived(new Map(matrixRows.map((r) => [r.id, r] as const)));
	const matrixByCode = $derived(new Map(matrixRows.map((r) => [r.code, r] as const)));
	const matrixIdByCode = $derived(new Map(matrixRows.map((r) => [r.code, r.id] as const)));
	const matrixItems = $derived<readonly MatrixItem[]>(
		matrixRows.flatMap((r) => {
			const item = toMatrixItem(r);
			return item ? [item] : [];
		})
	);
	const ruleByCode = $derived(
		new Map<string, Pick<SopRule, 'metric' | 'threshold_num' | 'ifc_classes'>>(
			(metaQuery.current?.sop_rules.rows ?? []).map((r) => [r.code, r] as const)
		)
	);
	const viewerExcludeClasses = $derived.by(() => {
		const rows = metaQuery.current?.bim_settings.rows ?? [];
		return (rows.find((r) => r.code === 'default') ?? rows[0])?.exclude_ifc_classes ?? undefined;
	});

	// Load full ExtractedBimModel JSON once when `record.bim_takeoff` is present
	type TakeoffRef = NonNullable<Row<'projects'>['bim_takeoff']>;

	const takeoffLoader = async_action((takeoffRef: TakeoffRef) =>
		fetchEffect(ctx.file_url(takeoffRef), 'fetch-bim-takeoff').pipe(
			Effect.flatMap((res) =>
				res.ok
					? Effect.tryPromise({
							try: () => res.text(),
							catch: (cause) => new Error(String(cause))
						})
					: Effect.fail(new Error(`Failed to fetch BIM takeoff (HTTP ${res.status}).`))
			),
			Effect.flatMap(decodeTakeoff),
			Effect.mapError((err) => ('message' in err ? err.message : String(err))),
			Effect.tapError((message) => Effect.sync(() => toast.error(message)))
		)
	);
	const extractedModel = $derived(
		takeoffLoader.phase.status === 'succeeded' ? takeoffLoader.phase.value : null
	);
	const takeoffError = $derived(
		takeoffLoader.phase.status === 'failed' ? takeoffLoader.phase.error : null
	);

	function loadTakeoff(takeoffRef: TakeoffRef) {
		takeoffLoader.run(takeoffRef);
	}

	watch(
		() => record.bim_takeoff?.id ?? null,
		(takeoffId) => {
			if (takeoffId === null) {
				takeoffLoader.cancel();
				return;
			}
			const takeoffRef = record.bim_takeoff;
			if (!takeoffRef) {
				takeoffLoader.cancel();
				return;
			}
			loadTakeoff(takeoffRef);
			return () => takeoffLoader.cancel();
		}
	);

	// ── State ──
	let activeLens = $state<WorkbenchLens>('classify');
	let classifyFilter = $state<'all' | 'unmatched' | 'proposals'>('all');
	let focusedRowKey = $state<string | null>(null);
	let pipeline = $state<PipelineState>({ status: 'idle' });
	type BimBusy = 'idle' | 'cleaning_ifc' | 'binding_task' | 'reclassifying' | 'unlocking_estimate';
	let bimBusy = $state<BimBusy>('idle');
	let bimUploadInput = $state<HTMLInputElement | null>(null);

	// Clear active run baseline once server finishes updating `bim_summary.analyzed_at` or fails.
	watch(
		() =>
			pipeline.status === 'running' &&
			((record.bim_summary?.analyzed_at ?? null) !== pipeline.baselineAt ||
				record.bim_costing_error != null),
		(finished) => {
			if (finished) pipeline = { status: 'idle' };
		}
	);

	// New Item Matrix item sheet state (shared by 3D tap card and Classify lens)
	let addItemSheet = $state<AddItemSheetState>({ status: 'closed' });
	function patchAddItemDraft(patch: Partial<NewItemDraft>) {
		if (addItemSheet.status !== 'editing') return;
		addItemSheet = { ...addItemSheet, draft: { ...addItemSheet.draft, ...patch } };
	}
	const numText = (raw: string | number | null | undefined, fallback = '0'): string => {
		const s = String(raw ?? '').trim();
		return s.length > 0 ? s : fallback;
	};

	// Costing inline edit state
	const figuresSaver = use_act(ctx);
	let editedLines = $state<readonly BimTakeoffLine[] | null>(null);
	let editedContingency = $state<string | null>(null);
	let editedEstimateId = $state<string | null>(null);
	let draftVersion = $state(0);
	let savedVersion = $state(0);

	// ── Derived workflow status ──
	const projectBimFile = $derived(record.bim_file ?? null);
	const activeIfcSrc = $derived(projectBimFile ? ctx.file_url(projectBimFile) : '');
	const viewer = $derived(
		projectBimFile ? import('../../../services/viewer/IfcViewer.svelte') : null
	);
	const costingLocked = $derived(singleEstimate?.status === 'baselined');
	const hasClassification = $derived(
		activeEstimate != null || mappings.length > 0 || record.bim_compliance != null
	);
	const activeRun = $derived(pipeline.status === 'running' ? pipeline.run : null);
	const bimStreamNotice = $derived(
		pipeline.status === 'streaming'
			? pipeline.notice
			: pipeline.status === 'idle'
				? (pipeline.notice ?? null)
				: null
	);
	const bimUploading = $derived(pipeline.status === 'uploading');
	const bimStreaming = $derived(pipeline.status === 'streaming');
	const runError = $derived(
		pipeline.status === 'failed' ? pipeline.error : (record.bim_costing_error ?? null)
	);
	const isRunning = $derived(
		pipeline.status === 'streaming' ||
			pipeline.status === 'starting' ||
			(pipeline.status === 'running' &&
				!record.bim_costing_error &&
				(record.bim_summary?.analyzed_at ?? null) === pipeline.baselineAt) ||
			(record.bim_takeoff != null && record.bim_costing_dirty && !record.bim_costing_error)
	);

	// ── Live BOQ figures ──
	const liveLines = $derived(
		singleEstimate && editedEstimateId === singleEstimate.id && editedLines !== null
			? editedLines
			: (activeEstimate?.bim_assets ?? [])
	);
	const liveContingency = $derived(
		singleEstimate && editedEstimateId === singleEstimate.id && editedContingency !== null
			? editedContingency
			: String(activeEstimate?.contingency_pct ?? '5')
	);
	const figuresDirty = $derived(
		singleEstimate !== null &&
			editedEstimateId === singleEstimate.id &&
			(editedLines !== null || editedContingency !== null)
	);
	const liveTotals = $derived(
		figuresDirty
			? recomputeCostEstimateTotals({ bim_assets: liveLines, contingency_pct: liveContingency })
			: null
	);

	function updateDraftLines(next: readonly BimTakeoffLine[]) {
		if (!singleEstimate || costingLocked) return;
		editedEstimateId = singleEstimate.id;
		editedLines = next;
		draftVersion += 1;
	}
	function updateDraftContingency(next: string) {
		if (!singleEstimate || costingLocked) return;
		editedEstimateId = singleEstimate.id;
		editedContingency = next;
		draftVersion += 1;
	}

	const debouncedSave = async_action(
		(payload: {
			readonly version: number;
			readonly id: Id<'cost_estimates'>;
			readonly revision: number;
			readonly lines: readonly BimTakeoffLine[];
			readonly contingency: string;
		}) =>
			Effect.sleep('450 millis').pipe(
				Effect.andThen(
					Effect.sync(() => {
						if (costingLocked || figuresSaver.pending) return;
						savedVersion = payload.version;
						figuresSaver.run(
							ctx
								.act({
									'cost_estimates.update': [
										{
											target: { id: payload.id, revision: payload.revision },
											set: {
												bim_assets: [...payload.lines],
												contingency_pct: payload.contingency
											}
										}
									]
								})
								.pipe(
									Effect.tap(() =>
										Effect.sync(() => {
											if (draftVersion === payload.version) {
												editedLines = null;
												editedContingency = null;
												editedEstimateId = null;
											}
										})
									)
								)
						);
					})
				)
			)
	);

	watch(
		() =>
			singleEstimate &&
			figuresDirty &&
			!costingLocked &&
			!figuresSaver.pending &&
			draftVersion !== savedVersion
				? {
						version: draftVersion,
						id: singleEstimate.id,
						revision: singleEstimate.revision,
						lines: [...liveLines],
						contingency: liveContingency
					}
				: null,
		(payload) => {
			if (payload === null) {
				debouncedSave.cancel();
				return;
			}
			debouncedSave.run(payload);
			return () => debouncedSave.cancel();
		}
	);

	// ── Tasks & 3D highlights ──
	const rawBimTasks = $derived(bimTasksQuery.current?.tasks.rows ?? []);
	const bimTasks = $derived<IFCViewerTask[]>(
		rawBimTasks.flatMap((task) =>
			(task.bim_express_ids?.length ?? 0) > 0
				? [
						{
							id: task.id,
							label: `${task.task_code} · ${task.title}`,
							expressIds: task.bim_express_ids ?? []
						}
					]
				: []
		)
	);
	const rawTaskById = $derived(
		new Map<Id<'tasks'>, (typeof rawBimTasks)[number]>(
			rawBimTasks.map((task) => [task.id, task] as const)
		)
	);
	const focusedTask = $derived(
		focus?.kind === 'task' ? (rawTaskById.get(focus.task) ?? null) : null
	);

	const markerGroups = $derived.by<IFCViewerMarkerGroup[]>(() => {
		if (activeLens === 'tasks') {
			const blocked = rawBimTasks.flatMap((task) =>
				task.status === 'blocked' && task.bim_express_ids?.length ? [...task.bim_express_ids] : []
			);
			return blocked.length > 0
				? [
						{
							label: t('timeline.filter_blocked'),
							color: 'var(--color-tone-warning-text)',
							expressIds: blocked
						}
					]
				: [];
		}
		if (activeLens === 'compliance') {
			const failIds = [
				...new Set(
					(record.bim_compliance?.findings ?? []).flatMap((f) =>
						f.status === 'fail' ? (f.sample_express_ids ?? []) : []
					)
				)
			];
			const warnIds = [
				...new Set(
					(record.bim_compliance?.findings ?? []).flatMap((f) =>
						f.status === 'warning' ? (f.sample_express_ids ?? []) : []
					)
				)
			];
			return [
				...(failIds.length > 0
					? [
							{
								label: t('bim_bench.status_fail'),
								color: 'var(--color-tone-destructive-text)',
								expressIds: failIds
							}
						]
					: []),
				...(warnIds.length > 0
					? [
							{
								label: t('bim_bench.status_warn'),
								color: 'var(--color-tone-warning-text)',
								expressIds: warnIds
							}
						]
					: [])
			];
		}
		if (activeLens === 'classify' || activeLens === 'costing') {
			const unmatchedIds = [
				...new Set(
					liveLines.flatMap((l) =>
						l.status === 'unmatched' || l.status === 'rate_missing'
							? (l.sample_express_ids ?? [])
							: []
					)
				)
			];
			return unmatchedIds.length > 0
				? [
						{
							label: t('bim_costing.status_unmatched'),
							color: 'var(--color-tone-warning-text)',
							expressIds: unmatchedIds
						}
					]
				: [];
		}
		return [];
	});

	// ── Actions ──
	function highlightIn3d(expressIds: readonly number[], label: string, rowKey: string) {
		if (focusedRowKey === rowKey) {
			focusedRowKey = null;
			onFocusChange(null);
			return;
		}
		focusedRowKey = rowKey;
		onFocusChange({ kind: 'highlight', label, expressIds: [...expressIds] });
	}

	function focusTask(taskId: Id<'tasks'>) {
		const task = rawTaskById.get(taskId);
		if (!task) return;
		if (focus?.kind === 'task' && focus.task === taskId) {
			focusedRowKey = null;
			onFocusChange(null);
			return;
		}
		focusedRowKey = taskId;
		onFocusChange({
			kind: 'task',
			task: taskId,
			label: `${task.task_code} · ${task.title}`,
			expressIds: [...(task.bim_express_ids ?? [])]
		});
	}

	function toggleElementOnFocusedTask(element: IFCSelectedElement) {
		const task = focusedTask;
		if (!task || !canEditTask || bimBusy !== 'idle') return;
		const prevIds = [...(task.bim_express_ids ?? [])];
		const prevGids = [...(task.bim_global_ids ?? [])];
		const hasId = prevIds.includes(element.expressId);
		const gid =
			element.globalId ?? extractedModel?.element_global_ids?.[String(element.expressId)] ?? null;
		const nextIds = hasId
			? prevIds.filter((id) => id !== element.expressId)
			: [...new Set([...prevIds, element.expressId])].sort((a, b) => a - b);
		const nextGids = hasId
			? gid
				? prevGids.filter((g) => g !== gid)
				: prevGids
			: gid
				? [...new Set([...prevGids, gid])].sort()
				: prevGids;
		bimBusy = 'binding_task';
		fork(
			ctx
				.act({
					'tasks.update': [
						{
							target: { id: task.id, revision: task.revision },
							set: {
								bim_express_ids: nextIds.length > 0 ? nextIds : null,
								bim_global_ids: nextGids.length > 0 ? nextGids : null
							}
						}
					]
				})
				.pipe(
					Effect.match({
						onFailure: (err) => {
							bimBusy = 'idle';
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: () => {
							bimBusy = 'idle';
							onFocusChange({
								kind: 'task',
								task: task.id,
								label: `${task.task_code} · ${task.title}`,
								expressIds: nextIds
							});
						}
					})
				)
		);
	}

	function createTaskFromBim(element: IFCSelectedElement) {
		const gid =
			element.globalId ?? extractedModel?.element_global_ids?.[String(element.expressId)] ?? null;
		onCreateTask({
			project_id: record.id,
			kind: 'bim',
			title: element.subtitle ? `${element.subtitle} · ${element.title}` : element.title,
			bim_express_ids: [element.expressId],
			...(gid ? { bim_global_ids: [gid] } : {})
		});
	}

	function unlockBaselinedEstimate() {
		if (!singleEstimate || !canEditCosting || bimBusy !== 'idle' || !costingLocked) return;
		bimBusy = 'unlocking_estimate';
		fork(
			ctx
				.act({
					'cost_estimates.update': [
						{
							target: { id: singleEstimate.id, revision: singleEstimate.revision },
							set: { status: 'draft' as const }
						}
					]
				})
				.pipe(
					Effect.match({
						onFailure: (err) => {
							bimBusy = 'idle';
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: () => {
							bimBusy = 'idle';
						}
					})
				)
		);
	}

	function buildReclassifyOverride(
		target: ReclassifyTarget,
		extracted: ExtractedBimModel | null,
		patch: {
			readonly nextItem: MatrixItem | null;
			readonly ifcClass?: string;
			readonly service?: string | null;
			readonly continuity?: ContinuityMode;
		}
	): ReclassifyOverride {
		const common = {
			nextItem: patch.nextItem,
			...(patch.ifcClass ? { ifcClass: patch.ifcClass } : {}),
			...(patch.service !== undefined ? { service: patch.service } : {}),
			...(patch.continuity ? { continuity: patch.continuity } : {})
		};
		if (extracted !== null) {
			return {
				mode: 'archetype',
				signature: target.mapping?.signature ?? null,
				archetypeId: target.archetypeId,
				...common
			};
		}
		return {
			mode: 'estimate_line',
			lineKey: target.lineKey,
			...(target.source === 'tapped_element'
				? {
						expressId: target.expressId,
						...(target.storey ? { storey: target.storey } : {})
					}
				: {}),
			previousMatrixCode: target.previousMatrixCode,
			previousClassification: target.previousClassification,
			previousIfcClass: target.ifcClass,
			...common
		};
	}

	function applyManualReclassification(input: {
		readonly target: ReclassifyTarget;
		readonly nextItemId: Id<'item_matrix'> | null;
		readonly ifcClass?: string;
		readonly service?: string | null;
		readonly continuity?: ContinuityMode;
		readonly extraMatrixItem?: MatrixItem;
	}) {
		if (bimBusy !== 'idle') return;
		const { target } = input;
		const nextRow = input.nextItemId ? (matrixById.get(input.nextItemId) ?? null) : null;
		const nextItem: MatrixItem | null =
			input.extraMatrixItem ?? (nextRow ? toMatrixItem(nextRow) : null);

		const allMatrix = input.extraMatrixItem ? [...matrixItems, input.extraMatrixItem] : matrixItems;
		const recomputed = recomputeEstimateAfterReclassify({
			extracted: extractedModel,
			estimateLines: liveLines,
			contingencyPct: liveContingency,
			currency: record.currency,
			matrix: allMatrix,
			mappings,
			override: buildReclassifyOverride(target, extractedModel, {
				nextItem,
				...(input.ifcClass ? { ifcClass: input.ifcClass } : {}),
				...(input.service !== undefined ? { service: input.service } : {}),
				...(input.continuity ? { continuity: input.continuity } : {})
			})
		});

		const nextLines = (recomputed.bim_assets ?? []).map((line) => ({
			...line,
			...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
		}));
		const mappingWrite =
			target.mapping && canEditMapping && target.mapping.$approval == null
				? [
						{
							target: { id: target.mapping.id, revision: target.mapping.revision },
							set: {
								item_id: input.nextItemId,
								...(input.ifcClass && input.ifcClass !== target.mapping.ifc_class
									? { ifc_class: input.ifcClass }
									: {}),
								...(input.service !== undefined && input.service !== target.mapping.service
									? { service: input.service }
									: {}),
								...(input.continuity && input.continuity !== target.mapping.continuity
									? { continuity: input.continuity }
									: {})
							}
						}
					]
				: [];

		const estimateWrite =
			singleEstimate && canEditCosting && !costingLocked
				? [
						{
							target: { id: singleEstimate.id, revision: singleEstimate.revision },
							set: { bim_assets: nextLines }
						}
					]
				: [];

		if (mappingWrite.length === 0 && estimateWrite.length === 0) {
			if (costingLocked) toast.error(t('bim_costing.locked_hint'));
			return;
		}

		bimBusy = 'reclassifying';
		fork(
			ctx
				.act({
					...(mappingWrite.length > 0 ? { 'asset_mappings.update': mappingWrite } : {}),
					...(estimateWrite.length > 0 ? { 'cost_estimates.update': estimateWrite } : {})
				})
				.pipe(
					Effect.match({
						onFailure: (err) => {
							bimBusy = 'idle';
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: (res) => {
							bimBusy = 'idle';
							editedLines = null;
							editedEstimateId = null;
							if (res.kind !== 'committed') return notify_outcome(ctx, res);
							toast.success(
								nextItem
									? t('bim_bench.reclassified_toast', { code: nextItem.code })
									: t('bim_bench.unassigned_toast')
							);
						}
					})
				)
		);
	}

	function syncEstimateAfterTunnelChange() {
		if (!singleEstimate || costingLocked || !canEditCosting || !record.bim_takeoff) return;
		fork(
			ctx.run('analyze_bim_file', { project_id: record.id, phase: 'cost' }).pipe(
				Effect.match({
					onFailure: (error) => {
						toast.error('message' in error ? error.message : String(error));
					},
					onSuccess: (res) => {
						if (res.kind !== 'committed') notify_outcome(ctx, res);
					}
				})
			)
		);
	}

	function basisForUnit(unit: MatrixUnit): DirectMatrixBasis {
		switch (unit) {
			case 'm':
				return 'length';
			case 'm2':
				return 'area';
			case 'm3':
				return 'volume';
			case 'kg':
				return 'weight';
			default:
				return 'count';
		}
	}

	function openAddNewItemSheet(target: ReclassifyTarget | null) {
		const suggested = suggestNewMatrixItemDefaults({
			label: target?.label ?? null,
			ifcClass: target?.ifcClass ?? null,
			service: target?.service ?? null,
			existingCodes: [...matrixByCode.keys()]
		});
		addItemSheet = {
			status: 'editing',
			target,
			draft: {
				code: target ? suggested.code : '',
				name: target ? suggested.name : '',
				discipline: suggested.discipline,
				trade: suggested.trade_specialty,
				unit: suggested.unit,
				basis: suggested.quantity_basis,
				rate: '0',
				waste: '5',
				carbon: '0'
			}
		};
	}

	function handleCreateAndAssignItem() {
		if (addItemSheet.status !== 'editing') return;
		const { target, draft } = addItemSheet;
		const code = draft.code
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9-]+/g, '-');
		const name = draft.name.trim();
		if (!canCreateItem || !code || !name) return;
		const newItemId = new_id('item_matrix');
		const rateVal = numText(draft.rate);
		const wasteVal = numText(draft.waste);
		const carbonVal = numText(draft.carbon);
		const createdMatrixItem: MatrixItem = {
			code,
			name,
			category: 'bim_asset',
			discipline: draft.discipline,
			trade_specialty: draft.trade,
			ifc_classes: target ? [target.ifcClass] : [],
			match_keywords: [],
			system_services: target?.service ? [target.service] : [],
			unit: draft.unit,
			quantity_basis: draft.basis,
			currency: record.currency,
			unit_rate: rateVal,
			waste_factor_pct: wasteVal,
			carbon_factor: carbonVal,
			active: true
		};

		const recomputed = target
			? recomputeEstimateAfterReclassify({
					extracted: extractedModel,
					estimateLines: liveLines,
					contingencyPct: liveContingency,
					currency: record.currency,
					matrix: [...matrixItems, createdMatrixItem],
					mappings,
					override: buildReclassifyOverride(target, extractedModel, {
						nextItem: createdMatrixItem
					})
				})
			: null;

		const nextLines = recomputed
			? (recomputed.bim_assets ?? []).map((line) => ({
					...line,
					...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
				}))
			: null;

		addItemSheet = { status: 'submitting', target, draft };
		fork(
			ctx
				.act({
					'item_matrix.create': [
						{
							id: newItemId,
							code,
							name,
							category: 'bim_asset' as const,
							discipline: draft.discipline,
							trade_specialty: draft.trade,
							...(target ? { ifc_classes: [target.ifcClass] } : {}),
							...(target?.service ? { system_services: [target.service] } : {}),
							unit: draft.unit,
							quantity_basis: draft.basis,
							currency: record.currency,
							unit_rate: rateVal,
							waste_factor_pct: wasteVal,
							carbon_factor: carbonVal,
							rate_basis: 'assumption' as const,
							active: true
						}
					],
					...(target?.mapping && canEditMapping && target.mapping.$approval == null
						? {
								'asset_mappings.update': [
									{
										target: { id: target.mapping.id, revision: target.mapping.revision },
										set: { item_id: newItemId }
									}
								]
							}
						: {}),
					...(nextLines && singleEstimate && canEditCosting && !costingLocked
						? {
								'cost_estimates.update': [
									{
										target: { id: singleEstimate.id, revision: singleEstimate.revision },
										set: { bim_assets: nextLines }
									}
								]
							}
						: {})
				})
				.pipe(
					Effect.match({
						onFailure: (err) => {
							addItemSheet = { status: 'editing', target, draft };
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: (res) => {
							addItemSheet = { status: 'closed' };
							editedLines = null;
							editedEstimateId = null;
							if (res.kind === 'committed') toast.success(t('bim_step.item_created', { code }));
							else notify_outcome(ctx, res);
						}
					})
				)
		);
	}

	function startAnalyzeRun(phase: 'all' | 'prepare' | 'cost' = 'all') {
		if (
			pipeline.status === 'uploading' ||
			pipeline.status === 'streaming' ||
			pipeline.status === 'starting' ||
			!projectBimFile
		) {
			return;
		}
		if (record.bim_takeoff == null) {
			fork(takeOff(record.id, ctx.file_url(projectBimFile)));
			return;
		}
		const baselineAt = record.bim_summary?.analyzed_at ?? null;
		pipeline = { status: 'starting', baselineAt };
		fork(
			ctx.run('analyze_bim_file', { project_id: record.id, phase }).pipe(
				Effect.match({
					onFailure: (error) => {
						const message = 'message' in error ? error.message : String(error);
						pipeline = { status: 'failed', error: message };
						toast.error(message);
					},
					onSuccess: (res) => {
						if (res.kind === 'committed') {
							pipeline = { status: 'running', run: { id: res.output.id }, baselineAt };
						} else {
							pipeline = { status: 'idle' };
							notify_outcome(ctx, res);
						}
					}
				})
			)
		);
	}

	const takeOff = (projectId: Id<'projects'>, source: File | string) => {
		pipeline = { status: 'streaming', notice: null };
		return storeProjectTakeoff(ctx, projectId, source, (progress) => {
			pipeline = { status: 'streaming', notice: takeoffProgressText(t, progress) };
		}).pipe(
			Effect.match({
				onFailure: (error) => {
					const message = 'message' in error ? error.message : String(error);
					pipeline = { status: 'failed', error: message };
				},
				onSuccess: (res) => {
					pipeline = {
						status: 'idle',
						notice: t('bim_costing.streaming_done', {
							assets: res.extracted.total_asset_count,
							archetypes: res.extracted.archetypes.length,
							visuals: res.visualCapturedCount,
							duplicates: res.duplicates,
							ms: res.durationMs
						})
					};
				}
			})
		);
	};

	function handleUploadProjectBim(event: Event) {
		const target = event.currentTarget;
		if (!(target instanceof HTMLInputElement)) return;
		const file = target.files?.[0];
		target.value = '';
		if (!file || pipeline.status === 'uploading' || pipeline.status === 'streaming') return;
		pipeline = { status: 'uploading' };
		const projectId = record.id;
		const revision = record.revision;
		fork(
			ctx.upload(file, 'projects.bim_file').pipe(
				Effect.flatMap((fileRef) =>
					ctx.act({
						'projects.update': [{ target: { id: projectId, revision }, set: { bim_file: fileRef } }]
					})
				),
				Effect.match({
					onFailure: (error) => {
						const message = 'message' in error ? error.message : String(error);
						pipeline = { status: 'failed', error: message };
						toast.error(message);
						return false;
					},
					onSuccess: (res) => {
						if (res.kind !== 'committed') {
							pipeline = { status: 'idle' };
							notify_outcome(ctx, res);
							return false;
						}
						return true;
					}
				}),
				Effect.flatMap((stored) => (stored ? takeOff(projectId, file) : Effect.void))
			)
		);
	}

	function downloadCleanIfc() {
		if (!projectBimFile || !extractedModel || bimBusy !== 'idle') return;
		bimBusy = 'cleaning_ifc';
		const overrides = new Map<string, BimAssetOverride>(
			mappings.map((m) => [
				m.signature,
				{
					ifc_class: m.ifc_class,
					continuity: m.continuity,
					service: m.service,
					matrix_code: m.item_id?.code ?? null,
					review_status: m.review_status,
					source: m.source
				}
			])
		);
		const snapExtracted = extractedModel;
		const fileUrl = ctx.file_url(projectBimFile);
		fork(
			fetchEffect(fileUrl, 'fetch-ifc-for-clean').pipe(
				Effect.flatMap((res) =>
					res.ok
						? Effect.tryPromise({
								try: () => res.text(),
								catch: (cause) => new Error(String(cause))
							})
						: Effect.fail(new Error('Failed to fetch IFC file'))
				),
				Effect.match({
					onFailure: (err) => {
						bimBusy = 'idle';
						toast.error(err.message);
					},
					onSuccess: (rawIfc) => {
						bimBusy = 'idle';
						const cleaned = cleanAndOrganizeIfcStep(rawIfc, snapExtracted, overrides);
						if (!cleaned.ok) {
							toast.error(cleaned.error);
							return;
						}
						download_blob(cleaned.ifcText, {
							name: `${safeFilename(record.project_name, 'model')}_CLEAN.ifc`,
							mime: 'application/x-step;charset=utf-8'
						});
						toast.success(t('bim_bench.clean_ifc_downloaded'));
					}
				})
			)
		);
	}

	const lensOptions = $derived([
		{ name: 'classify' as const, title: t('bim_bench.lens_classify'), icon: 'lucide:shapes' },
		{ name: 'costing' as const, title: t('bim_bench.lens_costing'), icon: 'lucide:calculator' },
		{ name: 'tasks' as const, title: t('bim_bench.lens_tasks'), icon: 'lucide:list-checks' },
		{
			name: 'compliance' as const,
			title: t('bim_bench.lens_compliance'),
			icon: 'lucide:shield-check'
		},
		{
			name: 'sustainability' as const,
			title: t('bim_bench.lens_sustainability'),
			icon: 'lucide:leaf'
		}
	]);

	const unitOptions = $derived<readonly ComboboxOption<MatrixUnit>[]>(
		UNIT_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'unit' })
		}))
	);
	const basisOptions = $derived<readonly ComboboxOption<DirectMatrixBasis>[]>(
		BASIS_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'quantity_basis' })
		}))
	);
	const disciplineOptions = $derived<readonly ComboboxOption<MatrixDiscipline>[]>(
		DISCIPLINE_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'discipline' })
		}))
	);
	const tradeOptions = $derived<readonly ComboboxOption<TradeSpecialty>[]>(
		TRADE_SPECIALTIES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'trade_specialty' })
		}))
	);

	function elementStoreyHint(element: IFCSelectedElement): string | null {
		const hit = element.properties.find((p) => /storey|level|floor/i.test(p.name));
		return hit?.value?.trim() || null;
	}
</script>

{#if canUpdateProject}
	<input
		bind:this={bimUploadInput}
		type="file"
		accept=".ifc,application/octet-stream"
		class="hidden"
		onchange={handleUploadProjectBim}
	/>
{/if}

{#snippet tapActionCard(element: IFCSelectedElement)}
	{#if activeLens === 'tasks'}
		{#if focusedTask}
			{@const isBound = (focusedTask.bim_express_ids ?? []).includes(element.expressId)}
			<Inline align="center" justify="between" gap="xs">
				<span class="min-w-0 truncate text-micro text-muted-foreground">
					{focusedTask.task_code}{#if isBound}
						· {t('tasks.bim_tagged_short')}{/if}
				</span>
				{#if canEditTask}
					<Button
						variant={isBound ? 'outline' : 'secondary'}
						class="h-6 px-2 text-micro"
						disabled={bimBusy !== 'idle'}
						onclick={() => toggleElementOnFocusedTask(element)}
					>
						<Icon name={isBound ? 'lucide:minus' : 'lucide:plus'} class="size-3" />
						{isBound ? t('bim_bench.unbind_element') : t('bim_bench.bind_element')}
					</Button>
				{/if}
			</Inline>
		{:else if canCreateTask}
			<Inline align="center" justify="end">
				<Button
					variant="secondary"
					class="h-6 px-2 text-micro"
					onclick={() => createTaskFromBim(element)}
				>
					<Icon name="lucide:plus" class="size-3" />
					{t('bim_bench.new_task_short')}
				</Button>
			</Inline>
		{/if}
	{:else}
		{@const match = resolveTappedElement({
			expressId: element.expressId,
			ifcClassHint: element.subtitle,
			extracted: extractedModel,
			estimateLines: liveLines,
			mappings
		})}
		{@const currentItemId =
			match?.mapping?.item_id?.id ??
			(match?.matrixCode ? (matrixByCode.get(match.matrixCode)?.id ?? null) : null)}
		{@const heldByProposal = match?.mapping?.$approval != null}
		{@const isUnmatched = currentItemId === null}
		<Stack gap="xs">
			<Inline align="center" justify="between" gap="xs">
				<Inline gap="xs" align="center" class="min-w-0">
					{#if isUnmatched}
						<Badge variant="warning" class="text-tiny">{t('bim_costing.status_unmatched')}</Badge>
					{:else}
						<span class="min-w-0 truncate font-mono text-micro text-muted-foreground">
							{match?.matrixCode}{#if match && match.elementCount > 0}
								· {match.elementCount}{/if}
						</span>
					{/if}
				</Inline>
				<Inline gap="xs" align="center" class="shrink-0">
					{#if match && match.expressIds.length > 1}
						<Button
							size="icon"
							variant="ghost"
							class="size-6 shrink-0"
							aria-label={t('bim_bench.isolate_same_type')}
							hint={t('bim_bench.isolate_same_type')}
							onclick={() => highlightIn3d(match.expressIds, match.label, match.key)}
						>
							<Icon name="lucide:layers" class="size-3" />
						</Button>
					{/if}
					{#if canCreateItem && !costingLocked}
						<Button
							variant={isUnmatched ? 'secondary' : 'ghost'}
							class="h-6 shrink-0 px-2 text-micro"
							onclick={() =>
								openAddNewItemSheet({
									source: 'tapped_element',
									mapping: match?.mapping ?? null,
									archetypeId: match?.archetypeId ?? null,
									lineKey: match?.matchedLines[0]?.asset_key ?? null,
									expressId: element.expressId,
									storey: elementStoreyHint(element),
									previousMatrixCode: match?.matrixCode ?? null,
									previousClassification: match?.label ?? element.title,
									ifcClass: match?.ifcClass ?? element.subtitle ?? 'IFCBUILDINGELEMENTPROXY',
									service: match?.service ?? null,
									label: match?.label ?? element.title
								})}
						>
							<Icon name="lucide:plus" class="size-3" />
							{t('bim_bench.new_item_short')}
						</Button>
					{/if}
				</Inline>
			</Inline>
			{#if costingLocked}
				<Inline align="center" justify="between" gap="xs">
					<span class="min-w-0 truncate text-micro text-muted-foreground">
						{t('bim_costing.locked_hint')}
					</span>
					{#if canEditCosting}
						<Button
							variant="outline"
							class="h-6 px-2 text-micro"
							disabled={bimBusy !== 'idle'}
							onclick={unlockBaselinedEstimate}
						>
							{t('bim_bench.unlock_estimate')}
						</Button>
					{/if}
				</Inline>
			{:else if (canEditMapping || canEditCosting) && !heldByProposal}
				<Picker
					{ctx}
					of="item_matrix"
					where={{
						category: { eq: 'bim_asset' },
						quantity_basis: { ne: 'derived' },
						active: { eq: true }
					}}
					value={currentItemId}
					disabled={bimBusy !== 'idle'}
					on_change={(nextId) => {
						if (nextId === currentItemId) return;
						applyManualReclassification({
							target: {
								source: 'tapped_element',
								mapping: match?.mapping ?? null,
								archetypeId: match?.archetypeId ?? null,
								lineKey: match?.matchedLines[0]?.asset_key ?? null,
								expressId: element.expressId,
								storey: elementStoreyHint(element),
								previousMatrixCode: match?.matrixCode ?? null,
								previousClassification: match?.label ?? element.title,
								ifcClass: match?.ifcClass ?? element.subtitle ?? 'IFCBUILDINGELEMENTPROXY',
								service: match?.service ?? null,
								label: match?.label ?? element.title
							},
							nextItemId: nextId
						});
					}}
				/>
			{:else if heldByProposal}
				<Badge variant="warning" class="text-tiny">{t('bim_step.pending_approval')}</Badge>
			{/if}
		</Stack>
	{/if}
{/snippet}

{#snippet viewerPane()}
	<Bound size="fill">
		{#if projectBimFile && viewer && activeIfcSrc}
			{#await viewer}
				<Inline align="center" justify="center" size="fill" aria-busy="true">
					<Spinner />
					<span class="text-xs text-muted-foreground">{t('component.loading_viewer')}</span>
				</Inline>
			{:then mod}
				<mod.default
					t={ctx.t}
					src={activeIfcSrc}
					alt={projectBimFile.name}
					{markerGroups}
					tasks={activeLens === 'tasks' ? bimTasks : []}
					{focus}
					selectedExtra={tapActionCard}
					onClearFocus={() => {
						focusedRowKey = null;
						onFocusChange(null);
					}}
					onOpenTask={(taskId) => open_record('tasks', taskId)}
					{...viewerExcludeClasses ? { excludeClasses: viewerExcludeClasses } : {}}
				/>
			{:catch error}
				<Alert.Root variant="destructive"><Alert.Title>{String(error)}</Alert.Title></Alert.Root>
			{/await}
		{/if}
	</Bound>
{/snippet}

{#snippet taskRowActions(row: { readonly id: Id<'tasks'> })}
	{@const active = focus?.kind === 'task' && focus.task === row.id}
	<div class="flex items-center px-1">
		<Button
			size="icon"
			variant={active ? 'secondary' : 'ghost'}
			class="size-7"
			aria-label={t('bim_bench.highlight_task')}
			hint={t('bim_bench.highlight_task')}
			onclick={(e) => {
				e.stopPropagation();
				focusTask(row.id);
			}}
		>
			<Icon name="lucide:eye" class="size-3.5" />
		</Button>
		<Button
			size="icon"
			variant="ghost"
			class="size-7"
			aria-label={t('bim.open_task')}
			hint={t('bim.open_task')}
			onclick={(e) => {
				e.stopPropagation();
				open_record('tasks', row.id);
			}}
		>
			<Icon name="lucide:maximize-2" class="size-3.5" />
		</Button>
	</div>
{/snippet}

{#snippet activeLensPane()}
	{#if activeLens === 'classify'}
		<BimClassifyLens
			{ctx}
			extracted={extractedModel}
			{mappings}
			estimateLines={liveLines}
			{matrixIdByCode}
			bind:filter={classifyFilter}
			focusedKey={focusedRowKey}
			canEdit={(canEditMapping || canEditCosting) && !costingLocked}
			canCreateItem={canCreateItem && !costingLocked}
			canRerun={canRunAnalyze}
			locked={costingLocked}
			busy={isRunning}
			cleaningIfc={bimBusy === 'cleaning_ifc'}
			onHighlight={highlightIn3d}
			onReclassify={({ target, nextItemId, ifcClass, service, continuity }) =>
				applyManualReclassification({
					target: {
						source: 'classify_row',
						mapping: target.mapping,
						archetypeId: target.archetype_id,
						lineKey: target.line_key,
						previousMatrixCode: target.matrix_code,
						previousClassification: target.label,
						ifcClass: target.ifc_class,
						service: target.service,
						label: target.label
					},
					nextItemId,
					...(ifcClass ? { ifcClass } : {}),
					...(service !== undefined ? { service } : {}),
					...(continuity ? { continuity } : {})
				})}
			onOpenNewItem={(target) =>
				openAddNewItemSheet(
					target
						? {
								source: 'classify_row',
								mapping: target.mapping,
								archetypeId: target.archetype_id,
								lineKey: target.line_key,
								previousMatrixCode: target.matrix_code,
								previousClassification: target.label,
								ifcClass: target.ifc_class,
								service: target.service,
								label: target.label
							}
						: null
				)}
			onRerun={() => startAnalyzeRun('all')}
			{...canEditCosting ? { onUnlock: unlockBaselinedEstimate } : {}}
			{...extractedModel ? { onDownloadCleanIfc: downloadCleanIfc } : {}}
			onProposalDecided={syncEstimateAfterTunnelChange}
		/>
	{:else if activeLens === 'costing'}
		<BimCostingLens
			{ctx}
			projectName={record.project_name}
			currency={activeEstimate?.currency ?? record.currency}
			lines={liveLines}
			classifiedCount={liveTotals?.classified_asset_count ??
				activeEstimate?.classified_asset_count ??
				0}
			totalAssetCount={liveTotals?.bim_asset_count ?? activeEstimate?.bim_asset_count ?? 0}
			unmatchedCount={liveTotals?.unmatched_asset_count ??
				activeEstimate?.unmatched_asset_count ??
				0}
			subtotal={liveTotals?.bim_subtotal ?? activeEstimate?.bim_subtotal ?? '0'}
			contingencyPct={liveContingency}
			contingencyAmount={liveTotals?.contingency_amount ??
				activeEstimate?.contingency_amount ??
				'0'}
			totalEstimate={liveTotals?.total_estimate ?? activeEstimate?.total_estimate ?? '0'}
			editable={canEditCosting && !costingLocked && activeEstimate !== null}
			locked={costingLocked}
			saving={figuresSaver.pending}
			focusedKey={focusedRowKey}
			onUpdateLines={updateDraftLines}
			onUpdateContingency={updateDraftContingency}
			onHighlight={highlightIn3d}
			onViewUnmatched={() => {
				classifyFilter = 'unmatched';
				activeLens = 'classify';
			}}
			{...canEditCosting ? { onUnlock: unlockBaselinedEstimate } : {}}
		/>
	{:else if activeLens === 'tasks'}
		<Stack gap="xs" size="fill">
			{#if focusedTask}
				<Surface tone="subtle" padding="xs" radius="control">
					<Inline align="center" justify="between" gap="xs">
						<Inline gap="xs" align="center" class="min-w-0">
							<Icon name="lucide:mouse-pointer-click" class="size-3.5 shrink-0 text-primary" />
							<span class="min-w-0 truncate text-xs text-foreground">
								{t('bim_bench.binding_compact', {
									code: focusedTask.task_code,
									count: focusedTask.bim_express_ids?.length ?? 0
								})}
							</span>
						</Inline>
						<Button
							variant="ghost"
							class="h-6 shrink-0 px-2 text-micro"
							onclick={() => {
								focusedRowKey = null;
								onFocusChange(null);
							}}
						>
							{t('bim_bench.done_binding')}
						</Button>
					</Inline>
				</Surface>
			{/if}
			<Bound size="fill">
				<Table
					{ctx}
					of="tasks"
					key={`project:bim-tasks:${record.id}`}
					where={{ project_id: { eq: record.id }, kind: { eq: 'bim' } }}
					order_by={{ task_code: 'asc' }}
					on_open={(row) => focusTask(row.id)}
					row_class={(row) =>
						focus?.kind === 'task' && row.id === focus.task
							? 'bg-accent/40 [&>td]:bg-accent'
							: undefined}
					row_trailing={taskRowActions}
					toolbar={{
						title: false,
						description: false,
						actions: false,
						select: false,
						export: false,
						delete: false,
						new: canCreateTask ? () => onCreateTask({ project_id: record.id, kind: 'bim' }) : false
					}}
					columns={[{ field: 'task_code' }]}
				/>
			</Bound>
		</Stack>
	{:else if activeLens === 'compliance'}
		<BimComplianceLens
			{ctx}
			{record}
			{today}
			{ruleByCode}
			focusedKey={focusedRowKey}
			canRerun={canRunAnalyze}
			busy={isRunning}
			onHighlight={highlightIn3d}
			onRerun={() => startAnalyzeRun('prepare')}
		/>
	{:else}
		<BimSustainabilityLens
			{ctx}
			{record}
			{today}
			lines={liveLines}
			focusedKey={focusedRowKey}
			onHighlight={highlightIn3d}
			{onCreateSustainabilityLog}
		/>
	{/if}
{/snippet}

{#if !projectBimFile || !hasClassification}
	<!-- Pre-classification: ONE simple full-view card -->
	<Bound size="fill" inset>
		<Center measure="reading">
			{#if !projectBimFile}
				<EmptyState
					variant="card"
					icon="file"
					title={t('component.no_ifc_model')}
					hint={t('bim_bench.empty_upload_hint')}
				>
					{#if canUpdateProject}
						<Button variant="brand" disabled={bimUploading} onclick={() => bimUploadInput?.click()}>
							{#if bimUploading}
								<Spinner class="size-3.5" />
							{:else}
								<Icon name="lucide:upload" class="size-3.5" />
							{/if}
							{t('component.upload_ifc_model')}
						</Button>
					{/if}
				</EmptyState>
			{:else if isRunning}
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="sm">
						<Inline gap="sm" align="center" aria-live="polite">
							<Spinner class="size-4 shrink-0" />
							<span class="text-label">{t('bim_workflow.step1_running_title')}</span>
						</Inline>
						{#if bimStreamNotice}
							<p class="text-xs text-muted-foreground">{bimStreamNotice}</p>
						{/if}
						{#if activeRun}
							<RunStatus {ctx} automation="analyze_bim_file" run={activeRun} />
						{/if}
					</Stack>
				</Surface>
			{:else if runError}
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="md">
						<Alert.Root variant="destructive">
							<Alert.Title>{t('bim_workflow.step1_failed_title')}</Alert.Title>
							<Alert.Description>{runError}</Alert.Description>
						</Alert.Root>
						<Cluster gap="xs">
							{#if canRunAnalyze}
								<Button variant="brand" onclick={() => startAnalyzeRun('all')}>
									<Icon name="lucide:refresh-cw" class="size-3.5" />
									{t('bim_workflow.retry_step1')}
								</Button>
							{/if}
							{#if canUpdateProject}
								<Button variant="outline" onclick={() => bimUploadInput?.click()}>
									<Icon name="lucide:upload" class="size-3.5" />
									{t('component.replace_ifc_model')}
								</Button>
							{/if}
						</Cluster>
					</Stack>
				</Surface>
			{:else}
				<EmptyState
					variant="card"
					icon="file"
					title={t('bim_bench.start_classify_title')}
					hint={t('bim_bench.start_classify_hint')}
				>
					<Stack gap="sm" align="center">
						<Badge variant="outline" class="font-mono text-tiny">
							<Icon name="lucide:file-box" class="size-3" />
							{projectBimFile.name}{#if record.bim_version}
								· {record.bim_version}{/if}
						</Badge>
						<Cluster gap="xs">
							{#if canRunAnalyze}
								<Button variant="brand" onclick={() => startAnalyzeRun('all')}>
									<Icon name="lucide:sparkles" class="size-3.5" />
									{t('bim_bench.start_classify_cta')}
								</Button>
							{/if}
							{#if canUpdateProject}
								<Button variant="outline" onclick={() => bimUploadInput?.click()}>
									<Icon name="lucide:upload" class="size-3.5" />
									{t('component.replace_ifc_model')}
								</Button>
							{/if}
						</Cluster>
					</Stack>
				</EmptyState>
			{/if}
		</Center>
	</Bound>
{:else}
	<!-- Main Unified 5-Lens BIM Workbench -->
	<Bound size="fill" inset>
		<Stack gap="xs" size="fill">
			<Surface tone="subtle" padding="xs" radius="control">
				<Cluster align="center" justify="between" gap="xs">
					<Inline gap="xs" align="center" class="min-w-0">
						<Icon name="lucide:file-box" class="size-3.5 shrink-0 text-muted-foreground" />
						<a
							href={activeIfcSrc}
							download={projectBimFile.name}
							class="max-w-44 truncate font-mono text-xs text-foreground hover:underline"
							title={projectBimFile.name}
						>
							{projectBimFile.name}
						</a>
						{#if record.bim_version}
							<Badge variant="outline" class="shrink-0 font-mono text-tiny">
								{record.bim_version}
							</Badge>
						{/if}
						{#if canUpdateProject}
							<Button
								size="icon"
								variant="ghost"
								class="size-6"
								disabled={bimUploading || bimStreaming}
								aria-label={t('component.replace_ifc_model')}
								hint={t('component.replace_ifc_model')}
								onclick={() => bimUploadInput?.click()}
							>
								{#if bimUploading}
									<Spinner class="size-3" />
								{:else}
									<Icon name="lucide:upload" class="size-3" />
								{/if}
							</Button>
						{/if}
					</Inline>

					<TabStrip
						items={lensOptions}
						value={activeLens}
						on_value_change={(name) => {
							const next = lensOptions.find((option) => option.name === name)?.name;
							if (next === undefined) return;
							activeLens = next;
							if (next !== 'tasks' && focus?.kind === 'task') {
								focusedRowKey = null;
								onFocusChange(null);
							}
						}}
						label={t('project.tab_bim')}
					/>
				</Cluster>
			</Surface>

			{#if isRunning}
				<Surface tone="subtle" padding="xs" radius="control">
					<Inline gap="sm" align="center" aria-live="polite">
						<Spinner class="size-3.5 shrink-0" />
						<span class="min-w-0 truncate text-xs text-muted-foreground">
							{bimStreamNotice ?? t('bim_workflow.step1_running_title')}
						</span>
						{#if activeRun}
							<RunStatus {ctx} automation="analyze_bim_file" run={activeRun} />
						{/if}
					</Inline>
				</Surface>
			{:else if runError}
				<Alert.Root variant="destructive">
					<Alert.Title>{t('bim_workflow.step1_failed_title')}</Alert.Title>
					<Alert.Description>{runError}</Alert.Description>
				</Alert.Root>
			{/if}

			{#if takeoffError}
				<Alert.Root variant="destructive">
					<Inline align="center" justify="between" gap="sm">
						<Alert.Description>{takeoffError}</Alert.Description>
						{#if record.bim_takeoff}
							{@const takeoffRef = record.bim_takeoff}
							<Button
								variant="outline"
								class="h-6 shrink-0 px-2 text-micro"
								onclick={() => loadTakeoff(takeoffRef)}
							>
								<Icon name="lucide:refresh-cw" class="size-3" />
								{t('bim_workflow.retry_step1')}
							</Button>
						{/if}
					</Inline>
				</Alert.Root>
			{/if}

			<Split
				size="fill"
				ratio={activeLens === 'tasks' ? 'wide' : activeLens === 'classify' ? 'half' : 'third'}
				collapse="switch"
				switch_labels={[t('component.coordination_model'), t('project.tab_bim')]}
				start={viewerPane}
				end={activeLensPane}
			/>
		</Stack>
	</Bound>
{/if}

<Sheet
	open={addItemSheet.status !== 'closed'}
	on_open_change={(open) => {
		if (!open && addItemSheet.status !== 'submitting') {
			addItemSheet = { status: 'closed' };
		}
	}}
	title={t('bim_step.new_matrix_title')}
	memory="construction:bim-add-item"
>
	{#if addItemSheet.status !== 'closed'}
		{@const sheetTarget = addItemSheet.target}
		{@const draft = addItemSheet.draft}
		{@const submitting = addItemSheet.status === 'submitting'}
		<Bound size="content" inset>
			<Stack gap="md">
				{#if sheetTarget}
					<Surface tone="subtle" padding="xs" radius="control">
						<span class="text-xs font-medium text-foreground">
							{t('bim_bench.assign_to_asset', { label: sheetTarget.label })}
						</span>
					</Surface>
				{/if}
				<Grid minimum="compact" gap="sm">
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.code')}</span>
						<Input
							value={draft.code}
							oninput={(e) => patchAddItemDraft({ code: e.currentTarget.value })}
							disabled={submitting}
							placeholder={t('models.item_matrix.fields.code')}
							aria-label={t('models.item_matrix.fields.code')}
							class="font-mono text-xs"
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.name')}</span>
						<Input
							value={draft.name}
							oninput={(e) => patchAddItemDraft({ name: e.currentTarget.value })}
							disabled={submitting}
							aria-label={t('models.item_matrix.fields.name')}
							class="text-xs"
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.discipline')}</span>
						<Combobox
							options={disciplineOptions}
							value={draft.discipline}
							disabled={submitting}
							searchable={false}
							aria-label={t('models.item_matrix.fields.discipline')}
							on_change={(next) => {
								if (next) patchAddItemDraft({ discipline: next });
							}}
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.trade_specialty')}</span>
						<Combobox
							options={tradeOptions}
							value={draft.trade}
							disabled={submitting}
							searchable={true}
							aria-label={t('models.item_matrix.fields.trade_specialty')}
							on_change={(next) => {
								if (next) patchAddItemDraft({ trade: next });
							}}
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.unit')}</span>
						<Combobox
							options={unitOptions}
							value={draft.unit}
							disabled={submitting}
							searchable={false}
							aria-label={t('models.item_matrix.fields.unit')}
							on_change={(next) => {
								if (next) patchAddItemDraft({ unit: next, basis: basisForUnit(next) });
							}}
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.quantity_basis')}</span>
						<Combobox
							options={basisOptions}
							value={draft.basis}
							disabled={submitting}
							searchable={false}
							aria-label={t('models.item_matrix.fields.quantity_basis')}
							on_change={(next) => {
								if (next) patchAddItemDraft({ basis: next });
							}}
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">
							{`${t('models.item_matrix.fields.unit_rate')} (${record.currency})`}
						</span>
						<Input
							value={draft.rate}
							oninput={(e) => patchAddItemDraft({ rate: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							aria-label={t('models.item_matrix.fields.unit_rate')}
							class="text-right font-mono text-xs tabular-nums"
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.waste_factor_pct')}</span>
						<Input
							value={draft.waste}
							oninput={(e) => patchAddItemDraft({ waste: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							aria-label={t('models.item_matrix.fields.waste_factor_pct')}
							class="text-right font-mono text-xs tabular-nums"
						/>
					</Stack>
					<Stack gap="xs">
						<span class="text-overline">{t('models.item_matrix.fields.carbon_factor')}</span>
						<Input
							value={draft.carbon}
							oninput={(e) => patchAddItemDraft({ carbon: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							aria-label={t('models.item_matrix.fields.carbon_factor')}
							class="text-right font-mono text-xs tabular-nums"
						/>
					</Stack>
				</Grid>

				<Cluster justify="end" gap="xs">
					<Button
						variant="ghost"
						disabled={submitting}
						onclick={() => (addItemSheet = { status: 'closed' })}
					>
						{t('bim_step.cancel')}
					</Button>
					<Button
						variant="brand"
						disabled={submitting || !draft.code.trim() || !draft.name.trim()}
						onclick={handleCreateAndAssignItem}
					>
						{#if submitting}
							<Spinner class="size-3.5" />
						{:else}
							<Icon name="lucide:plus" class="size-3.5" />
						{/if}
						{t('bim_step.create_matrix_item')}
					</Button>
				</Cluster>
			</Stack>
		</Bound>
	{/if}
</Sheet>
