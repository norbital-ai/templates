<script lang="ts">
	import { new_id, type Id, type Row } from '@norbital-ai/fuselage';
	import { ReadFailed } from '@norbital-ai/fuselage/errors';
	import { everyPage, type ModelPageContext, type PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		download_blob,
		Icon,
		Popover,
		RunStatus,
		Spinner,
		Table,
		TabStrip,
		toast,
		use_act,
		type InsertOf
	} from '@norbital-ai/ui';
	import { use_debounce, watch } from '@norbital-ai/ui/behaviors';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Bound, Cluster, Inline, Split, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		cleanAndOrganizeIfcStep,
		type BimAssetOverride
	} from '../../../service/bim_organizer/+service.js';
	import { recomputeCostEstimateTotals } from '../../../service/bim_pricing/+service.js';
	import {
		recomputeEstimateAfterReclassify,
		suggestNewMatrixItemDefaults,
		type AssetMappingRef,
		type ReclassifyOverride
	} from '../../../service/bim_reclassify/+service.js';
	import {
		parseExtractedBimModelJson,
		toMatrixItem,
		type BimTakeoffLine,
		type ContinuityMode,
		type ExtractedBimModel,
		type MatrixItem,
		type SopRule
	} from '../../../service/bim_schema/+service.js';
	import { safeFilename } from './download.js';
	import { storeProjectTakeoff, takeoffProgressText } from '../../../lib/viewer/takeoff.js';
	import {
		fetchEffect,
		type IFCSelectedElement,
		type IFCViewerFocus,
		type IFCViewerMarkerGroup,
		type IFCViewerTask
	} from '../../../lib/viewer/types.js';
	import type { NewItemDraft } from './BimAddItemSheet.svelte';
	import BimClassifyLens from './BimClassifyLens.svelte';
	import BimComplianceLens from './BimComplianceLens.svelte';
	import BimCostingLens from './BimCostingLens.svelte';
	import BimSustainabilityLens from './BimSustainabilityLens.svelte';
	import BimTapActionCard, { type TappedReclassifyTarget } from './BimTapActionCard.svelte';
	import BimWorkbenchEmpty from './BimWorkbenchEmpty.svelte';

	type WorkbenchLens = 'classify' | 'costing' | 'tasks' | 'compliance' | 'sustainability';
	type BimViewerFocus =
		| (IFCViewerFocus & { readonly kind: 'highlight' })
		| (IFCViewerFocus & { readonly kind: 'task'; readonly task: Id<'tasks'> });

	type ReclassifyTarget =
		| TappedReclassifyTarget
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

	type AddItemSheetState =
		| { readonly status: 'closed' }
		| {
				readonly status: 'editing';
				readonly target: ReclassifyTarget | null;
				readonly draft: NewItemDraft;
		  };

	type FiguresDraft = {
		readonly estimate: Id<'cost_estimates'>;
		readonly lines: readonly BimTakeoffLine[];
		readonly contingency: string;
	};
	type Figures =
		| { readonly kind: 'clean' }
		| ({ readonly kind: 'editing' } & FiguresDraft)
		| ({ readonly kind: 'submitted' } & FiguresDraft);

	type PipelineState =
		| { readonly status: 'idle'; readonly notice?: string }
		| { readonly status: 'uploading' }
		| { readonly status: 'streaming'; readonly notice: string | null }
		| {
				readonly status: 'running';
				readonly run: { readonly id: string };
				readonly baselineAt: string | null;
		  }
		| { readonly status: 'failed'; readonly error: string };

	const decodeTakeoff = (text: string) => {
		const parsed = parseExtractedBimModelJson(text);
		return parsed !== null
			? Effect.succeed(parsed)
			: Effect.fail(new Error('Invalid BIM takeoff JSON.'));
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
		ctx: ModelPageContext<'projects'>;
		record: Row<'projects'>;
		today: string;
		focus: BimViewerFocus | null;
		onFocusChange: (next: BimViewerFocus | null) => void;
		onCreateTask: (values: Partial<InsertOf<'tasks'>>) => void;
		onCreateSustainabilityLog: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);

	const uploadBimCtx = $derived(
		ctx.with({
			query: {
				bim_settings: 'default',
				asset_mappings: 'memory',
				projects: 'row',
				tasks: 'elements'
			},
			update: {
				projects: ['bim_file', 'bim_takeoff', 'bim_takeoff_views'],
				tasks: ['bim_express_ids']
			}
		})
	);
	const takeoffCtx = $derived(
		ctx.with({
			query: {
				bim_settings: 'default',
				asset_mappings: 'memory',
				projects: 'row',
				tasks: 'elements'
			},
			update: {
				projects: ['bim_takeoff', 'bim_takeoff_views'],
				tasks: ['bim_express_ids']
			}
		})
	);
	const editCostingCtx = $derived(
		ctx.with({ update: { cost_estimates: ['bim_assets', 'contingency_pct', 'status'] } })
	);
	const editMappingCtx = $derived(ctx.with({ update: ['asset_mappings'] }));
	const createItemCtx = $derived(ctx.with({ create: ['item_matrix'] }));
	const commercialEditCtx = $derived(
		ctx.with({
			create: ['item_matrix'],
			update: {
				asset_mappings: ['item_id', 'ifc_class', 'continuity', 'service'],
				cost_estimates: ['bim_assets', 'contingency_pct', 'status']
			}
		})
	);
	const editTaskCtx = $derived(
		ctx.with({ update: { tasks: ['bim_express_ids', 'bim_global_ids'] } })
	);
	const createTaskCtx = $derived(ctx.with({ create: ['tasks'] }));
	const analyzeCtx = $derived(ctx.with({ run: ['analyze_bim_file'] }));
	const priceCtx = $derived(ctx.for('construction_commercial', 'construction_admin'));

	const canUpdateProject = $derived(uploadBimCtx !== null);
	const canEditCosting = $derived(editCostingCtx !== null);
	const canEditMapping = $derived(editMappingCtx !== null);
	const canCreateItem = $derived(createItemCtx !== null);
	const canEditTask = $derived(editTaskCtx !== null);
	const canCreateTask = $derived(createTaskCtx !== null);
	const canRunAnalyze = $derived(analyzeCtx !== null);
	const canPrice = $derived(priceCtx !== null);

	const estimateQuery = $derived(
		ctx.query.cost_estimates({
			name: 'row',
			where: { project_id: { eq: record.id } },
			limit: 1
		})
	);

	const bimTasksQuery = $derived(
		everyPage((after) =>
			ctx.query.tasks({
				name: 'elements',
				where: { project_id: { eq: record.id }, kind: { eq: 'bim' } },
				order_by: { task_code: 'asc' },
				limit: 500,
				after
			})
		)
	);

	const settingsQuery = $derived(ctx.query.bim_settings({ name: 'default', limit: 10 }));
	const rulesQuery = $derived(
		ctx.query.sop_rules({ name: 'checks', where: { active: { eq: true } }, limit: 200 })
	);
	const matrixQuery = $derived(
		everyPage((after) =>
			ctx.query.item_matrix({
				name: 'default',
				where: { active: { eq: true }, category: { eq: 'bim_asset' } },
				limit: 500,
				after,
				omit: ['carbon_stage', 'epd_reference', 'recycled_content_pct', 'rate_basis', 'validity']
			})
		)
	);

	const singleEstimate = $derived(estimateQuery.current?.rows[0] ?? null);
	const activeEstimate = $derived(
		singleEstimate &&
			singleEstimate.status !== 'void' &&
			(record.bim_revision == null ||
				singleEstimate.bim_revision == null ||
				singleEstimate.bim_revision === record.bim_revision)
			? singleEstimate
			: null
	);
	const projectSignatures = $derived<readonly string[]>(record.bim_summary?.asset_signatures ?? []);

	const mappingsQuery = $derived(
		projectSignatures.length > 0
			? everyPage((after) =>
					ctx.query.asset_mappings({
						name: 'default',
						where: { signature: { in: [...projectSignatures] } },
						order_by: { label: 'asc' },
						limit: 500,
						after,
						omit: ['note', 'item_id.trade_specialty']
					})
				)
			: null
	);
	const readError = $derived(
		bimTasksQuery.error ?? matrixQuery.error ?? mappingsQuery?.error ?? null
	);

	const mappings = $derived<readonly AssetMappingRef[]>(mappingsQuery?.current ?? []);

	const matrixRows = $derived(matrixQuery.current ?? []);
	const matrixById = $derived(new Map(matrixRows.map((r) => [r.id, r] as const)));
	const matrixByCode = $derived(new Map(matrixRows.map((r) => [r.code, r] as const)));
	const matrixIdByCode = $derived(new Map(matrixRows.map((r) => [r.code, r.id] as const)));
	// a proposed item prices nothing until it is approved; its code is taken
	const matrixItems = $derived<readonly MatrixItem[]>(
		matrixRows.flatMap((r) => {
			const item = r.$approval ? null : toMatrixItem(r);
			return item ? [item] : [];
		})
	);
	const ruleByCode = $derived(
		new Map<string, Pick<SopRule, 'metric' | 'threshold_num' | 'ifc_classes'>>(
			(rulesQuery.current?.rows ?? []).map((r) => [r.code, r] as const)
		)
	);
	const viewerExcludeClasses = $derived.by(() => {
		const rows = settingsQuery.current?.rows ?? [];
		return (rows.find((r) => r.code === 'default') ?? rows[0])?.exclude_ifc_classes ?? undefined;
	});

	type TakeoffRef = NonNullable<Row<'projects'>['bim_takeoff']>;

	const takeoffLoader = async_action((takeoffRef: TakeoffRef) =>
		fetchEffect(ctx.file_url(takeoffRef), 'fetch-bim-takeoff').pipe(
			Effect.flatMap((res) =>
				res.ok
					? Effect.tryPromise({
							try: () => res.text(),
							catch: (cause) => new Error(String(cause))
						})
					: Effect.fail(new Error(t('errors.bim_takeoff_fetch_failed', { status: res.status })))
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

	let activeLens = $state<WorkbenchLens>('classify');
	let classifyFilter = $state<'all' | 'unmatched' | 'proposals'>('all');
	let focusedRowKey = $state<string | null>(null);
	let pipeline = $state<PipelineState>({ status: 'idle' });
	const bimWriter = use_act(ctx);
	const analyzer = use_act(ctx);
	const takeoffWriter = use_act(ctx);
	const estimateSync = use_act(ctx);
	const ifcCleaner = async_action(
		(input: {
			readonly url: string;
			readonly extracted: ExtractedBimModel;
			readonly overrides: ReadonlyMap<string, BimAssetOverride>;
			readonly name: string;
		}) =>
			fetchEffect(input.url, 'fetch-ifc-for-clean').pipe(
				Effect.flatMap((res) =>
					res.ok
						? Effect.tryPromise({
								try: () => res.text(),
								catch: (cause) => new Error(String(cause))
							})
						: Effect.fail(new Error(t('errors.bim_ifc_fetch_failed', { status: res.status })))
				),
				Effect.flatMap((rawIfc) => {
					const cleaned = cleanAndOrganizeIfcStep(rawIfc, input.extracted, input.overrides);
					return cleaned.ok
						? Effect.succeed(cleaned.ifcText)
						: Effect.fail(new Error(cleaned.error));
				}),
				Effect.match({
					onFailure: (error) => toast.error(error.message),
					onSuccess: (ifcText) => {
						download_blob(ifcText, { name: input.name, mime: 'application/x-step;charset=utf-8' });
						toast.success(t('bim_bench.clean_ifc_downloaded'));
					}
				})
			)
	);
	const cleaningIfc = $derived(ifcCleaner.phase.status === 'running');
	const catalogRead = $derived(
		matrixQuery.current !== undefined &&
			(mappingsQuery === null || mappingsQuery.current !== undefined)
	);
	const bimBusy = $derived(bimWriter.pending || cleaningIfc || !catalogRead);
	let bimUploadInput = $state<HTMLInputElement | null>(null);

	watch(
		() =>
			pipeline.status === 'running' &&
			((record.bim_summary?.analyzed_at ?? null) !== pipeline.baselineAt ||
				record.bim_status === 'failed'),
		(finished) => {
			if (finished) pipeline = { status: 'idle' };
		}
	);

	let addItemSheet = $state<AddItemSheetState>({ status: 'closed' });
	function patchAddItemDraft(patch: Partial<NewItemDraft>) {
		if (addItemSheet.status !== 'editing') return;
		addItemSheet = { ...addItemSheet, draft: { ...addItemSheet.draft, ...patch } };
	}
	const numText = (raw: string | number | null | undefined, fallback = '0'): string => {
		const s = String(raw ?? '').trim();
		return s.length > 0 ? s : fallback;
	};

	const figuresSaver = use_act(ctx);
	let figures = $state.raw<Figures>({ kind: 'clean' });

	const projectBimFile = $derived(record.bim_file ?? null);
	const activeIfcSrc = $derived(projectBimFile ? ctx.file_url(projectBimFile) : '');
	const viewer = $derived(projectBimFile ? import('../../../lib/viewer/IfcViewer.svelte') : null);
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
		pipeline.status === 'failed'
			? pipeline.error
			: record.bim_status === 'failed'
				? (record.bim_error ?? null)
				: null
	);
	const isRunning = $derived(
		pipeline.status === 'streaming' ||
			analyzer.pending ||
			(pipeline.status === 'running' &&
				record.bim_status !== 'failed' &&
				(record.bim_summary?.analyzed_at ?? null) === pipeline.baselineAt) ||
			record.bim_status === 'analyzing'
	);

	const editedFigures = $derived(
		figures.kind !== 'clean' && singleEstimate !== null && figures.estimate === singleEstimate.id
			? figures
			: null
	);
	const liveLines = $derived(editedFigures?.lines ?? activeEstimate?.bim_assets ?? []);
	const liveContingency = $derived(
		editedFigures?.contingency ?? String(activeEstimate?.contingency_pct ?? '5')
	);
	const figuresDirty = $derived(editedFigures !== null);
	const liveTotals = $derived(
		figuresDirty
			? recomputeCostEstimateTotals({ bim_assets: liveLines, contingency_pct: liveContingency })
			: null
	);

	function updateDraftLines(next: readonly BimTakeoffLine[]) {
		if (!singleEstimate || costingLocked) return;
		figures = {
			kind: 'editing',
			estimate: singleEstimate.id,
			lines: next,
			contingency: liveContingency
		};
	}
	function updateDraftContingency(next: string) {
		if (!singleEstimate || costingLocked) return;
		figures = { kind: 'editing', estimate: singleEstimate.id, lines: liveLines, contingency: next };
	}

	const saveFigures = use_debounce(
		(edited: Extract<Figures, { kind: 'editing' }>, revision: number) => {
			if (figuresSaver.pending || editCostingCtx === null) return;
			const submitted: Figures = { ...edited, kind: 'submitted' };
			figures = submitted;
			figuresSaver.run(
				editCostingCtx.update.cost_estimates([
					{
						target: { id: edited.estimate, revision },
						set: { bim_assets: [...edited.lines], contingency_pct: edited.contingency }
					}
				]),
				{
					then: () => {
						if (figures === submitted) figures = { kind: 'clean' };
					}
				}
			);
		},
		450
	);

	watch(
		() =>
			figures.kind === 'editing' &&
			singleEstimate !== null &&
			figures.estimate === singleEstimate.id &&
			!costingLocked &&
			!figuresSaver.pending
				? { edited: figures, revision: singleEstimate.revision }
				: null,
		(pending) => {
			if (pending === null) return;
			saveFigures(pending.edited, pending.revision);
			return () => saveFigures.cancel();
		}
	);

	const rawBimTasks = $derived(bimTasksQuery.current ?? []);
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
		if (!task || !editTaskCtx || bimBusy) return;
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
		bimWriter.run(
			editTaskCtx.update.tasks([
				{
					target: { id: task.id, revision: task.revision },
					set: {
						bim_express_ids: nextIds.length > 0 ? nextIds : null,
						bim_global_ids: nextGids.length > 0 ? nextGids : null
					}
				}
			]),
			{
				then: () =>
					onFocusChange({
						kind: 'task',
						task: task.id,
						label: `${task.task_code} · ${task.title}`,
						expressIds: nextIds
					})
			}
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
		if (!singleEstimate || !editCostingCtx || bimBusy || !costingLocked) return;
		bimWriter.run(
			editCostingCtx.update.cost_estimates([
				{
					target: { id: singleEstimate.id, revision: singleEstimate.revision },
					set: { status: 'draft' as const }
				}
			])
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
		if (bimBusy) return;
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

		const editCtx = commercialEditCtx;
		if (editCtx === null || (mappingWrite.length === 0 && estimateWrite.length === 0)) {
			if (costingLocked) toast.error(t('bim_costing.locked_hint'));
			return;
		}

		bimWriter.run(
			editCtx.transaction([
				...(mappingWrite.length > 0 ? [editCtx.update.asset_mappings(mappingWrite)] : []),
				...(estimateWrite.length > 0 ? [editCtx.update.cost_estimates(estimateWrite)] : [])
			]),
			{
				saved: nextItem
					? t('bim_bench.reclassified_toast', { code: nextItem.code })
					: t('bim_bench.unassigned_toast'),
				then: () => {
					figures = { kind: 'clean' };
				}
			}
		);
	}

	function syncEstimateAfterProposal() {
		if (!singleEstimate || costingLocked || !priceCtx || !analyzeCtx || !record.bim_takeoff) return;
		estimateSync.run(analyzeCtx.run('analyze_bim_file', { project_id: record.id, phase: 'cost' }));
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
		const editCtx = commercialEditCtx;
		if (!editCtx || !code || !name) return;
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

		bimWriter.run(
			editCtx.transaction([
				editCtx.create.item_matrix([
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
				]),
				...(target?.mapping && canEditMapping && target.mapping.$approval == null
					? [
							editCtx.update.asset_mappings([
								{
									target: { id: target.mapping.id, revision: target.mapping.revision },
									set: { item_id: newItemId }
								}
							])
						]
					: []),
				...(nextLines && singleEstimate && canEditCosting && !costingLocked
					? [
							editCtx.update.cost_estimates([
								{
									target: { id: singleEstimate.id, revision: singleEstimate.revision },
									set: { bim_assets: nextLines }
								}
							])
						]
					: [])
			]),
			{
				saved: t('bim_step.item_created', { code }),
				then: () => {
					addItemSheet = { status: 'closed' };
					figures = { kind: 'clean' };
				}
			}
		);
	}

	function startAnalyzeRun(phase: 'all' | 'prepare' | 'cost' = 'all') {
		if (takeoffWriter.pending || analyzer.pending || !projectBimFile) return;
		if (record.bim_takeoff == null) {
			if (!takeoffCtx) return;
			runTakeoff(takeOff(takeoffCtx, record.id, ctx.file_url(projectBimFile)));
			return;
		}
		if (!analyzeCtx) return;
		const baselineAt = record.bim_summary?.analyzed_at ?? null;
		analyzer.run(
			analyzeCtx.run('analyze_bim_file', {
				project_id: record.id,
				phase: canPrice || phase === 'prepare' ? phase : 'prepare'
			}),
			{
				then: (res) => {
					pipeline = { status: 'running', run: { id: res.output.id }, baselineAt };
				}
			}
		);
	}

	const takeOff = (
		writeCtx: NonNullable<typeof takeoffCtx>,
		projectId: Id<'projects'>,
		source: File | string
	) =>
		Effect.suspend(() => {
			pipeline = { status: 'streaming', notice: null };
			return storeProjectTakeoff(writeCtx, projectId, source, (progress) => {
				pipeline = { status: 'streaming', notice: takeoffProgressText(t, progress) };
			});
		}).pipe(
			Effect.catchTag('BimStreamError', (error) =>
				Effect.fail(new ReadFailed({ code: 'bim_takeoff', message: error.message }))
			)
		);

	type Takeoff = ReturnType<typeof takeOff>;
	function runTakeoff(
		chain: Effect.Effect<
			Effect.Success<Takeoff> | { readonly kind: 'pending_approval' | 'running' },
			Effect.Error<Takeoff>
		>
	) {
		takeoffWriter.run(chain, {
			then: (done) => {
				pipeline =
					'kind' in done
						? { status: 'idle' }
						: {
								status: 'idle',
								notice: t('bim_costing.streaming_done', {
									assets: done.extracted.total_asset_count,
									archetypes: done.extracted.archetypes.length,
									visuals: done.visualCapturedCount,
									duplicates: done.duplicates,
									ms: done.durationMs
								})
							};
			},
			catch: (error) => {
				pipeline = { status: 'failed', error: error.message };
			}
		});
	}

	function handleUploadProjectBim(event: Event) {
		const target = event.currentTarget;
		if (!(target instanceof HTMLInputElement)) return;
		const file = target.files?.[0];
		target.value = '';
		const uploadCtx = uploadBimCtx;
		if (!file || !uploadCtx || takeoffWriter.pending) return;
		pipeline = { status: 'uploading' };
		const projectId = record.id;
		const revision = record.revision;
		runTakeoff(
			Effect.gen(function* () {
				const bim_file = yield* uploadCtx.upload(file, 'projects.bim_file');
				const stored = yield* uploadCtx.update.projects([
					{ target: { id: projectId, revision }, set: { bim_file } }
				]);

				return stored.kind === 'committed' ? yield* takeOff(uploadCtx, projectId, file) : stored;
			})
		);
	}

	function downloadCleanIfc() {
		if (!projectBimFile || !extractedModel || bimBusy) return;
		ifcCleaner.run({
			url: ctx.file_url(projectBimFile),
			extracted: extractedModel,
			overrides: new Map<string, BimAssetOverride>(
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
			),
			name: `${safeFilename(record.project_name, 'model')}_CLEAN.ifc`
		});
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
	<BimTapActionCard
		{ctx}
		{element}
		{activeLens}
		{focusedTask}
		{extractedModel}
		{liveLines}
		{mappings}
		{matrixIdByCode}
		{canEditTask}
		{canCreateTask}
		{canCreateItem}
		{canEditMapping}
		{canEditCosting}
		{costingLocked}
		{bimBusy}
		onToggleElementOnTask={toggleElementOnFocusedTask}
		onCreateTaskFromBim={createTaskFromBim}
		onHighlightIn3d={highlightIn3d}
		onOpenAddNewItem={openAddNewItemSheet}
		onUnlockEstimate={unlockBaselinedEstimate}
		onReclassify={(target, nextItemId) => applyManualReclassification({ target, nextItemId })}
	/>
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
					onOpenTask={(taskId) => ctx.open('tasks', taskId)}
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
			aria-label={t('bim.open_task')}
			hint={t('bim.open_task')}
			onclick={(e) => {
				e.stopPropagation();
				ctx.open('tasks', row.id);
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
			onProposalDecided={syncEstimateAfterProposal}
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
						<div class="min-w-0">
							<Inline gap="xs" align="center">
								<Icon name="lucide:mouse-pointer-click" class="size-3.5 shrink-0 text-primary" />
								<span class="min-w-0 truncate text-xs text-foreground">
									{t('bim_bench.binding_compact', {
										code: focusedTask.task_code,
										count: focusedTask.bim_express_ids?.length ?? 0
									})}
								</span>
							</Inline>
						</div>
						<Button
							variant="ghost"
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
	<BimWorkbenchEmpty
		{ctx}
		{projectBimFile}
		bimVersion={record.bim_version ?? null}
		{canUpdateProject}
		{canRunAnalyze}
		{bimUploading}
		{isRunning}
		{bimStreamNotice}
		{activeRun}
		{runError}
		onUploadClick={() => bimUploadInput?.click()}
		onStartAnalyze={() => startAnalyzeRun('all')}
	/>
{:else}
	<Bound size="fill" inset>
		<Stack gap="sm" size="fill">
			<Surface tone="subtle" padding="xs" radius="control">
				<Cluster align="center" justify="between" gap="xs">
					<div class="min-w-0">
						<Inline gap="xs" align="center">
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
									disabled={bimUploading || bimStreaming}
									aria-label={t('component.replace_ifc_model')}
									hint={t('component.replace_ifc_model')}
									onclick={() => bimUploadInput?.click()}
								>
									{#if bimUploading}
										<Spinner class="size-3.5" />
									{:else}
										<Icon name="lucide:upload" class="size-3.5" />
									{/if}
								</Button>
							{/if}
							<span class="inline-flex size-8 shrink-0 pointer-coarse:size-9" aria-live="polite">
								{#if isRunning || runError || readError || takeoffError}
									{@const status = isRunning
										? (bimStreamNotice ?? t('bim_workflow.step1_running_title'))
										: (runError ??
											readError?.message ??
											takeoffError ??
											t('bim_workflow.step1_failed_title'))}
									<Popover.Root>
										<Popover.Trigger
											class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent"
											aria-label={status}
											title={status}
										>
											{#if isRunning}<Spinner class="size-4" />{:else}<Icon
													name="lucide:triangle-alert"
													class="size-4 text-destructive"
												/>{/if}
										</Popover.Trigger>
										<Popover.Content align="start" max_width={400} class="wrap-anywhere">
											<Stack gap="sm">
												{#if isRunning}
													<Surface tone="subtle" padding="xs" radius="control">
														<Inline gap="sm" align="center" aria-live="polite">
															<Spinner class="size-3.5 shrink-0" />
															<span class="min-w-0 text-xs text-muted-foreground">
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

												{#if readError}
													<Alert.Root variant="destructive">
														<Alert.Description>{readError.message}</Alert.Description>
													</Alert.Root>
												{/if}

												{#if takeoffError}
													<Alert.Root variant="destructive">
														<Inline align="center" justify="between" gap="sm">
															<Alert.Description>{takeoffError}</Alert.Description>
															{#if record.bim_takeoff}
																{@const takeoffRef = record.bim_takeoff}
																<Button variant="outline" onclick={() => loadTakeoff(takeoffRef)}>
																	<Icon name="lucide:refresh-cw" class="size-3.5" />
																	{t('bim_workflow.retry_step1')}
																</Button>
															{/if}
														</Inline>
													</Alert.Root>
												{/if}
											</Stack>
										</Popover.Content>
									</Popover.Root>
								{/if}
							</span>
						</Inline>
					</div>

					<TabStrip
						level={2}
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

{#if addItemSheet.status === 'editing'}
	{#await import('./BimAddItemSheet.svelte') then mod}
		<mod.default
			{ctx}
			open={true}
			currency={record.currency}
			targetLabel={addItemSheet.target?.label ?? null}
			draft={addItemSheet.draft}
			submitting={bimWriter.pending}
			onPatchDraft={patchAddItemDraft}
			onSubmit={handleCreateAndAssignItem}
			onClose={() => (addItemSheet = { status: 'closed' })}
		/>
	{/await}
{/if}
