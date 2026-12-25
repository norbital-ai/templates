import { Effect } from 'effect';
import { automation, type CreateInput } from '@norbital-ai/fuselage';
import { computeProjectCommercial } from '../lib/commercial/analytics.js';

const IN_FORCE = ['active', 'completed'] as const;
/** The inflow documents a claim values: claims and invoices. */
const CLAIMED = ['progress_claim', 'invoice'] as const;

export default automation({
	description: 'automations.generate_payment_claim.description',
	mode: 'call',
	input: {
		project_id: { kind: 'ref', to: 'projects' },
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
	run: function* (input, ctx) {
		const project_id = { eq: input.project_id };
		const claimed = {
			project_id,
			direction: { eq: 'inflow' },
			doc_type: { in: [...CLAIMED] }
		} as const;
		// every figure is a SQL total over the project's whole history, never a page of rows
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
							where: { project_id, status: { in: [...IN_FORCE] } },
							aggregate: { by: ['direction', 'contract_type'], sum: ['contract_value'] }
						}),
						tasks: ctx.query.tasks({
							name: 'default',
							where: { project_id, status: { ne: 'cancelled' } },
							aggregate: { count: true, sum: ['progress_pct'] }
						}),
						commercial_documents: ctx.query.commercial_documents({
							name: 'default',
							where: { ...claimed, status: { in: ['issued', 'verified', 'certified', 'paid'] } },
							aggregate: { by: ['status'], sum: ['total_amount', 'certified_amount'] }
						})
					},
					{ concurrency: 'unbounded' }
				),
				Effect.all(
					{
						// the client contract in force: the project's retention and tax terms
						contracts: ctx.query.contracts({
							name: 'register',
							where: {
								project_id,
								direction: { eq: 'upstream' },
								contract_type: { ne: 'variation_order' },
								status: { in: [...IN_FORCE] }
							},
							order_by: { created_at: 'asc' },
							limit: 1
						}),
						// certified documents with no certified amount count as billed
						commercial_documents: ctx.query.commercial_documents({
							name: 'default',
							where: {
								...claimed,
								status: { in: ['certified', 'paid'] },
								certified_amount: { is_null: true }
							},
							aggregate: { sum: ['total_amount'] }
						})
					},
					{ concurrency: 'unbounded' }
				)
			],
			{ concurrency: 'unbounded' }
		);

		const project = data.projects.rows[0];
		if (project === undefined) return yield* ctx.refuse('errors.project_not_found');

		const upstreamContract = terms.contracts.rows[0];
		if (upstreamContract === undefined)
			return yield* ctx.refuse('errors.claim_needs_main_contract');

		const valued = data.commercial_documents.rows;
		const certifiedAsCertified = valued.flatMap((b) =>
			b.key.status === 'certified' || b.key.status === 'paid' ? [b.sum?.certified_amount] : []
		);
		const pendingAsBilled = valued.flatMap((b) =>
			b.key.status === 'issued' || b.key.status === 'verified' ? [b.sum?.total_amount] : []
		);
		const summary = computeProjectCommercial({
			contracts: data.contracts.rows.map((b) => ({
				direction: b.key.direction,
				contract_type: b.key.contract_type,
				value: b.sum?.contract_value
			})),
			client: upstreamContract,
			progress: { total: data.tasks.sum?.progress_pct, tasks: data.tasks.count ?? 0 },
			claimed: {
				certified: [...certifiedAsCertified, terms.commercial_documents.sum?.total_amount],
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
