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
	import { new_id, type Id, type Row } from '@norbital-ai/bolt';
	import type { PageContext } from '@norbital-ai/bolt/page';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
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
		toast,
		use_act,
		type ComboboxOption
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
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
		type AssetMappingRef
	} from '../../../services/bim/reclassify.js';
	import {
		ExtractedBimModelSchema,
		type BimTakeoffLine,
		type ContinuityMode,
		type ExtractedBimModel,
		type MatrixItem,
		type SopRule
	} from '../../../services/bim/schema.js';
	import { downloadTextFile, safeFilename } from '../../../services/ui/download.js';
	import SegmentedToggle from '../../../services/ui/SegmentedToggle.svelte';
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
	type MatrixBasis = Row<'item_matrix'>['quantity_basis'];
	type MatrixDiscipline = Row<'item_matrix'>['discipline'];

	const UNIT_VALUES: readonly MatrixUnit[] = ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct'];
	const BASIS_VALUES: readonly MatrixBasis[] = ['count', 'length', 'area', 'volume', 'weight'];
	const DISCIPLINE_VALUES: readonly MatrixDiscipline[] = [
		'architecture',
		'structural',
		'mep',
		'civil',
		'preliminaries',
		'general'
	];

	const decodeTakeoff = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtractedBimModelSchema));
	const optNum = (raw: string | number | null | undefined): number | null => {
		if (raw == null) return null;
		const n = typeof raw === 'number' ? raw : Number(raw);
		return Number.isFinite(n) ? n : null;
	};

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
		focus: (IFCViewerFocus & { readonly task?: string }) | null;
		onFocusChange: (next: (IFCViewerFocus & { readonly task?: string }) | null) => void;
		onCreateTask: (values: Record<string, unknown>) => void;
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
		matrixRows.map((r) => ({
			...r,
			ifc_classes: r.ifc_classes ?? [],
			match_keywords: r.match_keywords ?? [],
			system_services: r.system_services ?? [],
			min_size_mm: optNum(r.min_size_mm),
			max_size_mm: optNum(r.max_size_mm)
		}))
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
	let extractedModel = $state.raw<ExtractedBimModel | null>(null);
	let loadedTakeoffId = $state<string | null>(null);
	$effect(() => {
		const takeoffRef = record.bim_takeoff;
		if (!takeoffRef) {
			extractedModel = null;
			loadedTakeoffId = null;
			return;
		}
		if (loadedTakeoffId === takeoffRef.id) return;
		loadedTakeoffId = takeoffRef.id;
		const url = ctx.file_url(takeoffRef);
		fork(
			fetchEffect(url, 'fetch-bim-takeoff').pipe(
				Effect.flatMap((res) =>
					res.ok
						? Effect.tryPromise({
								try: () => res.text(),
								catch: (cause) => new Error(String(cause))
							})
						: Effect.fail(new Error('takeoff-http-error'))
				),
				Effect.flatMap(decodeTakeoff),
				Effect.match({
					onFailure: () => {
						extractedModel = null;
					},
					onSuccess: (model) => {
						if (loadedTakeoffId === takeoffRef.id) extractedModel = model;
					}
				})
			)
		);
	});

	// ── State ──
	let activeLens = $state<WorkbenchLens>('classify');
	let classifyFilter = $state<'all' | 'unmatched' | 'proposals'>('all');
	let focusedRowKey = $state<string | null>(null);
	let activeRun = $state<{ readonly id: string } | null>(null);
	let startingRun = $state(false);
	let runBaselineAt = $state<string | null | undefined>(undefined);
	let bimStreaming = $state(false);
	let bimUploading = $state(false);
	let cleaningIfc = $state(false);
	let bimStreamNotice = $state<string | null>(null);
	let bimStreamError = $state<string | null>(null);
	let bimUploadInput = $state<HTMLInputElement | null>(null);
	let taskBindingBusy = $state(false);
	let reclassifying = $state(false);
	let unlockingEstimate = $state(false);

	// New Item Matrix item sheet state (shared by 3D tap card and Classify lens)
	let addItemOpen = $state(false);
	let addItemTarget = $state<{
		readonly mapping: AssetMappingRef | null;
		readonly archetypeId: string | null;
		readonly lineKey: string | null;
		readonly expressId?: number | null;
		readonly storey?: string | null;
		readonly previousMatrixCode: string | null;
		readonly previousClassification: string | null;
		readonly ifcClass: string;
		readonly service: string | null;
		readonly label: string;
	} | null>(null);
	let creatingItem = $state(false);
	let newCode = $state('');
	let newName = $state('');
	let newDiscipline = $state<MatrixDiscipline>('architecture');
	let newTrade = $state<TradeSpecialty>('general');
	let newUnit = $state<MatrixUnit>('ea');
	let newBasis = $state<MatrixBasis>('count');
	let newRate = $state<string | number>('0');
	let newWaste = $state<string | number>('5');
	let newCarbon = $state<string | number>('0');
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
	const runError = $derived(bimStreamError ?? record.bim_costing_error ?? null);
	const isRunning = $derived(
		bimStreaming ||
			(record.bim_takeoff != null && record.bim_costing_dirty && !record.bim_costing_error) ||
			(startingRun && !runError) ||
			(runBaselineAt !== undefined &&
				!runError &&
				(record.bim_summary?.analyzed_at ?? null) === runBaselineAt)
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

	$effect(() => {
		if (!singleEstimate || !figuresDirty || costingLocked || figuresSaver.pending) return;
		const version = draftVersion;
		if (version === savedVersion) return;
		const snapId = singleEstimate.id;
		const snapRevision = singleEstimate.revision;
		const snapLines = [...liveLines];
		const snapContingency = liveContingency;
		const timer = setTimeout(() => {
			if (costingLocked || figuresSaver.pending) return;
			savedVersion = version;
			figuresSaver.run(
				ctx
					.act({
						'cost_estimates.update': [
							{
								target: { id: snapId, revision: snapRevision },
								set: { bim_assets: snapLines, contingency_pct: snapContingency }
							}
						]
					})
					.pipe(
						Effect.tap(() =>
							Effect.sync(() => {
								if (draftVersion === version) {
									editedLines = null;
									editedContingency = null;
									editedEstimateId = null;
								}
							})
						)
					)
			);
		}, 450);
		return () => clearTimeout(timer);
	});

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
		new Map<string, (typeof rawBimTasks)[number]>(
			rawBimTasks.map((task) => [task.id, task] as const)
		)
	);
	const focusedTask = $derived(focus?.task ? (rawTaskById.get(focus.task) ?? null) : null);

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
		onFocusChange({ label, expressIds: [...expressIds] });
	}

	function focusTask(taskId: string) {
		const task = rawTaskById.get(taskId);
		if (!task) return;
		if (focus?.task === taskId) {
			focusedRowKey = null;
			onFocusChange(null);
			return;
		}
		focusedRowKey = taskId;
		onFocusChange({
			task: taskId,
			label: `${task.task_code} · ${task.title}`,
			expressIds: [...(task.bim_express_ids ?? [])]
		});
	}

	function toggleElementOnFocusedTask(element: IFCSelectedElement) {
		const task = focusedTask;
		if (!task || !canEditTask || taskBindingBusy) return;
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
		taskBindingBusy = true;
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
							taskBindingBusy = false;
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: () => {
							taskBindingBusy = false;
							onFocusChange({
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
		if (!singleEstimate || !canEditCosting || unlockingEstimate || !costingLocked) return;
		unlockingEstimate = true;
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
							unlockingEstimate = false;
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: () => {
							unlockingEstimate = false;
						}
					})
				)
		);
	}

	function applyManualReclassification(input: {
		readonly mapping: AssetMappingRef | null;
		readonly archetypeId: string | null;
		readonly lineKey: string | null;
		readonly expressId?: number | null;
		readonly storey?: string | null;
		readonly previousMatrixCode: string | null;
		readonly previousClassification: string | null;
		readonly previousIfcClass: string;
		readonly nextItemId: Id<'item_matrix'> | null;
		readonly ifcClass?: string;
		readonly service?: string | null;
		readonly continuity?: ContinuityMode;
		readonly extraMatrixItem?: MatrixItem;
	}) {
		if (reclassifying) return;
		const nextRow = input.nextItemId ? (matrixById.get(input.nextItemId) ?? null) : null;
		const nextItem: MatrixItem | null =
			input.extraMatrixItem ??
			(nextRow
				? {
						...nextRow,
						ifc_classes: nextRow.ifc_classes ?? [],
						match_keywords: nextRow.match_keywords ?? [],
						system_services: nextRow.system_services ?? [],
						min_size_mm: optNum(nextRow.min_size_mm),
						max_size_mm: optNum(nextRow.max_size_mm)
					}
				: null);

		const allMatrix = input.extraMatrixItem ? [...matrixItems, input.extraMatrixItem] : matrixItems;
		const recomputed = recomputeEstimateAfterReclassify({
			extracted: extractedModel,
			estimateLines: liveLines,
			contingencyPct: liveContingency,
			currency: record.currency,
			matrix: allMatrix,
			mappings,
			override: {
				signature: input.mapping?.signature ?? null,
				archetypeId: input.archetypeId,
				lineKey: input.lineKey,
				...(input.expressId != null ? { expressId: input.expressId } : {}),
				...(input.storey ? { storey: input.storey } : {}),
				previousMatrixCode: input.previousMatrixCode,
				previousClassification: input.previousClassification,
				previousIfcClass: input.previousIfcClass,
				nextItem,
				...(input.ifcClass ? { ifcClass: input.ifcClass } : {}),
				...(input.service !== undefined ? { service: input.service } : {}),
				...(input.continuity ? { continuity: input.continuity } : {})
			}
		});

		const nextLines = (recomputed.bim_assets ?? []).map((line) => ({
			...line,
			...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
		}));
		const mappingWrite =
			input.mapping && canEditMapping && input.mapping.$approval == null
				? [
						{
							target: { id: input.mapping.id, revision: input.mapping.revision },
							set: {
								item_id: input.nextItemId,
								...(input.ifcClass && input.ifcClass !== input.mapping.ifc_class
									? { ifc_class: input.ifcClass }
									: {}),
								...(input.service !== undefined && input.service !== input.mapping.service
									? { service: input.service }
									: {}),
								...(input.continuity && input.continuity !== input.mapping.continuity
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

		reclassifying = true;
		fork(
			ctx
				.act({
					...(mappingWrite.length > 0 ? { 'asset_mappings.update': mappingWrite } : {}),
					...(estimateWrite.length > 0 ? { 'cost_estimates.update': estimateWrite } : {})
				})
				.pipe(
					Effect.match({
						onFailure: (err) => {
							reclassifying = false;
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: (res) => {
							reclassifying = false;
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
		fork(ctx.run('analyze_bim_file', { project_id: record.id, phase: 'cost' }).pipe(Effect.ignore));
	}

	function basisForUnit(unit: MatrixUnit): MatrixBasis {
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

	function openAddNewItemSheet(
		target: {
			readonly mapping: AssetMappingRef | null;
			readonly archetypeId: string | null;
			readonly lineKey: string | null;
			readonly expressId?: number | null;
			readonly storey?: string | null;
			readonly previousMatrixCode: string | null;
			readonly previousClassification: string | null;
			readonly ifcClass: string;
			readonly service: string | null;
			readonly label: string;
		} | null
	) {
		addItemTarget = target;
		const suggested = suggestNewMatrixItemDefaults({
			label: target?.label ?? null,
			ifcClass: target?.ifcClass ?? null,
			service: target?.service ?? null,
			existingCodes: [...matrixByCode.keys()]
		});
		newCode = target ? suggested.code : '';
		newName = target ? suggested.name : '';
		newDiscipline = suggested.discipline;
		newTrade = suggested.trade_specialty;
		newUnit = suggested.unit;
		newBasis = suggested.quantity_basis;
		newRate = '0';
		newWaste = '5';
		newCarbon = '0';
		addItemOpen = true;
	}

	function handleCreateAndAssignItem() {
		const code = newCode
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9-]+/g, '-');
		const name = newName.trim();
		if (!canCreateItem || creatingItem || !code || !name) return;
		const newItemId = new_id('item_matrix');
		const target = addItemTarget;
		const rateVal = numText(newRate);
		const wasteVal = numText(newWaste);
		const carbonVal = numText(newCarbon);
		const createdMatrixItem: MatrixItem = {
			code,
			name,
			category: 'bim_asset',
			discipline: newDiscipline,
			trade_specialty: newTrade,
			ifc_classes: target ? [target.ifcClass] : [],
			match_keywords: [],
			system_services: target?.service ? [target.service] : [],
			unit: newUnit,
			quantity_basis: newBasis,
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
					override: {
						signature: target.mapping?.signature ?? null,
						archetypeId: target.archetypeId,
						lineKey: target.lineKey,
						...(target.expressId != null ? { expressId: target.expressId } : {}),
						...(target.storey ? { storey: target.storey } : {}),
						previousMatrixCode: target.previousMatrixCode,
						previousClassification: target.previousClassification,
						previousIfcClass: target.ifcClass,
						nextItem: createdMatrixItem
					}
				})
			: null;

		const nextLines = recomputed
			? (recomputed.bim_assets ?? []).map((line) => ({
					...line,
					...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
				}))
			: null;

		creatingItem = true;
		addItemOpen = false;
		addItemTarget = null;
		fork(
			ctx
				.act({
					'item_matrix.create': [
						{
							id: newItemId,
							code,
							name,
							category: 'bim_asset' as const,
							discipline: newDiscipline,
							trade_specialty: newTrade,
							...(target ? { ifc_classes: [target.ifcClass] } : {}),
							...(target?.service ? { system_services: [target.service] } : {}),
							unit: newUnit,
							quantity_basis: newBasis,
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
							creatingItem = false;
							addItemTarget = target;
							addItemOpen = true;
							toast.error('message' in err ? err.message : String(err));
						},
						onSuccess: (res) => {
							creatingItem = false;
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
		if (startingRun || bimStreaming || !projectBimFile) return;
		bimStreamError = null;
		if (record.bim_takeoff == null) {
			fork(takeOff(record.id, ctx.file_url(projectBimFile)));
			return;
		}
		startingRun = true;
		runBaselineAt = record.bim_summary?.analyzed_at ?? null;
		fork(
			ctx.run('analyze_bim_file', { project_id: record.id, phase }).pipe(
				Effect.match({
					onFailure: (error) => {
						startingRun = false;
						runBaselineAt = undefined;
						toast.error('message' in error ? error.message : String(error));
					},
					onSuccess: (res) => {
						startingRun = false;
						if (res.kind === 'committed') {
							activeRun = { id: res.output.id };
						} else {
							runBaselineAt = undefined;
						}
					}
				})
			)
		);
	}

	const takeOff = (projectId: Id<'projects'>, source: File | string) => {
		bimStreamError = null;
		bimStreamNotice = null;
		bimStreaming = true;
		return storeProjectTakeoff(ctx, projectId, source, (progress) => {
			bimStreamNotice = takeoffProgressText(t, progress);
		}).pipe(
			Effect.match({
				onFailure: (error) => {
					bimStreaming = false;
					bimStreamNotice = null;
					bimStreamError = 'message' in error ? error.message : String(error);
				},
				onSuccess: (res) => {
					bimStreaming = false;
					bimStreamNotice = t('bim_costing.streaming_done', {
						assets: res.extracted.total_asset_count,
						archetypes: res.extracted.archetypes.length,
						visuals: res.visualCapturedCount,
						duplicates: res.duplicates,
						ms: res.durationMs
					});
				}
			})
		);
	};

	function handleUploadProjectBim(event: Event) {
		const target = event.currentTarget;
		if (!(target instanceof HTMLInputElement)) return;
		const file = target.files?.[0];
		target.value = '';
		if (!file || bimUploading || bimStreaming) return;
		bimStreamError = null;
		bimUploading = true;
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
						bimUploading = false;
						const message = 'message' in error ? error.message : String(error);
						bimStreamError = message;
						toast.error(message);
						return false;
					},
					onSuccess: () => {
						bimUploading = false;
						return true;
					}
				}),
				Effect.flatMap((stored) => (stored ? takeOff(projectId, file) : Effect.void))
			)
		);
	}

	function downloadCleanIfc() {
		if (!projectBimFile || !extractedModel || cleaningIfc) return;
		cleaningIfc = true;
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
						cleaningIfc = false;
						toast.error(err.message);
					},
					onSuccess: (rawIfc) => {
						cleaningIfc = false;
						const cleaned = cleanAndOrganizeIfcStep(rawIfc, snapExtracted, overrides);
						downloadTextFile(
							cleaned.ifcText,
							`${safeFilename(record.project_name, 'model')}_CLEAN.ifc`,
							'application/x-step;charset=utf-8'
						);
						toast.success(t('bim_bench.clean_ifc_downloaded'));
					}
				})
			)
		);
	}

	const lensOptions = $derived([
		{ value: 'classify' as const, label: t('bim_bench.lens_classify'), icon: 'lucide:shapes' },
		{ value: 'costing' as const, label: t('bim_bench.lens_costing'), icon: 'lucide:calculator' },
		{ value: 'tasks' as const, label: t('bim_bench.lens_tasks'), icon: 'lucide:list-checks' },
		{
			value: 'compliance' as const,
			label: t('bim_bench.lens_compliance'),
			icon: 'lucide:shield-check'
		},
		{
			value: 'sustainability' as const,
			label: t('bim_bench.lens_sustainability'),
			icon: 'lucide:leaf'
		}
	]);

	const unitOptions = $derived<readonly ComboboxOption<MatrixUnit>[]>(
		UNIT_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'unit' })
		}))
	);
	const basisOptions = $derived<readonly ComboboxOption<MatrixBasis>[]>(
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
						disabled={taskBindingBusy}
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
							disabled={unlockingEstimate}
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
					disabled={reclassifying}
					on_change={(nextId) => {
						if (nextId === currentItemId) return;
						applyManualReclassification({
							mapping: match?.mapping ?? null,
							archetypeId: match?.archetypeId ?? null,
							lineKey: match?.matchedLines[0]?.asset_key ?? null,
							expressId: element.expressId,
							storey: elementStoreyHint(element),
							previousMatrixCode: match?.matrixCode ?? null,
							previousClassification: match?.label ?? element.title,
							previousIfcClass: match?.ifcClass ?? element.subtitle ?? 'IFCBUILDINGELEMENTPROXY',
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
	{@const active = focus?.task === row.id}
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
			{cleaningIfc}
			onHighlight={highlightIn3d}
			onReclassify={({ target, nextItemId, ifcClass, service, continuity }) =>
				applyManualReclassification({
					mapping: target.mapping,
					archetypeId: target.archetype_id,
					lineKey: target.line_key,
					previousMatrixCode: target.matrix_code,
					previousClassification: target.label,
					previousIfcClass: target.ifc_class,
					nextItemId,
					...(ifcClass ? { ifcClass } : {}),
					...(service !== undefined ? { service } : {}),
					...(continuity ? { continuity } : {})
				})}
			onOpenNewItem={(target) =>
				openAddNewItemSheet(
					target
						? {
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
						row.id === focus?.task ? 'bg-accent/40 [&>td]:bg-accent' : undefined}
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

					<SegmentedToggle
						options={lensOptions}
						value={activeLens}
						onChange={(next) => {
							activeLens = next;
							if (next !== 'tasks' && focus?.task) {
								focusedRowKey = null;
								onFocusChange(null);
							}
						}}
						label={t('project.tab_bim')}
						control={{ id: 'construction:bim-lens', label: t('project.tab_bim') }}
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
	open={addItemOpen}
	on_open_change={(open) => {
		if (!open) {
			addItemOpen = false;
			addItemTarget = null;
		}
	}}
	title={t('bim_step.new_matrix_title')}
	memory="construction:bim-add-item"
>
	<Bound size="content" inset>
		<Stack gap="md">
			{#if addItemTarget}
				<Surface tone="subtle" padding="xs" radius="control">
					<span class="text-xs font-medium text-foreground">
						{t('bim_bench.assign_to_asset', { label: addItemTarget.label })}
					</span>
				</Surface>
			{/if}
			<Grid minimum="compact" gap="sm">
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.code')}</span>
					<Input
						bind:value={newCode}
						placeholder={t('models.item_matrix.fields.code')}
						aria-label={t('models.item_matrix.fields.code')}
						class="font-mono text-xs"
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.name')}</span>
					<Input
						bind:value={newName}
						aria-label={t('models.item_matrix.fields.name')}
						class="text-xs"
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.discipline')}</span>
					<Combobox
						options={disciplineOptions}
						value={newDiscipline}
						searchable={false}
						aria-label={t('models.item_matrix.fields.discipline')}
						on_change={(next) => {
							if (next) newDiscipline = next;
						}}
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.trade_specialty')}</span>
					<Combobox
						options={tradeOptions}
						value={newTrade}
						searchable={true}
						aria-label={t('models.item_matrix.fields.trade_specialty')}
						on_change={(next) => {
							if (next) newTrade = next;
						}}
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.unit')}</span>
					<Combobox
						options={unitOptions}
						value={newUnit}
						searchable={false}
						aria-label={t('models.item_matrix.fields.unit')}
						on_change={(next) => {
							if (next) {
								newUnit = next;
								newBasis = basisForUnit(next);
							}
						}}
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.quantity_basis')}</span>
					<Combobox
						options={basisOptions}
						value={newBasis}
						searchable={false}
						aria-label={t('models.item_matrix.fields.quantity_basis')}
						on_change={(next) => {
							if (next) newBasis = next;
						}}
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">
						{`${t('models.item_matrix.fields.unit_rate')} (${record.currency})`}
					</span>
					<Input
						bind:value={newRate}
						type="number"
						aria-label={t('models.item_matrix.fields.unit_rate')}
						class="text-right font-mono text-xs tabular-nums"
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.waste_factor_pct')}</span>
					<Input
						bind:value={newWaste}
						type="number"
						aria-label={t('models.item_matrix.fields.waste_factor_pct')}
						class="text-right font-mono text-xs tabular-nums"
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-overline">{t('models.item_matrix.fields.carbon_factor')}</span>
					<Input
						bind:value={newCarbon}
						type="number"
						aria-label={t('models.item_matrix.fields.carbon_factor')}
						class="text-right font-mono text-xs tabular-nums"
					/>
				</Stack>
			</Grid>

			<Cluster justify="end" gap="xs">
				<Button variant="ghost" onclick={() => (addItemOpen = false)}>
					{t('bim_step.cancel')}
				</Button>
				<Button
					variant="brand"
					disabled={creatingItem || !newCode.trim() || !newName.trim()}
					onclick={handleCreateAndAssignItem}
				>
					{#if creatingItem}
						<Spinner class="size-3.5" />
					{:else}
						<Icon name="lucide:plus" class="size-3.5" />
					{/if}
					{t('bim_step.create_matrix_item')}
				</Button>
			</Cluster>
		</Stack>
	</Bound>
</Sheet>
