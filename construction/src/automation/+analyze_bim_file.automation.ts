import { Effect, Schema } from 'effect';
import { automation, type FileRef, type Id } from '@norbital-ai/fuselage';
import { cap } from '../lib/ai.js';
import {
	classifyWithSystem1,
	persistAssetMappings,
	proposeUnseenItems,
	recallAssetMappings,
	RECALLED_LABEL
} from '../lib/bim/classifier.js';
import { evaluateComplianceRules, evaluateSemanticComplianceRules } from '../lib/bim/compliance.js';
import { resolveBimConfig } from '../lib/bim/config.js';
import { buildBimCostEstimateFromExtracted } from '../lib/bim/pricing.js';
import {
	ExtractedBimModelSchema,
	toMatrixItem,
	type ArchetypeDecision,
	type BimArchetype,
	type BimComplianceFinding,
	type ExtractedBimModel,
	type MatrixItem,
	type SopRule
} from '../lib/bim/schema.js';

const decodeTakeoff = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtractedBimModelSchema));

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
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		const asked = input.project_id ?? null;
		const isAutomaticTrigger = asked === null;
		const phase = input.phase ?? 'all';
		const ids: readonly Id<'projects'>[] = !isAutomaticTrigger
			? [asked]
			: ctx.trigger.kind === 'system' && ctx.trigger.cause === 'write'
				? ctx.trigger.changes.map(({ id }) => id)
				: [];
		if (ids.length === 0) return { priced: [] };
		const writesCost = phase === 'cost' || phase === 'all';
		if (
			writesCost &&
			ctx.trigger.kind === 'person' &&
			!ctx.starter?.policies.includes('construction_commercial')
		)
			return yield* ctx.refuse('errors.bim_cost_authority');

		const loaded = yield* Effect.all(
			{
				projects: ctx.query.projects({
					name: 'analysis',
					where: { id: { in: [...ids] }, bim_takeoff: { is_null: false } },
					limit: ids.length
				}),
				cost_estimates: ctx.query.cost_estimates({
					name: 'summary',
					where: { project_id: { in: [...ids] } },
					limit: ids.length
				})
			},
			{ concurrency: 'unbounded' }
		);
		if (asked !== null && loaded.projects.rows.length === 0)
			return yield* ctx.refuse('errors.bim_takeoff_missing', {});
		const work = loaded.projects.rows.filter((p) => asked !== null || p.bim_status === 'analyzing');
		if (work.length === 0) return { priced: [] };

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

		const config = resolveBimConfig(
			catalogue.bim_settings.rows.find((r) => r.code === 'default') ??
				catalogue.bim_settings.rows[0]
		);
		const activeSopRules: readonly SopRule[] = catalogue.sop_rules.rows;
		const semanticRuleByCode = new Map(
			activeSopRules.filter((r) => r.metric === 'semantic_check').map((r) => [r.code, r] as const)
		);
		const today = ctx.today;
		// a proposed item prices nothing until it is approved
		const matrix: MatrixItem[] = catalogue.item_matrix.rows
			.filter(
				(r) =>
					!r.$approval &&
					(r.validity == null ||
						(r.validity.from <= today && (r.validity.to == null || r.validity.to >= today)))
			)
			.flatMap((r) => {
				const item = toMatrixItem(r);
				return item ? [item] : [];
			});
		const itemIdByCode = new Map(catalogue.item_matrix.rows.map((r) => [r.code, r.id] as const));

		const recordFailure = (id: Id<'projects'>, reason: string) =>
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
									: Effect.logWarning(
											`recordFailure(${id}): projects.update returned ${outcome.kind}`
										)
							)
						);
				}),
				Effect.tapCause((cause) => Effect.logWarning(`recordFailure(${id}) failed`, cause)),
				Effect.ignore
			);
		const priced: Id<'cost_estimates'>[] = [];
		const runsPrepare = phase === 'prepare' || phase === 'all';

		for (const project of work) {
			const estimate = loaded.cost_estimates.rows.find((e) => e.project_id === project.id);
			const estimateLocked = estimate?.status === 'baselined';
			if (writesCost && estimateLocked && asked !== null) {
				return yield* ctx.refuse('errors.bim_estimate_locked');
			}
			const canWriteCost = writesCost && !estimateLocked;
			if (!project.bim_takeoff) continue;

			const takeoff = project.bim_takeoff;
			const failWith = <E>(reason: string, refusal: Effect.Effect<never, E>) =>
				recordFailure(project.id, reason).pipe(Effect.andThen(refusal));
			yield* Effect.gen(function* () {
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
				const currency = project.currency.trim().toUpperCase();
				const rules = matrix.filter((r) => r.currency.trim().toUpperCase() === currency);
				yield* ctx.progress({
					text: `${extractedRaw.total_asset_count} elements are ${extractedRaw.archetypes.length} unique assets across ${extractedRaw.storeys.length} storeys`,
					ratio: 0.15
				});
				const pictures = new Map<string, FileRef>(
					(project.bim_takeoff_views ?? []).map((ref) => [ref.id, ref] as const)
				);
				const signatures = [
					...new Set(extractedRaw.archetypes.flatMap((a) => (a.signature ? [a.signature] : [])))
				];

				const known = yield* recallAssetMappings(signatures, ctx);
				for (const m of known.values()) {
					if (m.picture && !pictures.has(m.picture.id)) pictures.set(m.picture.id, m.picture);
				}
				const extracted: ExtractedBimModel = {
					...extractedRaw,
					archetypes: extractedRaw.archetypes.map((a) => {
						const m = a.signature ? known.get(a.signature) : undefined;
						const visual = a.visual_file ?? m?.picture?.id;
						const base =
							visual !== undefined && a.visual_file === undefined
								? { ...a, visual_file: visual }
								: a;
						return m?.source === 'qs'
							? {
									...base,
									ifc_class: m.ifc_class || base.ifc_class,
									continuity: m.continuity,
									service: m.service ?? base.service ?? null
								}
							: base;
					})
				};

				const settled: Record<string, ArchetypeDecision> = {};
				const fresh: BimArchetype[] = [];
				for (const a of extracted.archetypes) {
					const m = a.signature ? known.get(a.signature) : undefined;
					const item = m?.item ?? null;
					if (m && item?.usable && rules.some((r) => r.code === item.code)) {
						settled[a.archetype_id] = {
							matrix_code: item.code,
							method:
								m.source === 'qs' ? 'override' : m.source === 'proposal' ? 'ai_sys2' : 'ai_sys1',
							confidence: 1,
							reason: `${RECALLED_LABEL[m.source]} → ${item.code}`
						};
					} else if (item?.pending) {
						settled[a.archetype_id] = {
							matrix_code: null,
							method: 'ai_sys2',
							confidence: 0,
							reason: `Item Matrix proposal ${item.code} awaiting commercial approval`
						};
					} else if (m?.source === 'qs' && item === null) {
						settled[a.archetype_id] = {
							matrix_code: null,
							method: 'override',
							confidence: 1,
							reason: 'Left unpriced by a QS'
						};
					} else {
						fresh.push(a);
					}
				}

				const { decisions, unavailable } = yield* classifyWithSystem1(
					{ ...extracted, archetypes: fresh },
					pictures,
					rules.filter((r) => r.quantity_basis !== 'derived'),
					currency,
					config,
					ctx,
					extracted.archetypes
				);
				if (unavailable !== null) {
					return yield* failWith(
						unavailable,
						ctx.refuse('errors.bim_ai_unavailable', { values: { reason: unavailable } })
					);
				}

				const warnedArchetypes = new Set(
					extracted.buckets.flatMap((b) => (b.quantity_warning ? [b.archetype_id] : []))
				);
				yield* persistAssetMappings({
					fresh,
					known,
					decisions,
					pictures,
					itemIdByCode,
					warnedArchetypes,
					config,
					idempotencyKey: `bim-memory:${project.id}:${takeoff.id}:r${project.revision}`,
					ctx
				});

				if (runsPrepare && config.max_proposals > 0) {
					const unknown = fresh.filter(
						(a) => a.signature !== undefined && decisions[a.archetype_id]?.matrix_code == null
					);
					if (unknown.length > 0) {
						yield* proposeUnseenItems(
							unknown,
							pictures,
							yield* recallAssetMappings(
								unknown.flatMap((a) => (a.signature ? [a.signature] : [])),
								ctx
							),
							catalogue.item_matrix.rows,
							project.currency,
							config.max_proposals,
							ctx,
							`${project.id}:r${project.revision}`
						);
					}
				}

				const result = buildBimCostEstimateFromExtracted({
					extracted,
					matrix: rules,
					currency: project.currency,
					ai_decisions: { ...settled, ...decisions },
					contingency_pct: input.contingency_pct ?? estimate?.contingency_pct ?? '5'
				});

				const priorSemanticFindings: readonly BimComplianceFinding[] =
					!runsPrepare && project.bim_compliance
						? project.bim_compliance.findings.flatMap((f) => {
								const rule = semanticRuleByCode.get(f.rule_code);
								if (!rule) return [];
								return [
									{
										rule_code: f.rule_code,
										rule_name: f.rule_name,
										authority: rule.authority,
										severity: rule.severity,
										status: f.status,
										actual: f.actual,
										expected: f.expected,
										affected_count: f.affected_count,
										clause_ref: f.clause_ref ?? null,
										remediation: f.remediation ?? null,
										...(f.sample_express_ids?.length
											? { sample_express_ids: [...f.sample_express_ids] }
											: {})
									} satisfies BimComplianceFinding
								];
							})
						: [];

				const semanticFindings =
					runsPrepare || !project.bim_compliance
						? yield* evaluateSemanticComplianceRules({
								extracted,
								rules: activeSopRules,
								pictures,
								progress: ctx.progress,
								infer: (req) => ctx.ai.sys_2.infer(req)
							})
						: priorSemanticFindings;

				const compliance = evaluateComplianceRules({
					extracted,
					estimate: result,
					rules: activeSopRules,
					semanticFindings,
					checkedAt: ctx.now
				});

				const projectWrite = {
					target: { id: project.id, revision: project.revision },
					set: {
						bim_summary: {
							schema: extracted.schema,
							asset_count: extracted.total_asset_count,
							storey_count: extracted.storeys.length,
							storeys: [...extracted.storeys],
							asset_signatures: signatures,
							...(extracted.cleanup
								? {
										upgraded_classes: extracted.cleanup.upgraded_classes,
										propagated_services: extracted.cleanup.propagated_services,
										multi_storey_splits: extracted.cleanup.multi_storey_splits,
										dropped_duplicates: extracted.cleanup.dropped_duplicates
									}
								: {}),
							analyzed_at: ctx.now
						},
						bim_compliance: {
							...compliance,
							findings: compliance.findings.map((f) => ({
								rule_code: f.rule_code,
								rule_name: f.rule_name,
								authority: f.authority,
								severity: f.severity,
								status: f.status,
								actual: f.actual,
								expected: f.expected,
								affected_count: f.affected_count,
								...(f.clause_ref ? { clause_ref: f.clause_ref } : {}),
								...(f.remediation ? { remediation: f.remediation } : {}),
								...(f.sample_express_ids?.length
									? { sample_express_ids: [...f.sample_express_ids] }
									: {})
							}))
						},
						bim_status: canWriteCost ? ('ready' as const) : ('awaiting_review' as const),
						bim_revision: takeoff.id,
						bim_error: null
					}
				};

				if (!canWriteCost) {
					yield* ctx.progress({
						text: 'Saving proposed cleaned BIM, Item Matrix proposals & compliance lints',
						ratio: 0.95
					});
					const prepared = yield* ctx.update.projects([projectWrite], {
						key: `bim-prepare:${project.id}:${takeoff.id}:r${project.revision}`
					});
					if (prepared.kind !== 'committed') {
						return yield* failWith(
							`Unable to save BIM analysis preparation (${prepared.kind}).`,
							ctx.refuse('errors.bim_estimate_write_failed')
						);
					}
					yield* ctx.progress({
						text: `Phase 1 complete: ${extracted.archetypes.length} unique BIM assets cleaned & linted (${compliance.score_pct}% compliance)`,
						ratio: 1
					});
					return;
				}

				yield* ctx.progress({
					text: 'Generating the classification & BOQ costing matrix',
					ratio: 0.92
				});
				const version = project.bim_version?.trim() ? ` (${project.bim_version.trim()})` : '';
				const lines = result.bim_assets.map((line) => ({
					...line,
					...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
				}));
				const committed = yield* ctx.transaction(
					[
						ctx.update.projects([projectWrite]),
						estimate
							? ctx.update.cost_estimates([
									{
										target: { id: estimate.id, revision: estimate.revision },
										set: {
											title: `${project.project_name}${version} — BIM Cost Estimate`,
											...(estimate.status === 'void' ? { status: 'draft' as const } : {}),
											bim_assets: lines,
											bim_revision: takeoff.id,
											analyzed_at: ctx.now
										}
									}
								])
							: ctx.create.cost_estimates([
									{
										project_id: project.id,
										title: `${project.project_name}${version} — BIM Cost Estimate`,
										currency: project.currency,
										bim_assets: lines,
										bim_revision: takeoff.id,
										contingency_pct: String(input.contingency_pct ?? 5),
										analyzed_at: ctx.now
									}
								])
					],
					{ key: `bim-estimate:${project.id}:${takeoff.id}:r${project.revision}` }
				);
				if (committed.kind !== 'committed') {
					return yield* failWith(
						`Unable to save BIM cost estimate (${committed.kind}).`,
						ctx.refuse('errors.bim_estimate_write_failed')
					);
				}
				const saved =
					committed.records.find((r) => r.model === 'cost_estimates')?.id ?? estimate?.id;
				if (saved !== undefined) priced.push(saved);

				yield* ctx.progress({
					text: `Phase 2 complete: ${result.classified_asset_count}/${result.bim_asset_count} BIM elements classified & costed (${result.unmatched_asset_count} unmatched)`,
					ratio: 1
				});
			}).pipe(
				Effect.tapError((failure) =>
					isAutomaticTrigger && failure._tag !== 'Refusal'
						? recordFailure(project.id, failure.message)
						: Effect.void
				)
			);
		}
		return { priced };
	}
});
