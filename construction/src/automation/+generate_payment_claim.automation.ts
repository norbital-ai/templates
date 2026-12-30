import { Effect } from 'effect';
import { automation, type CreateInput, type QueryRow } from '@norbital-ai/fuselage';
import { addDecimal, cmpDecimal, formatDecimalPlain } from '@norbital-ai/fuselage/pure';
import {
	certifiedNetOfTax,
	computeLeafTaskProgress,
	computeProjectCommercial
} from '../service/commercial_analytics/+service.js';
import { toDecimal } from '../service/decimal/+service.js';

const IN_FORCE = ['active', 'completed'] as const;
const CLAIMED = ['progress_claim', 'invoice'] as const;

export default automation({
	description: 'automations.generate_payment_claim.description',
	mode: 'call',
	input: {
		project_id: { kind: 'ref', to: 'projects' },
		contract_id: { kind: 'ref', to: 'contracts', optional: true },
		issue_date: { kind: 'date', optional: true },
		description: { kind: 'text', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			document_id: { kind: 'ref', to: 'commercial_documents' },
			document_number: { kind: 'text' },
			currency: { kind: 'currency' },
			gross_work_done: { kind: 'text' },
			upstream_variations: { kind: 'text' },
			retention_held: { kind: 'text' },
			previous_certified: { kind: 'text' },
			net_claimable: { kind: 'text' }
		}
	},
	policies: ['construction_automation'],
	starters: ['construction_commercial', 'construction_admin'],
	run: function* (input, ctx) {
		const project_id = { eq: input.project_id };
		const claimed = {
			project_id,
			direction: { eq: 'inflow' as const },
			doc_type: { in: [...CLAIMED] },
			...(input.contract_id ? { contract_id: { eq: input.contract_id } } : {})
		};
		// scanned first: a batched read clears what the claim's write is guarded by, so the figures it bills are read after it
		const wbsTasks: QueryRow<'tasks', 'progress'>[] = [];
		yield* ctx.query.tasks(
			{
				name: 'progress',
				where: { project_id, status: { ne: 'cancelled' }, wbs_path: { is_null: false } },
				limit: 500
			},
			function* (rows) {
				wbsTasks.push(...rows);
			}
		);
		const [data, terms] = yield* Effect.all(
			[
				Effect.all(
					{
						projects: ctx.query.projects({
							name: 'directory',
							where: { id: project_id },
							limit: 1
						}),
						contracts: ctx.query.contracts({
							name: 'default',
							where: {
								project_id,
								status: { in: [...IN_FORCE] },
								...(input.contract_id
									? {
											or: [
												{ id: { eq: input.contract_id } },
												{ parent_contract_id: { eq: input.contract_id } }
											]
										}
									: {})
							},
							aggregate: { by: ['direction', 'contract_type'], sum: ['contract_value'] }
						}),
						tasks: ctx.query.tasks({
							name: 'default',
							where: { project_id, status: { ne: 'cancelled' }, wbs_path: { is_null: true } },
							aggregate: { count: true, sum: ['progress_pct'] }
						}),
						commercial_documents: ctx.query.commercial_documents({
							name: 'default',
							where: { ...claimed, status: { in: ['issued', 'verified', 'certified', 'paid'] } },
							aggregate: { by: ['status', 'tax_rate'], sum: ['subtotal', 'certified_amount'] }
						})
					},
					{ concurrency: 'unbounded' }
				),
				Effect.all(
					{
						contracts: ctx.query.contracts({
							name: 'register',
							where: {
								project_id,
								direction: { eq: 'upstream' },
								contract_type: { ne: 'variation_order' },
								status: { in: [...IN_FORCE] },
								...(input.contract_id ? { id: { eq: input.contract_id } } : {})
							},
							order_by: { created_at: 'asc' }
						}),
						commercial_documents: ctx.query.commercial_documents({
							name: 'default',
							where: {
								...claimed,
								status: { in: ['certified', 'paid'] },
								certified_amount: { is_null: true }
							},
							aggregate: { sum: ['subtotal'] }
						})
					},
					{ concurrency: 'unbounded' }
				)
			],
			{ concurrency: 'unbounded' }
		);

		const project = data.projects.rows[0];
		if (project === undefined) return yield* ctx.refuse('errors.project_not_found');

		const upstreamContracts = terms.contracts.rows;
		if (upstreamContracts.length === 0)
			return yield* ctx.refuse('errors.claim_needs_main_contract');
		if (upstreamContracts.length > 1) {
			const [first, ...rest] = upstreamContracts;
			const diverging = rest.some(
				(c) =>
					cmpDecimal(toDecimal(c.retention_rate), toDecimal(first?.retention_rate)) !== 0 ||
					cmpDecimal(toDecimal(c.retention_cap_rate), toDecimal(first?.retention_cap_rate)) !== 0 ||
					cmpDecimal(toDecimal(c.tax_rate), toDecimal(first?.tax_rate)) !== 0
			);
			if (diverging) return yield* ctx.refuse('errors.claim_ambiguous_main_contract');
		}
		const upstreamContract =
			upstreamContracts.find((c) => c.contract_type === 'main_contract') ?? upstreamContracts[0];
		if (upstreamContract === undefined)
			return yield* ctx.refuse('errors.claim_needs_main_contract');

		const leafWbs = computeLeafTaskProgress(wbsTasks);
		const progress = {
			total: formatDecimalPlain(
				addDecimal(toDecimal(leafWbs.total), toDecimal(data.tasks.sum?.progress_pct))
			),
			tasks: leafWbs.tasks + (data.tasks.count ?? 0)
		};

		const valued = data.commercial_documents.rows;
		const certifiedAsCertified = valued.flatMap((b) =>
			(b.key.status === 'certified' || b.key.status === 'paid') && b.sum?.certified_amount != null
				? [formatDecimalPlain(certifiedNetOfTax(b.sum.certified_amount, b.key.tax_rate))]
				: []
		);
		const pendingAsBilled = valued.flatMap((b) =>
			b.key.status === 'issued' || b.key.status === 'verified' ? [b.sum?.subtotal] : []
		);
		const summary = computeProjectCommercial({
			contracts: data.contracts.rows.map((b) => ({
				direction: b.key.direction,
				contract_type: b.key.contract_type,
				value: b.sum?.contract_value
			})),
			client: upstreamContract,
			progress,
			claimedNetOfTax: {
				certified: [...certifiedAsCertified, terms.commercial_documents.sum?.subtotal],
				pending: pendingAsBilled
			}
		});

		const issueDate = input.issue_date ?? ctx.today;

		const draft: CreateInput<'commercial_documents'> = {
			project_id: input.project_id,
			doc_type: 'progress_claim',
			direction: 'inflow',
			contract_id: upstreamContract.id,
			currency: project.currency,
			tax_rate: upstreamContract.tax_rate,
			subtotal: summary.net_claimable_now,
			retention_amount: '0.00',
			issue_date: issueDate,
			description:
				input.description ??
				`Progress claim as of ${issueDate}: ${summary.overall_progress_pct}% physical progress; gross work done ${project.currency} ${summary.gross_work_done}, retention held ${project.currency} ${summary.retention_held}, previously certified ${project.currency} ${summary.previous_certified}.`
		};

		const committed = yield* ctx.create.commercial_documents([draft]);
		if (committed.kind !== 'committed') {
			return yield* ctx.refuse('errors.claim_create_failed');
		}
		const created = committed.records.find((r) => r.model === 'commercial_documents');
		if (created === undefined) {
			return yield* ctx.refuse('errors.claim_create_failed');
		}
		const stored = (yield* ctx.query.commercial_documents({
			name: 'default',
			where: { id: { eq: created.id } },
			limit: 1
		})).rows[0];

		if (!stored?.document_number) {
			return yield* ctx.refuse('errors.claim_create_failed');
		}

		return {
			document_id: created.id,
			document_number: stored.document_number,
			currency: project.currency,
			gross_work_done: summary.gross_work_done,
			upstream_variations: summary.upstream_variations,
			retention_held: summary.retention_held,
			previous_certified: summary.previous_certified,
			net_claimable: summary.net_claimable_now
		};
	}
});
