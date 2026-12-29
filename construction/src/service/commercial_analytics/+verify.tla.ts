// Direct-import formal verification of payment claim retention caps, tax stripping, WBS leaf progress, cashflow, carbon, and site emissions.
import { moneyStr } from '../decimal/+service.ts';
import {
	certifiedNetOfTax,
	computeCatalogCashflowBreakdown,
	computeLeafTaskProgress,
	computeProjectCarbon,
	computeProjectCommercial,
	computeSiteEmissions
} from './+service.ts';

type ProgressBucket = 0 | 50 | 100;
type PriorClaim = '0' | '400' | '1000';

let progressBucket: ProgressBucket = 50;
let priorClaim: PriorClaim = '0';

export function setAnalyticsCase(pb: ProgressBucket, pc: PriorClaim) {
	progressBucket = pb;
	priorClaim = pc;
}

/** Progress claims strip GST, cap retention, never go negative, count only WBS leaves, and sum carbon/emissions cleanly. */
export function commercialAnalyticsSound() {
	const netCert = certifiedNetOfTax('109.00', '9');
	if (moneyStr(netCert) !== '100.00') return false;

	const leaf = computeLeafTaskProgress([
		{ wbs_path: '1', progress_pct: '100' },
		{ wbs_path: '1.1', progress_pct: String(progressBucket) },
		{ wbs_path: '1.2', progress_pct: String(progressBucket) }
	]);
	if (leaf.tasks !== 2 || leaf.avg_pct !== String(progressBucket)) return false;

	const summary = computeProjectCommercial({
		contracts: [
			{ direction: 'upstream', contract_type: 'main_contract', value: '1000.00' },
			{ direction: 'downstream', contract_type: 'subcontract', value: '700.00' }
		],
		client: { retention_rate: '10', retention_cap_rate: '5', tax_rate: '9' },
		progress: { total: leaf.total, tasks: leaf.tasks },
		claimedNetOfTax: { certified: [priorClaim], pending: [] }
	});
	if (summary.projected_margin !== '300.00') return false;
	if (Number(summary.retention_held) > 50) return false;
	if (Number(summary.net_claimable_now) < 0) return false;

	const cash = computeCatalogCashflowBreakdown({
		bim_assets: [
			{
				matrix_code: 'CONC',
				classification: 'Concrete',
				unit: 'm3',
				amount: '500',
				status: 'matched'
			}
		],
		adhoc_costs: [
			{
				status: 'incurred',
				catalog_code: 'SITE',
				catalog_name: 'Site',
				title: 'Site',
				unit: 'ls',
				amount: '100'
			}
		],
		contracts: [{ id: 'c1', direction: 'upstream', status: 'active', contract_value: '1000' }],
		documents: [
			{ doc_type: 'invoice', direction: 'outflow', status: 'paid', subtotal: '200' },
			{ doc_type: 'credit_note', direction: 'outflow', status: 'paid', subtotal: '50' }
		]
	});
	if (cash.total_invoiced_outflow !== '250.00' || cash.total_paid_outflow !== '250.00')
		return false;

	const carbon = computeProjectCarbon({
		bim_assets: [
			{
				matrix_code: 'CONC',
				classification: 'Concrete',
				discipline: 'structural',
				unit: 'm3',
				priced_qty: '10',
				carbon_factor: '300',
				carbon: '3000',
				status: 'matched'
			}
		],
		adhoc_costs: []
	});
	if (carbon.total !== '3000') return false;

	const emissions = computeSiteEmissions([
		{
			electricity_kwh: '1000',
			diesel_litres: '100',
			water_m3: '100',
			newater_m3: '25',
			waste_generated_t: '10',
			waste_diverted_t: '8'
		}
	]);
	return emissions.waste_diversion_pct === '80' && emissions.newater_pct === '25';
}
