import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { Instant } from '@norbital-ai/fuselage';
import {
	committed,
	expect,
	it,
	JobResult,
	runAutomation,
	TestWorkspace
} from '@norbital-ai/fuselage-cli/test';
import { teams } from './teams.ts';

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

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-06-15T06:00:00.000Z',
		seed: { sys_team: teams }
	})
)('totals, authority and recovery', (it) => {
	it.effect(
		'counts every task and document past single-page read caps: task codes, claim progress, and PO deliveries',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
				const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));

				const createdProject = yield* delivery.create.projects([
					{
						project_name: 'Synthetic Depot',
						project_number: 'SDP-200',
						project_role: 'main_contractor',
						currency: 'SGD'
					}
				]);
				const project = committed(createdProject).of('projects').id;

				const imported = yield* delivery.create.tasks(
					Array.from({ length: 600 }, (_, i) => ({
						project_id: project,
						task_code: `P6-${String(i + 1).padStart(4, '0')}`,
						title: `Synthetic activity ${i + 1}`
					}))
				);
				expect(imported.kind).toBe('committed');
				const allocatedEarlier = yield* delivery.create.tasks([
					{
						project_id: project,
						task_code: 'T-001',
						title: 'Finished survey',
						progress_pct: '100'
					}
				]);
				expect(allocatedEarlier.kind).toBe('committed');

				const codeless = yield* delivery.create.tasks([
					{ project_id: project, title: 'Hoarding repair' }
				]);
				const drawn = (yield* delivery.query.tasks({
					name: 'row',
					where: { id: { eq: committed(codeless).of('tasks').id } },
					limit: 1
				})).rows[0];
				expect(drawn?.['task_code']).toBe('T-002');

				const clientContract = yield* qs.create.contracts([
					{
						project_id: project,
						title: 'Synthetic client contract',
						direction: 'upstream',
						contract_type: 'main_contract',
						currency: 'SGD',
						contract_value: '602000.00'
					}
				]);
				const activated = yield* qs.update.contracts([
					{ target: committed(clientContract).of('contracts'), set: { status: 'active' } }
				]);
				expect(activated.kind).toBe('committed');
				const claim = yield* qs.run(
					'generate_payment_claim',
					{ project_id: project },
					ClaimCallOutput
				);
				expect(claim.gross_work_done).toBe('1000.00');

				const po = yield* qs.create.commercial_documents([
					{
						project_id: project,
						doc_type: 'purchase_order',
						direction: 'outflow',
						currency: 'SGD',
						tax_rate: '0',
						subtotal: '12000.00'
					}
				]);
				const poId = committed(po).of('commercial_documents').id;
				const deliveries = yield* qs.create.commercial_documents(
					Array.from({ length: 120 }, () => ({
						project_id: project,
						doc_type: 'delivery_order' as const,
						direction: 'outflow' as const,
						parent_document_id: poId,
						currency: 'SGD' as const,
						tax_rate: '0',
						subtotal: '100.00'
					}))
				);
				expect(deliveries.kind).toBe('committed');
				const overDelivered = yield* qs.create.commercial_documents([
					{
						project_id: project,
						doc_type: 'delivery_order',
						direction: 'outflow',
						parent_document_id: poId,
						currency: 'SGD',
						tax_rate: '0',
						subtotal: '100.00'
					}
				]);
				const matched = (yield* qs.query.commercial_documents({
					name: 'default',
					where: { parent_document_id: { eq: poId } },
					limit: 200
				})).rows;
				expect(matched).toHaveLength(121);
				expect(matched.every((r) => r['match_status'] === 'variance')).toBe(true);
				expect(overDelivered.kind).toBe('committed');
			})
	);

	it.effect('only a holder of estimating authority starts the BIM analysis’s pricing', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const site = t.member(
				['construction_read', 'construction_delivery', 'construction_connections'],
				{ teams: ['delivery_test'] }
			);
			const estimator = t.member(
				['construction_read', 'construction_commercial', 'construction_connections'],
				{ teams: ['cost_test'] }
			);
			const delivery = yield* t.as(site);
			const qs = yield* t.as(estimator);
			const createdProject = yield* delivery.create.projects([
				{
					project_name: 'Synthetic Annex',
					project_number: 'SAX-300',
					project_role: 'main_contractor',
					currency: 'SGD'
				}
			]);
			const project = committed(createdProject).of('projects').id;

			for (const phase of ['cost', 'all'] as const) {
				const refused = yield* runAutomation(
					t,
					delivery.run('analyze_bim_file', { project_id: project, phase }, JobResult)
				);
				expect(refused.state).toBe('failed');
				expect(refused.error?.message).toContain('Only commercial members price a BIM model');
			}
			const prepared = yield* runAutomation(
				t,
				delivery.run('analyze_bim_file', { project_id: project, phase: 'prepare' }, JobResult)
			);
			expect(prepared.error?.message).toContain('no BIM takeoff yet');
			const priced = yield* runAutomation(
				t,
				qs.run('analyze_bim_file', { project_id: project, phase: 'cost' }, JobResult)
			);
			expect(priced.error?.message).toContain('no BIM takeoff yet');
			const admin = yield* t.as(t.admin);
			const byAdmin = yield* runAutomation(
				t,
				admin.run('analyze_bim_file', { project_id: project, phase: 'cost' }, JobResult)
			);
			expect(byAdmin.error?.message).toContain('no BIM takeoff yet');

			const desk = (speaksFor: typeof site, how: 'direct' | 'group') =>
				t.as({
					actor: {
						kind: 'envoy',
						envoy: 'desk',
						instance: 'wa',
						sender: '+6590000001',
						member: speaksFor.id,
						...(how === 'direct' && speaksFor.actor.kind === 'member'
							? { linked: speaksFor.actor }
							: {})
					},
					policies: ['construction_read', 'construction_delivery', 'construction_connections'],
					admin: false
				});
			const pricedAs = Effect.fnUntraced(function* (
				speaksFor: typeof site,
				how: 'direct' | 'group'
			) {
				const run = yield* runAutomation(
					t,
					(yield* desk(speaksFor, how)).run(
						'analyze_bim_file',
						{ project_id: project, phase: 'cost' },
						JobResult
					)
				);
				return run.error?.message;
			});
			expect(yield* pricedAs(estimator, 'direct')).toContain('no BIM takeoff yet');
			expect(yield* pricedAs(site, 'direct')).toContain(
				'Only commercial members price a BIM model'
			);
			expect(yield* pricedAs(estimator, 'group')).toContain(
				'Only commercial members price a BIM model'
			);

			const takeoff = yield* delivery.upload('projects.bim_takeoff', {
				name: 'takeoff.json',
				mime: 'application/json',
				bytes: new TextEncoder().encode('{"schema":"IFC4","archetypes":')
			});
			if (takeoff.kind !== 'committed') throw new Error('Takeoff upload failed');
			yield* delivery.update.projects([
				{ target: yield* t.target('projects', project), set: { bim_takeoff: takeoff.output } }
			]);
			expect((yield* Effect.flip(t.run_due())).runs).toMatchObject([
				{
					automation: 'analyze_bim_file',
					error: 'The stored BIM takeoff could not be read; take the model off again.'
				}
			]);
		})
	);

	it.effect(
		'a model swap voids its estimate once: one priced since stands, even when the voiding runs again',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
				const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));
				const createdProject = yield* delivery.create.projects([
					{
						project_name: 'Synthetic Pavilion',
						project_number: 'SPV-400',
						project_role: 'main_contractor',
						currency: 'SGD'
					}
				]);
				const projectRef = committed(createdProject).of('projects');
				const estimate = yield* qs.create.cost_estimates([
					{ project_id: projectRef.id, title: 'Synthetic estimate', currency: 'SGD' }
				]);
				const estimateRef = committed(estimate).of('cost_estimates');

				const ifc = yield* delivery.upload('projects.bim_file', {
					name: 'synthetic.ifc',
					mime: 'application/octet-stream',
					bytes: new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;\n')
				});
				if (ifc.kind !== 'committed') throw new Error('IFC upload failed');
				const swapped = yield* delivery.update.projects([
					{ target: projectRef, set: { bim_file: ifc.output } }
				]);
				expect(swapped.kind).toBe('committed');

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
					return (yield* qs.query.cost_estimates({
						name: 'row',
						where: { id: { eq: estimateRef.id } },
						limit: 1
					})).rows[0];
				});
				expect(yield* estimateNow()).toMatchObject({
					status: 'void',
					revision: estimateRef.revision + 1
				});
				const repriced = yield* qs.update.cost_estimates([
					{
						target: { id: estimateRef.id, revision: estimateRef.revision + 1 },
						set: { status: 'draft', analyzed_at: Instant.unsafe(t.clock.now()) }
					}
				]);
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
});
