import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { JobResult, runAutomation } from '@norbital-ai/fuselage-cli/test';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';
import sys_team from '../seed/public/sys_team.json' with { type: 'json' };

const root = fileURLToPath(new URL('..', import.meta.url));

const ClaimCallOutput = Schema.Struct({
	document_id: Schema.String,
	document_number: Schema.String,
	currency: Schema.String,
	gross_work_done: Schema.String,
	upstream_variations: Schema.String,
	retention_held: Schema.String,
	previous_certified: Schema.String,
	net_claimable: Schema.String
});

it.effect(
	'counts every task and document past the old read caps: task codes, a claim’s progress and a PO’s deliveries',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T06:00:00.000Z' });
			const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
			const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));

			const createdProject = yield* delivery.act({
				'projects.create': [
					{
						project_name: 'Synthetic Depot',
						project_number: 'SDP-200',
						project_role: 'main_contractor',
						currency: 'SGD'
					}
				]
			});
			if (createdProject.kind !== 'committed') throw new Error('Project create failed');
			const project = recordOf(createdProject.records, 'projects').id;

			// 2,000 imported activities with their own codes, then one allocated-style code after them
			const imported = yield* delivery.act({
				'tasks.create': Array.from({ length: 2000 }, (_, i) => ({
					project_id: project,
					task_code: `P6-${String(i + 1).padStart(4, '0')}`,
					title: `Synthetic activity ${i + 1}`
				}))
			});
			expect(imported.kind).toBe('committed');
			const allocatedEarlier = yield* delivery.act({
				'tasks.create': [
					{ project_id: project, task_code: 'T-001', title: 'Finished survey', progress_pct: '100' }
				]
			});
			expect(allocatedEarlier.kind).toBe('committed');

			// a task made without a code draws the next one, never one a task past the first 2,000 holds
			const codeless = yield* delivery.act({
				'tasks.create': [{ project_id: project, title: 'Hoarding repair' }]
			});
			if (codeless.kind !== 'committed') throw new Error('Codeless task create failed');
			const drawn = rowsOf(
				yield* delivery.query({
					tasks: {
						where: { id: { eq: recordOf(codeless.records, 'tasks').id } },
						fields: ['task_code'],
						limit: 1
					}
				}),
				'tasks'
			)[0];
			expect(drawn?.['task_code']).toBe('T-002');

			// the claim values progress over all 2,002 tasks: 100 / 2,002 % of 2,000,000 = 999.00
			const clientContract = yield* qs.act({
				'contracts.create': [
					{
						project_id: project,
						title: 'Synthetic client contract',
						direction: 'upstream',
						contract_type: 'main_contract',
						currency: 'SGD',
						contract_value: '2000000.00'
					}
				]
			});
			if (clientContract.kind !== 'committed') throw new Error('Contract create failed');
			const activated = yield* qs.act({
				'contracts.update': [
					{ target: recordOf(clientContract.records, 'contracts'), set: { status: 'active' } }
				]
			});
			expect(activated.kind).toBe('committed');
			const claim = yield* qs.run(
				'generate_payment_claim',
				{ project_id: project },
				ClaimCallOutput
			);
			expect(claim.gross_work_done).toBe('999.00');

			// a PO's 501st delivery is matched against all 500 before it, not a 500-row page of them
			const po = yield* qs.act({
				'commercial_documents.create': [
					{
						project_id: project,
						doc_type: 'purchase_order',
						direction: 'outflow',
						currency: 'SGD',
						tax_rate: '0',
						subtotal: '50000.00'
					}
				]
			});
			if (po.kind !== 'committed') throw new Error('PO create failed');
			const poId = recordOf(po.records, 'commercial_documents').id;
			const deliveries = yield* qs.act({
				'commercial_documents.create': Array.from({ length: 500 }, () => ({
					project_id: project,
					doc_type: 'delivery_order' as const,
					direction: 'outflow' as const,
					parent_document_id: poId,
					currency: 'SGD' as const,
					tax_rate: '0',
					subtotal: '100.00'
				}))
			});
			expect(deliveries.kind).toBe('committed');
			const overDelivered = yield* qs.act({
				'commercial_documents.create': [
					{
						project_id: project,
						doc_type: 'delivery_order',
						direction: 'outflow',
						parent_document_id: poId,
						currency: 'SGD',
						tax_rate: '0',
						subtotal: '100.00'
					}
				]
			});
			if (overDelivered.kind !== 'committed') throw new Error('Delivery create failed');
			const matched = rowsOf(
				yield* qs.query({
					commercial_documents: {
						where: { id: { eq: recordOf(overDelivered.records, 'commercial_documents').id } },
						fields: ['match_status'],
						limit: 1
					}
				}),
				'commercial_documents'
			)[0];
			expect(matched?.['match_status']).toBe('variance');
		})
);

it.effect('only a holder of estimating authority starts the BIM analysis’s pricing', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T06:00:00.000Z',
			seed: { sys_team }
		});
		const delivery = yield* t.as(
			t.member(['construction_read', 'construction_delivery', 'construction_connections'], {
				teams: ['project_delivery']
			})
		);
		const qs = yield* t.as(
			t.member(['construction_read', 'construction_commercial', 'construction_connections'], {
				teams: ['commercial_qs']
			})
		);
		const createdProject = yield* delivery.act({
			'projects.create': [
				{
					project_name: 'Synthetic Annex',
					project_number: 'SAX-300',
					project_role: 'main_contractor',
					currency: 'SGD'
				}
			]
		});
		if (createdProject.kind !== 'committed') throw new Error('Project create failed');
		const project = recordOf(createdProject.records, 'projects').id;

		// delivery's grant forbids writing estimates: its start of a pricing phase is refused before anything runs
		for (const phase of ['cost', 'all'] as const) {
			const refused = yield* runAutomation(
				t,
				delivery.run('analyze_bim_file', { project_id: project, phase }, JobResult)
			);
			expect(refused.state).toBe('failed');
			expect(refused.error?.message).toContain('Only commercial members price a BIM model');
		}
		// the preparation stays delivery's; with no takeoff stored it stops there
		const prepared = yield* runAutomation(
			t,
			delivery.run('analyze_bim_file', { project_id: project, phase: 'prepare' }, JobResult)
		);
		expect(prepared.error?.message).toContain('no BIM takeoff yet');
		// commercial passes the authority check and stops only for the missing takeoff
		const priced = yield* runAutomation(
			t,
			qs.run('analyze_bim_file', { project_id: project, phase: 'cost' }, JobResult)
		);
		expect(priced.error?.message).toContain('no BIM takeoff yet');
	})
);

it.effect(
	'a model swap voids its estimate once: one priced since stands, even when the voiding runs again',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T06:00:00.000Z' });
			const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
			const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));
			const createdProject = yield* delivery.act({
				'projects.create': [
					{
						project_name: 'Synthetic Pavilion',
						project_number: 'SPV-400',
						project_role: 'main_contractor',
						currency: 'SGD'
					}
				]
			});
			if (createdProject.kind !== 'committed') throw new Error('Project create failed');
			const projectRef = recordOf(createdProject.records, 'projects');
			const estimate = yield* qs.act({
				'cost_estimates.create': [
					{ project_id: projectRef.id, title: 'Synthetic estimate', currency: 'SGD' }
				]
			});
			if (estimate.kind !== 'committed') throw new Error('Estimate create failed');
			const estimateRef = recordOf(estimate.records, 'cost_estimates');

			const ifc = yield* delivery.upload('projects.bim_file', {
				name: 'synthetic.ifc',
				mime: 'application/octet-stream',
				bytes: new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;\n')
			});
			if (ifc.kind !== 'committed') throw new Error('IFC upload failed');
			const swapped = yield* delivery.act({
				'projects.update': [{ target: projectRef, set: { bim_file: ifc.output } }]
			});
			expect(swapped.kind).toBe('committed');

			// the host dies as the voiding effect ends, before its end is recorded; past its lease it runs again from the start
			const [queued] = yield* t.db.read([
				{
					text: `SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND automation LIKE 'projects.%effect%'`,
					params: []
				}
			]);
			const effectRun = queued?.rows[0]?.['id'];
			if (typeof effectRun !== 'string') throw new Error('The voiding effect was not queued');
			yield* t.crash(effectRun);
			t.clock.advance('31min');
			const estimateNow = Effect.fnUntraced(function* () {
				return rowsOf(
					yield* qs.query({
						cost_estimates: {
							where: { id: { eq: estimateRef.id } },
							fields: ['revision', 'status'],
							limit: 1
						}
					}),
					'cost_estimates'
				)[0];
			});
			expect(yield* estimateNow()).toMatchObject({
				status: 'void',
				revision: estimateRef.revision + 1
			});
			// meanwhile the new model is priced
			const repriced = yield* qs.act({
				'cost_estimates.update': [
					{
						target: { id: estimateRef.id, revision: estimateRef.revision + 1 },
						set: { status: 'draft', analyzed_at: Instant.unsafe(t.clock.now()) }
					}
				]
			});
			expect(repriced.kind).toBe('committed');
			yield* t.run_due();
			const [rerun] = yield* t.db.rows(Schema.Struct({ state: Schema.String }), {
				text: 'SELECT state FROM sys_run WHERE id = $1',
				params: [effectRun]
			});
			expect(rerun?.state).toBe('succeeded');

			expect(yield* estimateNow()).toMatchObject({
				status: 'draft',
				revision: estimateRef.revision + 2
			});
		})
);
