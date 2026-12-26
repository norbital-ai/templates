import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { committed, expect, it, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import {
	buildProjectReport,
	projectReportCatalogRead,
	projectReportReads,
	renderReportLayout,
	summarizeSiteSustainability
} from '../src/lib/reports/report-document.js';
import { validateReportTemplateBody } from '../src/lib/reports/template-validation.js';
import { fixtureId, recordOf } from './test-runtime.js';
import { teams } from './teams.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

it('validates report template bodies, computes site sustainability KPIs, and escapes custom HTML layouts', () => {
	expect(validateReportTemplateBody('{report}')).toBe(true);
	expect(
		validateReportTemplateBody('Intro {reference}\n{report}\n{title} v{version} {standard}')
	).toBe(true);
	expect(validateReportTemplateBody('Missing placeholder')).toBe(false);
	expect(validateReportTemplateBody('{report}\n{report}')).toBe(false);
	expect(validateReportTemplateBody('{report} {unknown_var}')).toBe(false);

	const site = summarizeSiteSustainability([
		{
			id: fixtureId('sustainability_logs', '019f0100-0001-7000-8000-000000000101'),
			revision: 1,
			reporting_period: { from: PlainDate.make('2026-05-01'), to: PlainDate.make('2026-05-31') },
			electricity_kwh: '10000.00',
			diesel_litres: '1000.00',
			transport_tco2e: '3.500',
			water_m3: '200.00',
			newater_m3: '50.00',
			waste_generated_t: '40.00',
			waste_diverted_t: '32.00',
			waste_hazardous_t: '0.20',
			notes: null
		}
	]);
	expect(site.scope1_tco2e).toBe('2.68');
	expect(site.scope2_tco2e).toBe('4.06');
	expect(site.a4_a5_tco2e).toBe('10.24');
	expect(site.newater_pct).toBe('25');
	expect(site.waste_diversion_pct).toBe('80');

	const html = renderReportLayout(
		'<h1>{{title}}</h1><ul>{{#items}}<li>{{code}}: {{name}}</li>{{/items}}</ul>',
		{ title: 'Report <script>alert(1)</script>' },
		{ items: [{ code: 'C-1', name: 'Concrete & Steel' }] }
	);
	expect(html).toBe(
		'<h1>Report &lt;script&gt;alert(1)&lt;/script&gt;</h1><ul><li>C-1: Concrete &amp; Steel</li></ul>'
	);
	expect(() => renderReportLayout('<p>{{missing}}</p>', {}, {})).toThrow('Unknown print field');
	expect(() => renderReportLayout('{{#unknown}}{{x}}{{/unknown}}', {}, {})).toThrow(
		'Unknown print section'
	);
});

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-06-15T06:00:00.000Z',
		seed: { sys_team: teams }
	})
)('reports, sustainability, and schedule imports', (it) => {
	it.effect(
		'auto-allocates task codes, enforces sustainability & template invariants, and builds EN/ZH reports',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const viewer = yield* t.as(t.member(['construction_read']));
				const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
				const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));

				const createdProject = yield* delivery.create.projects([
					{
						project_name: 'Synthetic Civic Centre',
						project_number: 'SCC-100',
						project_role: 'main_contractor',
						currency: 'SGD',
						gfa_m2: '1000.00',
						building_typology: 'non_residential',
						green_mark_target: 'platinum',
						sustainability_assessor: 'Assessor A (GMAP-001)',
						bca_project_ref: 'A2026-9999-0001',
						submission_gateway: 'construction',
						qualified_person: 'QP Alpha (PE 1001)',
						bim_manager: 'BIM Lead Beta',
						bep_version: 'BEP-Rev-02',
						conquas_band_target: 'Band 1 (>=95)'
					}
				]);
				const project = committed(createdProject).of('projects');

				const createdTasks = yield* delivery.create.tasks([
					{
						project_id: project.id,
						title: 'Pour L1 slab',
						kind: 'bim',
						bim_express_ids: [101, 102]
					},
					{
						project_id: project.id,
						title: 'Mobilize mobile crane',
						kind: 'adhoc'
					},
					{
						project_id: project.id,
						task_code: 'P6-400',
						title: 'External Primavera milestone',
						kind: 'adhoc',
						is_milestone: true
					}
				]);
				if (createdTasks.kind !== 'committed') throw new Error('Task create failed');
				const taskRows = (yield* delivery.query.tasks({
					name: 'row',
					where: { project_id: { eq: project.id } },
					order_by: { task_code: 'asc' },
					limit: 10
				})).rows;
				expect(taskRows.map((r) => r.task_code)).toEqual(['P6-400', 'T-001', 'T-002']);

				const createdItem = yield* qs.create.item_matrix([
					{
						code: 'STR-CONC-TEST',
						name: 'Low-Carbon Structural Concrete',
						category: 'additional_cost',
						discipline: 'structural',
						unit: 'm3',
						quantity_basis: 'volume',
						currency: 'SGD',
						unit_rate: '220.00',
						carbon_factor: '250.000',
						carbon_stage: 'a1_a3',
						epd_reference: 'ISO-21930-EPD-TEST-01',
						recycled_content_pct: '30.0'
					}
				]);
				const itemId = committed(createdItem).of('item_matrix').id;

				const createdAdhoc = yield* qs.create.adhoc_costs([
					{
						project_id: project.id,
						catalog_item_id: itemId,
						title: 'Concrete batch A',
						qty: '2000',
						unit_rate: '220.00'
					}
				]);
				if (createdAdhoc.kind !== 'committed') throw new Error('Adhoc cost create failed');

				const period = {
					from: PlainDate.make('2026-05-01'),
					to: PlainDate.make('2026-05-31')
				};
				for (const badPayload of [
					{ electricity_kwh: '-10.00' },
					{ water_m3: '100.00', newater_m3: '150.00' },
					{ waste_generated_t: '20.00', waste_diverted_t: '25.00' },
					{ waste_generated_t: '20.00', waste_hazardous_t: '21.00' }
				]) {
					const refused = yield* delivery.create
						.sustainability_logs([
							{ project_id: project.id, reporting_period: period, ...badPayload }
						])
						.pipe(Effect.flip);
					expect(refused._tag).toBe('ActRefused');
				}

				const viewerLogDenied = yield* viewer.create
					.sustainability_logs([
						{ project_id: project.id, reporting_period: period, electricity_kwh: '100.00' }
					])
					.pipe(Effect.flip);
				expect(viewerLogDenied._tag).toBe('ActRefused');

				const createdLog = yield* delivery.create.sustainability_logs([
					{
						project_id: project.id,
						reporting_period: period,
						electricity_kwh: '20000.00',
						diesel_litres: '1500.00',
						transport_tco2e: '4.500',
						water_m3: '300.00',
						newater_m3: '120.00',
						waste_generated_t: '50.00',
						waste_diverted_t: '42.50',
						waste_hazardous_t: '0.25'
					}
				]);
				if (createdLog.kind !== 'committed') throw new Error('Sustainability log create failed');

				const updatedBim = yield* delivery.update.projects([
					{
						target: project,
						set: {
							bim_compliance: {
								checked_at: '2026-06-15T05:00:00.000Z',
								total_rules: 2,
								pass_count: 1,
								warn_count: 0,
								fail_count: 1,
								score_pct: 50,
								findings: [
									{
										rule_code: 'CX-STOREY-02',
										rule_name: 'Spatial containment',
										authority: 'corenet_x',
										severity: 'error',
										status: 'pass',
										actual: '0%',
										expected: '<= 1%',
										affected_count: 0
									},
									{
										rule_code: 'BCA-ACC-DOOR-W',
										rule_name: 'Accessible door width',
										authority: 'bca',
										severity: 'error',
										status: 'fail',
										actual: '780 mm',
										expected: '>= 850 mm',
										affected_count: 2,
										clause_ref: 'BCA Cl. 4.4.2'
									}
								]
							}
						}
					}
				]);
				if (updatedBim.kind !== 'committed') throw new Error('Project compliance update failed');

				const invalidTemplate = yield* qs.create
					.report_templates([
						{
							kind: 'sustainability_report',
							locale: 'en',
							title: 'Broken template',
							body: 'No placeholder here'
						}
					])
					.pipe(Effect.flip);
				expect(invalidTemplate._tag).toBe('ActRefused');

				const createdTemplates = yield* qs.create.report_templates([
					{
						kind: 'sustainability_report',
						locale: 'en',
						title: 'WLC Sustainability Report',
						body: '{report}\nSigned for {reference}.'
					},
					{
						kind: 'compliance_report',
						locale: 'zh',
						title: '合规报告',
						body: '{report}\n申报编号 {reference}'
					}
				]);
				if (createdTemplates.kind !== 'committed') throw new Error('Template create failed');
				const susTpl = recordOf(createdTemplates.records, 'report_templates', 0);
				const cmpTpl = recordOf(createdTemplates.records, 'report_templates', 1);

				const published = yield* qs.update.report_templates([
					{ target: susTpl, set: { status: 'published' } },
					{ target: cmpTpl, set: { status: 'published' } }
				]);
				const publishedSus = committed(published).of('report_templates');

				const dupVersion = yield* qs.create
					.report_templates([
						{
							kind: 'sustainability_report',
							locale: 'en',
							version: '1',
							title: 'Duplicate v1',
							body: '{report}'
						}
					])
					.pipe(Effect.flip);
				expect(['ActConflict', 'ActRefused']).toContain(dupVersion._tag);

				const editPublishedDenied = yield* qs.update
					.report_templates([{ target: publishedSus, set: { title: 'Tampered' } }])
					.pipe(Effect.flip);
				expect(editPublishedDenied._tag).toBe('ActRefused');

				const revised = yield* qs.create.report_templates([
					{
						kind: 'sustainability_report',
						locale: 'en',
						title: 'WLC Sustainability Report Rev 2',
						body: '{report}'
					}
				]);
				if (revised.kind !== 'committed') throw new Error('Template revise failed');
				const tplRows = (yield* qs.query.report_templates({
					name: 'default',
					where: { kind: { eq: 'sustainability_report' }, locale: { eq: 'en' } },
					order_by: { version: 'asc' },
					limit: 10
				})).rows;
				expect(tplRows.map((r) => r.version)).toEqual(['1', '2']);
				expect(tplRows[0]?.published_at).toBeTruthy();

				const reads = projectReportReads(project.id);
				const answer = yield* Effect.all(
					{
						projects: viewer.query.projects(reads.projects),
						cost_estimates: viewer.query.cost_estimates(reads.cost_estimates),
						adhoc_costs: viewer.query.adhoc_costs(reads.adhoc_costs),
						sustainability_logs: viewer.query.sustainability_logs(reads.sustainability_logs),
						sop_rules: viewer.query.sop_rules(reads.sop_rules),
						report_templates: viewer.query.report_templates(reads.report_templates)
					},
					{ concurrency: 'unbounded' }
				);
				const catalog = yield* viewer.query.item_matrix(projectReportCatalogRead(answer));
				const susDoc = yield* buildProjectReport(
					answer,
					catalog,
					'sustainability_report',
					'en',
					'2026-06-15'
				);
				expect(susDoc.fields.embodied_tco2e).toBe('500');
				expect(susDoc.fields.carbon_intensity).toBe('500 kgCO₂e/m²');
				expect(susDoc.fields.bca_baseline).toBe('1000 kgCO₂e/m²');
				expect(susDoc.fields.baseline_reduction).toBe('−50%');
				expect(susDoc.fields.waste_diversion_pct).toBe('85');
				expect(susDoc.sections.items?.[0]?.epd_reference).toBe('ISO-21930-EPD-TEST-01');
				expect(susDoc.sections.items?.[0]?.recycled_pct).toBe('30.0%');
				expect(susDoc.fallback_html).toContain('Signed for SCC-100.');

				const cmpDoc = yield* buildProjectReport(
					answer,
					catalog,
					'compliance_report',
					'zh',
					'2026-06-15'
				);
				expect(cmpDoc.fields.compliance_score).toBe('50%');
				expect(cmpDoc.fields.rules_passed).toBe('1 / 2');
				expect(cmpDoc.fields.revisions_required).toBe('1');
				expect(cmpDoc.fields.cleanup_resolvable).toBe('0');
				expect(cmpDoc.fields.qualified_person).toBe('QP Alpha (PE 1001)');
				expect(cmpDoc.sections.findings).toHaveLength(2);
			})
	);

	it.effect(
		'schedule_file imports XLSX date cells, preserves baseline_range on re-import, and flags out-of-range progress_pct',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const delivery = yield* t.as(
					t.member(['construction_read', 'construction_delivery', 'construction_connections'], {
						teams: ['delivery_test']
					})
				);
				const project = committed(
					yield* delivery.create.projects([
						{
							project_name: 'Synthetic Dated Programme',
							project_number: 'SDP-001',
							project_role: 'main_contractor',
							currency: 'SGD'
						}
					])
				).of('projects').id;

				const uploadedXlsx = yield* delivery.upload('tasks.$import.schedule_file', {
					name: 'programme.xlsx',
					mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
					bytes: new Uint8Array(
						readFileSync(new URL('./fixtures/schedule-dates.xlsx', import.meta.url))
					)
				});
				if (uploadedXlsx.kind !== 'committed') throw new Error('Programme upload failed');
				const startedXlsx = yield* delivery.sync_control('tasks', 'schedule_file', {
					mode: 'import',
					file: uploadedXlsx.output.id,
					context: { project_id: project }
				});
				expect(startedXlsx.kind).toBe('committed');
				yield* t.run_due();

				const afterFirst = (yield* delivery.query.tasks({
					name: 'row',
					where: { project_id: { eq: project } }
				})).rows;
				expect(afterFirst).toMatchObject([
					{
						task_code: 'D1000',
						title: 'Dated activity',
						schedule_range: { from: '2026-03-26', to: '2026-04-02' },
						baseline_range: { from: '2026-03-26', to: '2026-04-02' }
					}
				]);

				const csvBytes = new TextEncoder().encode(
					[
						'task_code,title,start_date,end_date,progress_pct',
						'D1000,Dated activity,2026-04-01,2026-04-15,65',
						'D2000,Bad progress row,2026-04-10,2026-04-20,150'
					].join('\n')
				);
				const uploadedCsv = yield* delivery.upload('tasks.$import.schedule_file', {
					name: 'monthly-update.csv',
					mime: 'text/csv',
					bytes: csvBytes
				});
				if (uploadedCsv.kind !== 'committed') throw new Error('CSV upload failed');
				const startedCsv = yield* delivery.sync_control('tasks', 'schedule_file', {
					mode: 'import',
					file: uploadedCsv.output.id,
					context: { project_id: project }
				});
				expect(startedCsv.kind).toBe('committed');
				yield* t.run_due();

				const afterSecond = (yield* delivery.query.tasks({
					name: 'row',
					where: { project_id: { eq: project } },
					order_by: { task_code: 'asc' }
				})).rows;
				expect(afterSecond).toMatchObject([
					{
						task_code: 'D1000',
						schedule_range: { from: '2026-04-01', to: '2026-04-15' },
						baseline_range: { from: '2026-03-26', to: '2026-04-02' },
						progress_pct: '65'
					},
					{
						task_code: 'D2000',
						schedule_range: { from: '2026-04-10', to: '2026-04-20' },
						baseline_range: { from: '2026-04-10', to: '2026-04-20' },
						progress_pct: '0'
					}
				]);
			})
	);
});
