// Direct-import formal verification of report document building, HTML layout rendering, template ordering, and PNG artwork validation.
import {
	applyFallbackArtwork,
	BCA_CARBON_BASELINES,
	buildProjectReportDocument,
	isValidPngArtwork,
	newestReportTemplateFirst,
	projectReportCatalogRead,
	projectReportReads,
	renderReportLayout,
	summarizeSiteSustainability,
	type ReportCatalogInput,
	type ReportDataInput,
	type ReportKind,
	type ReportLocale
} from './+service.ts';

type DocScenario = 'sustain_en' | 'compliance_zh' | 'missing_tpl' | 'invalid_body';
type FormatCase = 'ok' | 'bad_layout' | 'bad_artwork';

let docScenario: DocScenario = 'sustain_en';
let formatCase: FormatCase = 'ok';

export function setDocScenario(next: DocScenario) {
	docScenario = next;
}

export function setFormatCase(next: FormatCase) {
	formatCase = next;
}

const VALID_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
const BAD_PNG = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);

function makeAnswer(
	kind: ReportKind,
	locale: ReportLocale,
	tpl: 'published' | 'missing' | 'invalid_body'
): ReportDataInput<string, string> {
	return {
		projects: {
			rows: [
				{
					project_name: 'Marina <Tower>',
					project_number: 'PRJ-01',
					client_id: { company_name: 'Client Co', full_name: 'Client Co' },
					project_manager: { name: 'PM Lin' },
					address: '10 Marina Blvd',
					bca_project_ref: 'BCA-2026',
					bim_version: 'v2',
					gfa_m2: '1000',
					building_typology: 'non_residential',
					green_mark_target: 'platinum',
					sustainability_assessor: 'GMAP Tan',
					submission_gateway: 'design',
					qualified_person: 'QP Lim',
					bim_manager: 'BM Ng',
					bep_version: 'BEP-1',
					conquas_band_target: '1',
					bim_file: null,
					bim_summary: {
						schema: 'IFC4',
						asset_count: 10,
						storey_count: 2,
						storeys: ['L1', 'L2']
					},
					bim_compliance: {
						checked_at: '2026-01-15T00:00:00Z',
						total_rules: 1,
						pass_count: 0,
						warn_count: 0,
						fail_count: 1,
						score_pct: 0,
						findings: [
							{
								rule_code: 'R1',
								rule_name: 'Door width',
								authority: 'bca',
								severity: 'error',
								status: 'fail',
								actual: '700mm',
								expected: '>= 850mm',
								affected_count: 2
							}
						]
					}
				}
			]
		},
		cost_estimates: {
			rows: [
				{
					status: 'draft',
					bim_assets: [
						{
							asset_key: 'CONC::L1',
							ifc_class: 'IFCSLAB',
							classification: 'Concrete Slab',
							discipline: 'structural',
							storey: 'L1',
							element_count: 1,
							measured_qty: '10',
							unit: 'm3',
							quantity_basis: 'volume',
							matrix_code: 'CONC',
							unit_rate: '100',
							waste_factor_pct: '0',
							priced_qty: '10',
							amount: '1000',
							carbon_factor: '300',
							carbon: '3000',
							status: 'matched'
						}
					]
				}
			]
		},
		adhoc_costs: {
			rows: [
				{
					status: 'approved',
					qty: '2',
					catalog_item_id: 'item_1'
				}
			]
		},
		sustainability_logs: {
			rows: [
				{
					reporting_period: { from: '2026-01-01', to: '2026-01-31' },
					electricity_kwh: '100',
					diesel_litres: '10',
					transport_tco2e: '1.5',
					water_m3: '20',
					newater_m3: '5',
					waste_generated_t: '10',
					waste_diverted_t: '8',
					waste_hazardous_t: '0',
					notes: 'OK'
				}
			]
		},
		sop_rules: {
			rows: [
				{
					code: 'R1',
					metric: 'min_width_mm',
					threshold_num: '850',
					ifc_classes: ['IFCDOOR']
				}
			]
		},
		report_templates: {
			rows:
				tpl === 'missing'
					? []
					: [
							{
								id: 'tpl_2',
								kind,
								locale,
								status: 'published',
								version: '2',
								title: 'Report v2',
								standard_ref: 'BCA',
								body:
									tpl === 'invalid_body'
										? 'No report placeholder'
										: 'Intro {reference}\n{report}\nDone',
								print_layout: null,
								letterhead: null,
								company_stamp: null
							}
						]
		}
	};
}

const CATALOG: ReportCatalogInput<string> = {
	rows: [
		{
			id: 'item_1',
			code: 'CONC',
			name: 'Concrete',
			discipline: 'structural',
			unit: 'm3',
			carbon_factor: '300',
			carbon_stage: 'a1_a3',
			epd_reference: 'EPD-1',
			recycled_content_pct: '20'
		}
	]
};

/** Template sorting, query builders, report HTML escaping, layout errors, and PNG artwork guards hold across all states. */
export function reportDocumentGenerationSound() {
	if (BCA_CARBON_BASELINES['non_residential'] !== 1000) return false;

	const ordered = [
		{ id: 't1', version: '1' },
		{ id: 't2', version: '2' },
		{ id: 't3', version: '2' }
	].sort(newestReportTemplateFirst);
	if (ordered[0]?.id !== 't3' || ordered[1]?.id !== 't2') return false;

	const reads = projectReportReads('proj_1');
	if (reads.projects.limit !== 1) return false;

	const kind: ReportKind =
		docScenario === 'compliance_zh' ? 'compliance_report' : 'sustainability_report';
	const locale: ReportLocale = docScenario === 'compliance_zh' ? 'zh' : 'en';
	const tplState =
		docScenario === 'missing_tpl'
			? 'missing'
			: docScenario === 'invalid_body'
				? 'invalid_body'
				: 'published';

	const answer = makeAnswer(kind, locale, tplState);
	const catRead = projectReportCatalogRead(answer);
	if (catRead.name !== 'carbon') return false;

	const site = summarizeSiteSustainability(answer.sustainability_logs.rows);
	if (site.waste_diversion_pct !== '80') return false;

	const built = buildProjectReportDocument(answer, CATALOG, kind, locale, '2026-02-01');
	if (tplState === 'missing') {
		if (built.ok || built.message !== 'errors.report_template_unpublished') return false;
	} else if (tplState === 'invalid_body') {
		if (built.ok || built.message !== 'errors.report_template_invalid') return false;
	} else {
		if (!built.ok) return false;
		if (built.document.fallback_html.includes('Marina <Tower>')) return false;
		if (!built.document.fallback_html.includes('Marina &lt;Tower&gt;')) return false;
		const withArt = applyFallbackArtwork(
			built.document.fallback_html,
			'data:image/png;base64,AA==',
			'data:image/png;base64,BB=='
		);
		if (!withArt.includes('Company letterhead') || !withArt.includes('Company stamp')) return false;
	}

	if (formatCase === 'ok') {
		const layout = renderReportLayout(
			'<h1>{{title}}</h1>{{#rows}}<p>{{name}}</p>{{/rows}}',
			{ title: '<X>' },
			{ rows: [{ name: 'A&B' }] }
		);
		if (!layout.ok || !layout.html.includes('&lt;X&gt;') || !layout.html.includes('A&amp;B')) {
			return false;
		}
		return isValidPngArtwork(VALID_PNG);
	}
	if (formatCase === 'bad_layout') {
		return (
			!renderReportLayout('{{missing}}', {}, {}).ok &&
			!renderReportLayout('{{#missing}}{{/missing}}', {}, {}).ok &&
			!renderReportLayout('{{#rows}}unclosed', {}, { rows: [] }).ok
		);
	}
	return !isValidPngArtwork(BAD_PNG) && !isValidPngArtwork(VALID_PNG, 8);
}
