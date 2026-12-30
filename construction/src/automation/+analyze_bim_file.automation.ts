import { Effect } from 'effect';
import {
	automation,
	type AutomationCtx,
	type FileRef,
	type Id,
	type QueryRow
} from '@norbital-ai/fuselage';
import { cap } from '../service/ai/+service.js';
import {
	applyRecalledMappingsToModel,
	buildCostEstimateWrite,
	buildProjectAnalysisWrite,
	collectUniqueSignatures,
	collectWarnedArchetypes,
	extractPriorSemanticFindings,
	filterRulesForCurrency,
	filterValidMatrixItems,
	partitionRecalledArchetypes,
	planAnalysisRun,
	resolveProjectCostWrite,
	selectProjectsToAnalyze,
	selectUnseenProposalAssets
} from '../service/bim_analysis/+service.js';
import {
	classifyWithSystem1,
	persistAssetMappings,
	proposeUnseenItems,
	recallAssetMappings
} from '../service/bim_classifier/io.js';
import { evaluateComplianceRules } from '../service/bim_compliance/+service.js';
import { evaluateSemanticComplianceRules } from '../service/bim_compliance/io.js';
import { resolveBimConfig } from '../service/bim_config/+service.js';
import { buildBimCostEstimateFromExtracted } from '../service/bim_pricing/+service.js';
import {
	parseExtractedBimModelJson,
	type BimComplianceReport,
	type BimConfig,
	type BimCostEstimateResult,
	type ExtractedBimModel,
	type MatrixItem,
	type SopRule
} from '../service/bim_schema/+service.js';
import { pickWorkspaceBimSettings } from '../service/bim_takeoff/+service.js';

type AnalysisCtx = Pick<
	AutomationCtx,
	| 'ai'
	| 'create'
	| 'files'
	| 'now'
	| 'progress'
	| 'query'
	| 'refuse'
	| 'today'
	| 'transaction'
	| 'update'
>;
type AnalysisProject = QueryRow<'projects', 'analysis'>;
type SummaryEstimate = QueryRow<'cost_estimates', 'summary'>;
type AnalysisMatrixRow = QueryRow<'item_matrix', 'analysis'>;

const decodeTakeoff = (text: string) => {
	const parsed = parseExtractedBimModelJson(text);
	return parsed !== null
		? Effect.succeed(parsed)
		: Effect.fail(new Error('Invalid BIM takeoff JSON.'));
};

const recordProjectFailure = (
	id: Id<'projects'>,
	reason: string,
	ctx: Pick<AutomationCtx, 'query' | 'update'>
) =>
	ctx.query.projects({ name: 'row', where: { id: { eq: id } }, limit: 1 }).pipe(
		Effect.flatMap((projects) => {
			const [row] = projects.rows;
			if (!row) return Effect.void;
			return ctx.update
				.projects([
					{
						target: { id, revision: row.revision },
						set: { bim_status: 'failed', bim_error: cap(reason, 500) }
					}
				])
				.pipe(
					Effect.flatMap((outcome) =>
						outcome.kind === 'committed'
							? Effect.void
							: Effect.logWarning(`recordFailure(${id}): projects.update returned ${outcome.kind}`)
					)
				);
		}),
		Effect.tapCause((cause) => Effect.logWarning(`recordFailure(${id}) failed`, cause)),
		Effect.ignore
	);

const loadAnalysisCatalogue = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query' | 'today'>
) {
	// the catalogue, rules and settings, read once a project waits for them; in one read each: a retried run skips the batches of a batched one
	const catalogue = yield* Effect.all(
		{
			bim_settings: ctx.query.bim_settings({ name: 'analysis', limit: 10 }),
			sop_rules: ctx.query.sop_rules({
				name: 'default',
				where: { active: { eq: true } }
			}),
			item_matrix: ctx.query.item_matrix({
				name: 'analysis',
				where: { active: { eq: true }, category: { eq: 'bim_asset' } }
			})
		},
		{ concurrency: 'unbounded' }
	);
	const config = resolveBimConfig(pickWorkspaceBimSettings(catalogue.bim_settings.rows));
	const activeSopRules: readonly SopRule[] = catalogue.sop_rules.rows;
	const matrix = filterValidMatrixItems(catalogue.item_matrix.rows, ctx.today);
	const itemIdByCode = new Map(catalogue.item_matrix.rows.map((r) => [r.code, r.id] as const));
	return {
		config,
		activeSopRules,
		matrix,
		itemIdByCode,
		catalogueRows: catalogue.item_matrix.rows
	};
});

const classifyProjectTakeoff = Effect.fnUntraced(function* (input: {
	readonly project: AnalysisProject;
	readonly takeoffId: string;
	readonly extractedRaw: ExtractedBimModel;
	readonly rules: readonly MatrixItem[];
	readonly directRules: readonly MatrixItem[];
	readonly currency: string;
	readonly itemIdByCode: ReadonlyMap<string, Id<'item_matrix'>>;
	readonly catalogueRows: readonly AnalysisMatrixRow[];
	readonly config: BimConfig;
	readonly runsPrepare: boolean;
	readonly ctx: AnalysisCtx;
	readonly failWith: <E>(
		reason: string,
		refusal: Effect.Effect<never, E>
	) => Effect.Effect<never, E>;
}) {
	const { project, extractedRaw, config, ctx } = input;
	const pictures = new Map<string, FileRef>(
		(project.bim_takeoff_views ?? []).map((ref) => [ref.id, ref] as const)
	);
	const signatures = collectUniqueSignatures(extractedRaw);
	const known = yield* recallAssetMappings(signatures, ctx);
	for (const m of known.values()) {
		if (m.picture && !pictures.has(m.picture.id)) pictures.set(m.picture.id, m.picture);
	}
	const extracted = applyRecalledMappingsToModel(extractedRaw, known);
	const { settled, fresh } = partitionRecalledArchetypes(extracted.archetypes, known, input.rules);

	const { decisions, unavailable } = yield* classifyWithSystem1(
		{ ...extracted, archetypes: fresh },
		pictures,
		input.directRules,
		input.currency,
		config,
		ctx,
		extracted.archetypes
	);
	if (unavailable !== null) {
		return yield* input.failWith(
			unavailable,
			ctx.refuse('errors.bim_ai_unavailable', { values: { reason: unavailable } })
		);
	}

	yield* persistAssetMappings({
		fresh,
		known,
		decisions,
		pictures,
		itemIdByCode: input.itemIdByCode,
		warnedArchetypes: collectWarnedArchetypes(extracted.buckets),
		config,
		idempotencyKey: `bim-memory:${project.id}:${input.takeoffId}:r${project.revision}`,
		ctx
	});

	if (input.runsPrepare && config.max_proposals > 0) {
		const unknown = selectUnseenProposalAssets(fresh, decisions);
		if (unknown.length > 0) {
			const recalledUnknown = yield* recallAssetMappings(
				unknown.flatMap((a) => (a.signature ? [a.signature] : [])),
				ctx
			);
			yield* proposeUnseenItems(
				unknown,
				pictures,
				recalledUnknown,
				input.catalogueRows,
				project.currency,
				config.max_proposals,
				ctx,
				`${project.id}:r${project.revision}`
			);
		}
	}

	return { extracted, signatures, pictures, allDecisions: { ...settled, ...decisions } };
});

const persistProjectAnalysis = Effect.fnUntraced(function* (input: {
	readonly project: AnalysisProject;
	readonly estimate: SummaryEstimate | undefined;
	readonly takeoffId: string;
	readonly extracted: ExtractedBimModel;
	readonly signatures: readonly string[];
	readonly result: BimCostEstimateResult;
	readonly compliance: BimComplianceReport;
	readonly canWriteCost: boolean;
	readonly contingencyPct: number | undefined;
	readonly ctx: AnalysisCtx;
	readonly failWith: <E>(
		reason: string,
		refusal: Effect.Effect<never, E>
	) => Effect.Effect<never, E>;
}) {
	const { project, estimate, result, compliance, ctx } = input;
	const projectWrite = buildProjectAnalysisWrite({
		projectId: project.id,
		revision: project.revision,
		extracted: input.extracted,
		signatures: input.signatures,
		compliance,
		takeoffId: input.takeoffId,
		canWriteCost: input.canWriteCost,
		now: ctx.now
	});

	if (!input.canWriteCost) {
		yield* ctx.progress({
			text: 'Saving proposed cleaned BIM, Item Matrix proposals & compliance lints',
			ratio: 0.95
		});
		const prepared = yield* ctx.update.projects([projectWrite], {
			key: `bim-prepare:${project.id}:${input.takeoffId}:r${project.revision}`
		});
		if (prepared.kind !== 'committed') {
			return yield* input.failWith(
				`Unable to save BIM analysis preparation (${prepared.kind}).`,
				ctx.refuse('errors.bim_estimate_write_failed')
			);
		}
		yield* ctx.progress({
			text: `Phase 1 complete: ${input.extracted.archetypes.length} unique BIM assets cleaned & linted (${compliance.score_pct}% compliance)`,
			ratio: 1
		});
		return undefined;
	}

	yield* ctx.progress({
		text: 'Generating the classification & BOQ costing matrix',
		ratio: 0.92
	});
	const estimateWrite = buildCostEstimateWrite({
		project,
		estimate,
		result,
		takeoffId: input.takeoffId,
		contingencyPct: input.contingencyPct,
		now: ctx.now
	});
	const committed = yield* ctx.transaction(
		[
			ctx.update.projects([projectWrite]),
			estimateWrite.kind === 'update'
				? ctx.update.cost_estimates([estimateWrite.payload])
				: ctx.create.cost_estimates([estimateWrite.payload])
		],
		{ key: `bim-estimate:${project.id}:${input.takeoffId}:r${project.revision}` }
	);
	if (committed.kind !== 'committed') {
		return yield* input.failWith(
			`Unable to save BIM cost estimate (${committed.kind}).`,
			ctx.refuse('errors.bim_estimate_write_failed')
		);
	}
	yield* ctx.progress({
		text: `Phase 2 complete: ${result.classified_asset_count}/${result.bim_asset_count} BIM elements classified & costed (${result.unmatched_asset_count} unmatched)`,
		ratio: 1
	});
	return committed.records.find((r) => r.model === 'cost_estimates')?.id ?? estimate?.id;
});

const analyzeSingleProject = Effect.fnUntraced(function* (input: {
	readonly project: AnalysisProject;
	readonly estimate: SummaryEstimate | undefined;
	readonly takeoff: FileRef;
	readonly canWriteCost: boolean;
	readonly runsPrepare: boolean;
	readonly contingencyPct: number | undefined;
	readonly catalogue: {
		readonly config: BimConfig;
		readonly activeSopRules: readonly SopRule[];
		readonly matrix: readonly MatrixItem[];
		readonly itemIdByCode: ReadonlyMap<string, Id<'item_matrix'>>;
		readonly catalogueRows: readonly AnalysisMatrixRow[];
	};
	readonly ctx: AnalysisCtx;
}) {
	const { project, estimate, takeoff, catalogue, ctx } = input;
	const failWith = <E>(reason: string, refusal: Effect.Effect<never, E>) =>
		recordProjectFailure(project.id, reason, ctx).pipe(Effect.andThen(refusal));

	yield* ctx.progress({
		text: `Reading the BIM takeoff of ${project.project_name}`,
		ratio: 0.08
	});
	const extractedRaw = yield* ctx.files.get(takeoff, { max: '16MiB' }).pipe(
		Effect.map((bytes) => new TextDecoder().decode(bytes)),
		Effect.flatMap(decodeTakeoff),
		Effect.catch(() =>
			failWith(
				'The stored BIM takeoff could not be read. Re-parse the IFC model.',
				ctx.refuse('errors.bim_takeoff_unreadable', {})
			)
		)
	);
	const { currency, rules, directRules } = filterRulesForCurrency(
		catalogue.matrix,
		project.currency
	);
	yield* ctx.progress({
		text: `${extractedRaw.total_asset_count} elements are ${extractedRaw.archetypes.length} unique assets across ${extractedRaw.storeys.length} storeys`,
		ratio: 0.15
	});

	const { extracted, signatures, pictures, allDecisions } = yield* classifyProjectTakeoff({
		project,
		takeoffId: takeoff.id,
		extractedRaw,
		rules,
		directRules,
		currency,
		itemIdByCode: catalogue.itemIdByCode,
		catalogueRows: catalogue.catalogueRows,
		config: catalogue.config,
		runsPrepare: input.runsPrepare,
		ctx,
		failWith
	});

	const result = buildBimCostEstimateFromExtracted({
		extracted,
		matrix: rules,
		currency: project.currency,
		ai_decisions: allDecisions,
		contingency_pct: input.contingencyPct ?? estimate?.contingency_pct ?? '5'
	});

	const semanticFindings =
		input.runsPrepare || !project.bim_compliance
			? yield* evaluateSemanticComplianceRules({
					extracted,
					rules: catalogue.activeSopRules,
					pictures,
					progress: ctx.progress,
					infer: (req) => ctx.ai.sys_2.infer(req)
				})
			: extractPriorSemanticFindings(project.bim_compliance, catalogue.activeSopRules);

	const compliance = evaluateComplianceRules({
		extracted,
		estimate: result,
		rules: catalogue.activeSopRules,
		semanticFindings,
		checkedAt: ctx.now
	});

	return yield* persistProjectAnalysis({
		project,
		estimate,
		takeoffId: takeoff.id,
		extracted,
		signatures,
		result,
		compliance,
		canWriteCost: input.canWriteCost,
		contingencyPct: input.contingencyPct,
		ctx,
		failWith
	});
});

const runAnalysisOnProject = Effect.fnUntraced(function* (input: {
	readonly project: AnalysisProject;
	readonly estimate: SummaryEstimate | undefined;
	readonly asked: Id<'projects'> | null;
	readonly isAutomaticTrigger: boolean;
	readonly writesCost: boolean;
	readonly runsPrepare: boolean;
	readonly contingencyPct: number | undefined;
	readonly catalogue: {
		readonly config: BimConfig;
		readonly activeSopRules: readonly SopRule[];
		readonly matrix: readonly MatrixItem[];
		readonly itemIdByCode: ReadonlyMap<string, Id<'item_matrix'>>;
		readonly catalogueRows: readonly AnalysisMatrixRow[];
	};
	readonly ctx: AnalysisCtx;
}) {
	const costAccess = resolveProjectCostWrite(input.writesCost, input.estimate?.status, input.asked);
	if (costAccess.kind === 'refuse_locked') {
		return yield* input.ctx.refuse('errors.bim_estimate_locked');
	}
	const takeoff = input.project.bim_takeoff;
	if (!takeoff) return undefined;
	return yield* analyzeSingleProject({
		project: input.project,
		estimate: input.estimate,
		takeoff,
		canWriteCost: costAccess.canWriteCost,
		runsPrepare: input.runsPrepare,
		contingencyPct: input.contingencyPct,
		catalogue: input.catalogue,
		ctx: input.ctx
	}).pipe(
		Effect.tapError((failure) =>
			input.isAutomaticTrigger && failure._tag !== 'Refusal'
				? recordProjectFailure(input.project.id, failure.message, input.ctx)
				: Effect.void
		)
	);
});

export default automation({
	description: 'automations.analyze_bim_file.description',
	on: [
		{
			model: 'projects',
			verbs: ['create', 'update'],
			changed: ['bim_takeoff'],
			where: { bim_takeoff: { is_null: false } }
		}
	],
	input: {
		project_id: { kind: 'ref', to: 'projects', optional: true },
		phase: { kind: 'enum', values: ['prepare', 'cost', 'all'], optional: true },
		contingency_pct: { kind: 'number', optional: true }
	},
	output: { kind: 'object', fields: { priced: { kind: 'ref', to: 'cost_estimates', many: true } } },
	policies: ['construction_automation'],
	starters: ['construction_delivery', 'construction_commercial', 'construction_admin'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		const plan = planAnalysisRun({
			projectId: input.project_id,
			phase: input.phase,
			trigger: ctx.trigger,
			starterPolicies: ctx.starter?.policies
		});
		if (plan.kind === 'empty') return { priced: [] };
		if (plan.kind === 'refuse_authority') return yield* ctx.refuse('errors.bim_cost_authority');

		const loaded = yield* Effect.all(
			{
				projects: ctx.query.projects({
					name: 'analysis',
					where: { id: { in: [...plan.ids] }, bim_takeoff: { is_null: false } },
					limit: plan.ids.length
				}),
				cost_estimates: ctx.query.cost_estimates({
					name: 'summary',
					where: { project_id: { in: [...plan.ids] } },
					limit: plan.ids.length
				})
			},
			{ concurrency: 'unbounded' }
		);
		const selection = selectProjectsToAnalyze(loaded.projects.rows, plan.asked);
		if (selection.kind === 'missing') return yield* ctx.refuse('errors.bim_takeoff_missing', {});
		if (selection.kind === 'empty') return { priced: [] };

		const catalogue = yield* loadAnalysisCatalogue(ctx);
		const priced: Id<'cost_estimates'>[] = [];
		for (const project of selection.projects) {
			const estimate = loaded.cost_estimates.rows.find((e) => e.project_id === project.id);
			const saved = yield* runAnalysisOnProject({
				project,
				estimate,
				asked: plan.asked,
				isAutomaticTrigger: plan.isAutomaticTrigger,
				writesCost: plan.writesCost,
				runsPrepare: plan.runsPrepare,
				contingencyPct: input.contingency_pct ?? undefined,
				catalogue,
				ctx
			});
			if (saved !== undefined) priced.push(saved);
		}
		return { priced };
	}
});
