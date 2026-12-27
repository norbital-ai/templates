import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import {
	committed,
	expect,
	it,
	JobResult,
	runAutomation,
	TestWorkspace
} from '@norbital-ai/fuselage-cli/test';
import type { Id } from '@norbital-ai/fuselage';
import { UNKNOWN_CATALOG_CHOICE } from '../src/lib/bim/schema.js';
import { teams } from './teams.js';

const proposal = (unit_rate: number) => ({
	content: JSON.stringify({
		proposals: [
			{
				assets: [0],
				code: 'ART-FEATURE',
				name: 'Art feature',
				discipline: 'architecture',
				trade_specialty: 'general',
				quantity_basis: 'count',
				unit_rate,
				carbon_factor: 120,
				rationale: 'A one-off feature priced as an installed item.'
			}
		]
	}),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});
/** One asset no catalogue item covers, in a stored takeoff. */
const takeoff = (family: string) =>
	new TextEncoder().encode(
		JSON.stringify({
			schema: 'IFC4',
			project_name: family,
			storeys: ['Level 1'],
			total_asset_count: 1,
			archetypes: [
				{
					archetype_id: 'A1',
					representative_express_id: 101,
					representative_part_ids: [],
					ifc_class: 'IFCELECTRICAPPLIANCE',
					family,
					type_name: null,
					object_type: 'Art feature',
					predefined_type: null,
					operation_type: null,
					classification_code: null,
					classification_name: null,
					materials: [],
					material_layers: [],
					layer_count: 0,
					properties: [],
					sample_names: [`${family}-01`],
					total_count: 1,
					has_length: false,
					has_area: false,
					has_volume: false,
					has_weight: false,
					signature: `sig-${family}`
				}
			],
			buckets: [
				{
					archetype_id: 'A1',
					storey: 'Level 1',
					element_count: 1,
					length_m: 0,
					length_measured_count: 0,
					area_m2: 0,
					area_measured_count: 0,
					volume_m3: 0,
					volume_measured_count: 0,
					weight_kg: 0,
					weight_measured_count: 0,
					sample_express_ids: [101]
				}
			]
		})
	);

/** The catalogue codes System 1 was offered, in the order it was asked. */
const offered: string[] = [];
it.layer(
	TestWorkspace.layer({
		root: fileURLToPath(new URL('..', import.meta.url)),
		now: '2026-06-15T06:00:00.000Z',
		seed: { sys_team: teams },
		fakes: {
			ai: {
				sys_1: ({ questions }) =>
					Effect.sync(() => ({
						cost_usd: 0,
						provider: 'test',
						answers: Object.fromEntries(
							Object.entries(questions).map(([id, question]) => {
								if (question.type === 'choice') offered.push(...Object.keys(question.criteria));
								return [
									id,
									{
										type: 'choice' as const,
										choice: UNKNOWN_CATALOG_CHOICE,
										confidence: 0.95,
										probabilities: {}
									}
								];
							})
						)
					})),
				cassette: { default: [proposal(45_000), proposal(50_000)] }
			}
		}
	})
)('items the AI proposed', (it) => {
	it.effect(
		'one that waits for approval prices nothing, is matched to nothing and keeps its code',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				committed(
					yield* admin.create.item_matrix([
						{
							code: 'APPLIANCE',
							name: 'Electrical appliance',
							category: 'bim_asset',
							discipline: 'mep',
							trade_specialty: 'electrical',
							ifc_classes: ['IFCELECTRICAPPLIANCE'],
							match_keywords: [],
							unit: 'ea',
							quantity_basis: 'count',
							currency: 'SGD',
							unit_rate: '900.00',
							waste_factor_pct: '0',
							active: true
						}
					])
				);
				const analysed = Effect.fnUntraced(function* (family: string) {
					const project = committed(
						yield* admin.create.projects([
							{
								project_name: family,
								project_number: family,
								project_role: 'main_contractor',
								currency: 'SGD'
							}
						])
					).of('projects');
					const file = yield* admin.upload('projects.bim_takeoff', {
						name: 'takeoff.json',
						mime: 'application/json',
						bytes: takeoff(family)
					});
					if (file.kind !== 'committed') throw new Error('Takeoff upload failed');
					yield* admin.update.projects([{ target: project, set: { bim_takeoff: file.output } }]);
					yield* t.run_due();
					return project.id;
				});
				const cost = Effect.fnUntraced(function* (project_id: Id<'projects'>) {
					const run = yield* runAutomation(
						t,
						admin.run('analyze_bim_file', { project_id, phase: 'cost' }, JobResult)
					);
					expect(run.state).toBe('succeeded');
					const [estimate] = (yield* admin.query.cost_estimates({
						name: 'row',
						where: { project_id: { eq: project_id } }
					})).rows;
					return { subtotal: estimate?.bim_subtotal, unmatched: estimate?.unmatched_asset_count };
				});
				const proposed = Effect.map(
					admin.query.item_matrix({
						name: 'default',
						where: { rate_basis: { eq: 'assumption' } },
						order_by: { code: 'asc' },
						limit: 10
					}),
					({ rows }) => rows
				);

				const sculpture = yield* analysed('Sculpture');
				expect((yield* proposed).map(({ code }) => code)).toEqual(['ART-FEATURE']);
				expect(yield* cost(sculpture)).toEqual({ subtotal: '0.00', unmatched: 1 });

				// another model with something alike: the waiting item is no choice for it, and its code is not taken twice
				yield* analysed('Fountain');
				expect(offered).toContain('APPLIANCE');
				expect(offered).not.toContain('ART-FEATURE');
				expect((yield* proposed).map(({ code }) => code)).toEqual(['ART-FEATURE', 'ART-FEATURE-2']);

				const { request_id } = Schema.decodeUnknownSync(
					Schema.Struct({ request_id: Schema.String })
				)((yield* proposed)[0]?.$approval);
				const surveyor = yield* t.as(
					t.member(['construction_read', 'construction_commercial', 'construction_connections'], {
						teams: ['cost_test']
					})
				);
				yield* surveyor.approvals.decide(request_id, { decision: 'approve' });
				expect(yield* cost(sculpture)).toEqual({ subtotal: '45000.00', unmatched: 0 });
			})
	);
});
