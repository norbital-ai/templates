import type { Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import type { BimTakeoffLine } from '../bim/schema.js';
import {
	HUNDRED,
	ONE,
	ZERO,
	clampPct,
	divSafe,
	formatTrimmed,
	moneyStr,
	nonNegative,
	pctOf,
	roundHalf,
	toDecimal,
	type DecimalLike
} from './decimal.js';
import type { PricedLineInput } from './lines.js';

type ContractDirection = Row<'contracts'>['direction'];
type ContractType = Row<'contracts'>['contract_type'];
type ContractStatus = Row<'contracts'>['status'];
type DocumentType = Row<'commercial_documents'>['doc_type'];
type DocumentDirection = Row<'commercial_documents'>['direction'];
type DocumentStatus = Row<'commercial_documents'>['status'];
type AdhocCostStatus = Row<'adhoc_costs'>['status'];
type TakeoffStatus = BimTakeoffLine['status'];

export const SG_GRID_FACTOR_KG_PER_KWH = BigDecimal.fromStringUnsafe('0.4057');
export const DIESEL_FACTOR_KG_PER_LITRE = BigDecimal.fromStringUnsafe('2.68');
const THOUSAND = BigDecimal.fromBigInt(1000n);

export const UNALLOCATED_CODE = 'UNALLOCATED';

export type CommercialSummary = {
	readonly original_contract_sum: string;
	readonly upstream_variations: string;
	readonly revised_contract_sum: string;
	readonly committed_downstream: string;
	readonly downstream_variations: string;
	readonly projected_margin: string;
	readonly projected_margin_pct: string;
	readonly overall_progress_pct: string;
	readonly gross_work_done: string;
	readonly retention_held: string;
	readonly retention_cap_amount: string;
	readonly net_cumulative_value: string;
	readonly previous_certified: string;
	readonly net_claimable_now: string;
	readonly estimated_tax: string;
	readonly net_claimable_with_tax: string;
};

const IN_FORCE = new Set<ContractStatus>(['active', 'completed']);

export const STANDING = [
	'issued',
	'verified',
	'certified',
	'paid'
] as const satisfies readonly DocumentStatus[];
const standing = new Set<DocumentStatus>(STANDING);

export function certifiedNetOfTax(
	certifiedAmount: DecimalLike,
	taxRate: DecimalLike
): BigDecimal.BigDecimal {
	const certified = nonNegative(toDecimal(certifiedAmount));
	const rate = nonNegative(toDecimal(taxRate));
	if (BigDecimal.isZero(rate)) return roundHalf(certified, 2);
	return roundHalf(divSafe(certified, BigDecimal.sum(ONE, divSafe(rate, HUNDRED))), 2);
}

export function computeLeafTaskProgress(
	tasks: readonly {
		readonly wbs_path: string | null | undefined;
		readonly progress_pct: DecimalLike;
	}[]
): { readonly total: string; readonly tasks: number; readonly avg_pct: string } {
	const parentPaths = new Set<string>();
	for (const t of tasks) {
		const raw = t.wbs_path?.trim();
		if (!raw) continue;
		let dot = raw.lastIndexOf('.');
		while (dot > 0) {
			parentPaths.add(raw.slice(0, dot));
			dot = raw.lastIndexOf('.', dot - 1);
		}
	}
	let total = ZERO;
	let count = 0;
	for (const t of tasks) {
		const raw = t.wbs_path?.trim();
		if (raw && parentPaths.has(raw)) continue;
		total = BigDecimal.sum(total, clampPct(toDecimal(t.progress_pct)));
		count += 1;
	}
	const avg = count > 0 ? clampPct(divSafe(total, BigDecimal.fromBigInt(BigInt(count)))) : ZERO;
	return {
		total: formatTrimmed(total, 1),
		tasks: count,
		avg_pct: formatTrimmed(avg, 1)
	};
}

export function computeProjectCommercial(input: {
	readonly contracts: readonly {
		readonly direction: ContractDirection;
		readonly contract_type: ContractType;
		readonly value: DecimalLike;
	}[];
	readonly client:
		| {
				readonly retention_rate: DecimalLike;
				readonly retention_cap_rate: DecimalLike;
				readonly tax_rate: DecimalLike;
		  }
		| undefined;
	readonly progress: { readonly total: DecimalLike; readonly tasks: number };
	readonly claimedNetOfTax: {
		readonly certified: readonly DecimalLike[];
		readonly pending: readonly DecimalLike[];
	};
}): CommercialSummary {
	let upstreamBase = ZERO;
	let upstreamVars = ZERO;
	let downstreamBase = ZERO;
	let downstreamVars = ZERO;

	for (const c of input.contracts) {
		const val = toDecimal(c.value);
		const isVo = c.contract_type === 'variation_order';
		if (c.direction === 'upstream') {
			if (isVo) upstreamVars = BigDecimal.sum(upstreamVars, val);
			else upstreamBase = BigDecimal.sum(upstreamBase, val);
		} else if (isVo) {
			downstreamVars = BigDecimal.sum(downstreamVars, val);
		} else {
			downstreamBase = BigDecimal.sum(downstreamBase, val);
		}
	}

	const main = input.client;
	const revised = BigDecimal.sum(upstreamBase, upstreamVars);
	const downstream = BigDecimal.sum(downstreamBase, downstreamVars);
	const margin = BigDecimal.subtract(revised, downstream);
	const marginPct = BigDecimal.isPositive(revised)
		? BigDecimal.multiply(divSafe(margin, revised), HUNDRED)
		: ZERO;

	const progressPct = clampPct(
		divSafe(toDecimal(input.progress.total), BigDecimal.fromBigInt(BigInt(input.progress.tasks)))
	);

	const grossWorkDone = pctOf(nonNegative(revised), progressPct);
	const retentionRate = main ? nonNegative(toDecimal(main.retention_rate)) : ZERO;
	const retentionCapRate = main ? nonNegative(toDecimal(main.retention_cap_rate)) : ZERO;
	const retentionCapAmt = pctOf(nonNegative(revised), retentionCapRate);
	const rawRetention = pctOf(grossWorkDone, retentionRate);
	const retentionHeld = BigDecimal.isPositive(retentionCapRate)
		? BigDecimal.min(rawRetention, retentionCapAmt)
		: rawRetention;
	const netCumulative = BigDecimal.subtract(grossWorkDone, retentionHeld);

	const total = (values: readonly DecimalLike[]) =>
		values.reduce<BigDecimal.BigDecimal>((acc, v) => BigDecimal.sum(acc, toDecimal(v)), ZERO);
	const previousCertified = total(input.claimedNetOfTax.certified);
	const previousValued = BigDecimal.sum(previousCertified, total(input.claimedNetOfTax.pending));

	const claimableNow = nonNegative(BigDecimal.subtract(netCumulative, previousValued));
	const tax = pctOf(claimableNow, main ? nonNegative(toDecimal(main.tax_rate)) : ZERO);

	return {
		original_contract_sum: moneyStr(upstreamBase),
		upstream_variations: moneyStr(upstreamVars),
		revised_contract_sum: moneyStr(revised),
		committed_downstream: moneyStr(downstream),
		downstream_variations: moneyStr(downstreamVars),
		projected_margin: moneyStr(margin),
		projected_margin_pct: formatTrimmed(marginPct, 1),
		overall_progress_pct: formatTrimmed(progressPct, 1),
		gross_work_done: moneyStr(grossWorkDone),
		retention_held: moneyStr(retentionHeld),
		retention_cap_amount: moneyStr(retentionCapAmt),
		net_cumulative_value: moneyStr(netCumulative),
		previous_certified: moneyStr(previousCertified),
		net_claimable_now: moneyStr(claimableNow),
		estimated_tax: moneyStr(tax),
		net_claimable_with_tax: moneyStr(BigDecimal.sum(claimableNow, tax))
	};
}

export type CatalogCashflowRow = {
	readonly code: string;
	readonly name: string;
	readonly source: 'bim_asset' | 'adhoc_catalog' | 'unallocated';
	readonly unit: string;
	readonly estimated_budget: string;
	readonly so_value: string;
	readonly po_committed: string;
	readonly delivered_value: string;
	readonly invoiced_outflow: string;
	readonly paid_outflow: string;
	readonly budget_variance: string;
	readonly net: string;
};

export function computeCatalogCashflowBreakdown(input: {
	readonly bim_assets: readonly {
		readonly matrix_code?: string | null;
		readonly classification: string;
		readonly unit: string;
		readonly amount: DecimalLike;
		readonly status: TakeoffStatus;
	}[];
	readonly adhoc_costs: readonly {
		readonly status: AdhocCostStatus;
		readonly catalog_code: string | null;
		readonly catalog_name: string | null;
		readonly title: string;
		readonly unit: string;
		readonly amount: DecimalLike;
	}[];
	readonly contracts: readonly {
		readonly id?: string;
		readonly direction: ContractDirection;
		readonly status: ContractStatus;
		readonly contract_value?: DecimalLike;
		readonly lines?: readonly PricedLineInput[] | null;
	}[];
	readonly documents: readonly {
		readonly doc_type: DocumentType;
		readonly direction: DocumentDirection;
		readonly status: DocumentStatus;
		readonly contract_id?: string | null;
		readonly subtotal?: DecimalLike;
		readonly lines?: readonly PricedLineInput[] | null;
	}[];
}): {
	readonly rows: readonly CatalogCashflowRow[];
	readonly total_estimated_budget: string;
	readonly total_adhoc_costs: string;
	readonly total_so_value: string;
	readonly total_po_committed: string;
	readonly total_invoiced_outflow: string;
	readonly total_paid_outflow: string;
} {
	type Acc = {
		code: string;
		name: string;
		source: 'bim_asset' | 'adhoc_catalog' | 'unallocated';
		unit: string;
		estimated: BigDecimal.BigDecimal;
		so: BigDecimal.BigDecimal;
		po: BigDecimal.BigDecimal;
		delivered: BigDecimal.BigDecimal;
		invoicedOut: BigDecimal.BigDecimal;
		paidOut: BigDecimal.BigDecimal;
	};
	const byCode = new Map<string, Acc>();
	const ensure = (
		code: string,
		name: string,
		source: 'bim_asset' | 'adhoc_catalog' | 'unallocated',
		unit: string
	): Acc => {
		let acc = byCode.get(code);
		if (!acc) {
			acc = {
				code,
				name,
				source,
				unit,
				estimated: ZERO,
				so: ZERO,
				po: ZERO,
				delivered: ZERO,
				invoicedOut: ZERO,
				paidOut: ZERO
			};
			byCode.set(code, acc);
		}
		return acc;
	};
	const ensureUnallocated = () =>
		ensure(UNALLOCATED_CODE, 'Unallocated (Lump Sum)', 'unallocated', 'ls');

	for (const line of input.bim_assets) {
		if (!line.matrix_code || line.status === 'unmatched') continue;
		const acc = ensure(line.matrix_code, line.classification, 'bim_asset', line.unit);
		acc.estimated = BigDecimal.sum(acc.estimated, toDecimal(line.amount));
	}

	let totalAdhoc = ZERO;
	for (const cost of input.adhoc_costs) {
		if (cost.status !== 'approved' && cost.status !== 'incurred') continue;
		const amt = toDecimal(cost.amount);
		totalAdhoc = BigDecimal.sum(totalAdhoc, amt);
		const acc = ensure(
			cost.catalog_code ?? 'ADHOC',
			cost.catalog_name ?? cost.title,
			'adhoc_catalog',
			cost.unit
		);
		acc.estimated = BigDecimal.sum(acc.estimated, amt);
		acc.po = BigDecimal.sum(acc.po, amt);
		if (cost.status === 'incurred') {
			acc.invoicedOut = BigDecimal.sum(acc.invoicedOut, amt);
			acc.paidOut = BigDecimal.sum(acc.paidOut, amt);
		}
	}

	const inForceContractIds = new Set<string>();
	for (const ctr of input.contracts) {
		if (!IN_FORCE.has(ctr.status)) continue;
		if (ctr.id) inForceContractIds.add(ctr.id);
		const pricedLines = (ctr.lines ?? []).filter((l) => Boolean(l.code));
		if (pricedLines.length > 0) {
			for (const line of pricedLines) {
				const acc = ensure(line.code, line.description, line.source ?? 'bim_asset', line.unit);
				const amt = toDecimal(line.amount);
				if (ctr.direction === 'upstream') acc.so = BigDecimal.sum(acc.so, amt);
				else acc.po = BigDecimal.sum(acc.po, amt);
			}
		} else if (ctr.contract_value != null) {
			const amt = toDecimal(ctr.contract_value);
			if (!BigDecimal.isZero(amt)) {
				const acc = ensureUnallocated();
				if (ctr.direction === 'upstream') acc.so = BigDecimal.sum(acc.so, amt);
				else acc.po = BigDecimal.sum(acc.po, amt);
			}
		}
	}

	const applyDocAmount = (
		acc: Acc,
		doc: {
			readonly doc_type: DocumentType;
			readonly direction: DocumentDirection;
			readonly status: DocumentStatus;
			readonly contract_id?: string | null;
		},
		raw: BigDecimal.BigDecimal
	) => {
		const amt = doc.doc_type === 'credit_note' ? BigDecimal.negate(BigDecimal.abs(raw)) : raw;
		if (doc.doc_type === 'purchase_order') {
			const coveredByContract = doc.contract_id != null && inForceContractIds.has(doc.contract_id);
			if (!coveredByContract) {
				if (doc.direction === 'inflow') acc.so = BigDecimal.sum(acc.so, amt);
				else acc.po = BigDecimal.sum(acc.po, amt);
			}
		} else if (doc.doc_type === 'delivery_order') {
			acc.delivered = BigDecimal.sum(acc.delivered, amt);
		} else if (
			doc.direction === 'outflow' &&
			(doc.doc_type === 'invoice' || doc.doc_type === 'credit_note')
		) {
			acc.invoicedOut = BigDecimal.sum(acc.invoicedOut, amt);
			if (doc.status === 'paid') acc.paidOut = BigDecimal.sum(acc.paidOut, amt);
		}
	};

	for (const doc of input.documents) {
		if (!standing.has(doc.status)) continue;
		const pricedLines = (doc.lines ?? []).filter((l) => Boolean(l.code));
		if (pricedLines.length > 0) {
			for (const line of pricedLines) {
				const acc = ensure(line.code, line.description, line.source ?? 'bim_asset', line.unit);
				applyDocAmount(acc, doc, toDecimal(line.amount));
			}
		} else if (doc.subtotal != null) {
			const raw = toDecimal(doc.subtotal);
			if (!BigDecimal.isZero(raw)) {
				const needsBucket =
					doc.doc_type === 'purchase_order'
						? doc.contract_id == null || !inForceContractIds.has(doc.contract_id)
						: doc.doc_type === 'delivery_order' ||
							(doc.direction === 'outflow' &&
								(doc.doc_type === 'invoice' || doc.doc_type === 'credit_note'));
				if (needsBucket) {
					applyDocAmount(ensureUnallocated(), doc, raw);
				}
			}
		}
	}

	let totalEstimated = ZERO;
	let totalSo = ZERO;
	let totalPo = ZERO;
	let totalInvoiced = ZERO;
	let totalPaid = ZERO;
	const rows: CatalogCashflowRow[] = [...byCode.values()]
		.sort((a, b) => {
			if (a.code === UNALLOCATED_CODE) return 1;
			if (b.code === UNALLOCATED_CODE) return -1;
			return a.code.localeCompare(b.code);
		})
		.map((a) => {
			totalEstimated = BigDecimal.sum(totalEstimated, a.estimated);
			totalSo = BigDecimal.sum(totalSo, a.so);
			totalPo = BigDecimal.sum(totalPo, a.po);
			totalInvoiced = BigDecimal.sum(totalInvoiced, a.invoicedOut);
			totalPaid = BigDecimal.sum(totalPaid, a.paidOut);
			return {
				code: a.code,
				name: a.name,
				source: a.source,
				unit: a.unit,
				estimated_budget: moneyStr(a.estimated),
				so_value: moneyStr(a.so),
				po_committed: moneyStr(a.po),
				delivered_value: moneyStr(a.delivered),
				invoiced_outflow: moneyStr(a.invoicedOut),
				paid_outflow: moneyStr(a.paidOut),
				budget_variance: moneyStr(BigDecimal.subtract(a.estimated, a.po)),
				net: moneyStr(BigDecimal.subtract(a.so, a.po))
			};
		});

	return {
		rows,
		total_estimated_budget: moneyStr(totalEstimated),
		total_adhoc_costs: moneyStr(totalAdhoc),
		total_so_value: moneyStr(totalSo),
		total_po_committed: moneyStr(totalPo),
		total_invoiced_outflow: moneyStr(totalInvoiced),
		total_paid_outflow: moneyStr(totalPaid)
	};
}

export type CarbonRow = {
	readonly code: string;
	readonly name: string;
	readonly source: 'bim_asset' | 'adhoc_catalog';
	readonly discipline: string;
	readonly unit: string;
	readonly quantity: string;
	readonly carbon_factor: string;
	readonly carbon: string;
};

export function computeProjectCarbon(input: {
	readonly bim_assets: readonly {
		readonly matrix_code?: string | null;
		readonly classification: string;
		readonly discipline: string;
		readonly unit: string;
		readonly priced_qty: DecimalLike;
		readonly carbon_factor: DecimalLike;
		readonly carbon: DecimalLike;
		readonly status: TakeoffStatus;
	}[];
	readonly adhoc_costs: readonly {
		readonly status: AdhocCostStatus;
		readonly qty: DecimalLike;
		readonly item: {
			readonly code: string;
			readonly name: string;
			readonly discipline: string;
			readonly unit: string;
			readonly carbon_factor: DecimalLike;
		} | null;
	}[];
}): {
	readonly rows: readonly CarbonRow[];
	readonly model: string;
	readonly other: string;
	readonly total: string;
	readonly uncounted: number;
} {
	type Acc = Omit<CarbonRow, 'quantity' | 'carbon'> & {
		quantity: BigDecimal.BigDecimal;
		carbon: BigDecimal.BigDecimal;
	};
	const byCode = new Map<string, Acc>();
	let model = ZERO;
	let other = ZERO;
	let uncounted = 0;
	const add = (
		line: Omit<CarbonRow, 'quantity' | 'carbon'>,
		qty: DecimalLike,
		carbon: BigDecimal.BigDecimal
	) => {
		const acc = byCode.get(line.code) ?? { ...line, quantity: ZERO, carbon: ZERO };
		acc.quantity = BigDecimal.sum(acc.quantity, toDecimal(qty));
		acc.carbon = BigDecimal.sum(acc.carbon, carbon);
		byCode.set(line.code, acc);
	};

	for (const line of input.bim_assets) {
		const factor = toDecimal(line.carbon_factor);
		if (!line.matrix_code || line.status === 'unmatched' || !BigDecimal.isPositive(factor)) {
			uncounted += 1;
			continue;
		}
		const carbon = toDecimal(line.carbon);
		model = BigDecimal.sum(model, carbon);
		add(
			{
				code: line.matrix_code,
				name: line.classification,
				source: 'bim_asset',
				discipline: line.discipline,
				unit: line.unit,
				carbon_factor: formatTrimmed(factor, 3)
			},
			line.priced_qty,
			carbon
		);
	}

	for (const cost of input.adhoc_costs) {
		if (cost.status === 'cancelled') continue;
		const factor = toDecimal(cost.item?.carbon_factor);
		if (!cost.item || !BigDecimal.isPositive(factor)) {
			uncounted += 1;
			continue;
		}
		const carbon = BigDecimal.multiply(nonNegative(toDecimal(cost.qty)), factor);
		other = BigDecimal.sum(other, carbon);
		add(
			{
				code: cost.item.code,
				name: cost.item.name,
				source: 'adhoc_catalog',
				discipline: cost.item.discipline,
				unit: cost.item.unit,
				carbon_factor: formatTrimmed(factor, 3)
			},
			cost.qty,
			carbon
		);
	}

	return {
		rows: [...byCode.values()]
			.sort((a, b) => BigDecimal.Order(b.carbon, a.carbon))
			.map((r) => ({
				...r,
				quantity: formatTrimmed(r.quantity, 3),
				carbon: formatTrimmed(r.carbon, 2)
			})),
		model: formatTrimmed(model, 2),
		other: formatTrimmed(other, 2),
		total: formatTrimmed(BigDecimal.sum(model, other), 2),
		uncounted
	};
}

export type SiteSustainabilityTotals = {
	readonly electricity_kwh: string;
	readonly diesel_litres: string;
	readonly scope1_tco2e: string;
	readonly scope2_tco2e: string;
	readonly transport_tco2e: string;
	readonly a4_a5_tco2e: string;
	readonly site_emissions_kg: string;
	readonly water_m3: string;
	readonly newater_m3: string;
	readonly newater_pct: string;
	readonly waste_generated_t: string;
	readonly waste_diverted_t: string;
	readonly waste_hazardous_t: string;
	readonly waste_diversion_pct: string | null;
};

export function computeSiteEmissions(
	logs: readonly {
		readonly electricity_kwh?: DecimalLike;
		readonly diesel_litres?: DecimalLike;
		readonly transport_tco2e?: DecimalLike;
		readonly water_m3?: DecimalLike;
		readonly newater_m3?: DecimalLike;
		readonly waste_generated_t?: DecimalLike;
		readonly waste_diverted_t?: DecimalLike;
		readonly waste_hazardous_t?: DecimalLike;
	}[]
): SiteSustainabilityTotals {
	let electricityKwh = ZERO;
	let dieselLitres = ZERO;
	let transportT = ZERO;
	let waterM3 = ZERO;
	let newaterM3 = ZERO;
	let wasteGenT = ZERO;
	let wasteDivT = ZERO;
	let wasteHazT = ZERO;

	for (const log of logs) {
		electricityKwh = BigDecimal.sum(electricityKwh, nonNegative(toDecimal(log.electricity_kwh)));
		dieselLitres = BigDecimal.sum(dieselLitres, nonNegative(toDecimal(log.diesel_litres)));
		transportT = BigDecimal.sum(transportT, nonNegative(toDecimal(log.transport_tco2e)));
		waterM3 = BigDecimal.sum(waterM3, nonNegative(toDecimal(log.water_m3)));
		newaterM3 = BigDecimal.sum(newaterM3, nonNegative(toDecimal(log.newater_m3)));
		wasteGenT = BigDecimal.sum(wasteGenT, nonNegative(toDecimal(log.waste_generated_t)));
		wasteDivT = BigDecimal.sum(wasteDivT, nonNegative(toDecimal(log.waste_diverted_t)));
		wasteHazT = BigDecimal.sum(wasteHazT, nonNegative(toDecimal(log.waste_hazardous_t)));
	}

	const scope1Kg = BigDecimal.multiply(dieselLitres, DIESEL_FACTOR_KG_PER_LITRE);
	const scope2Kg = BigDecimal.multiply(electricityKwh, SG_GRID_FACTOR_KG_PER_KWH);
	const transportKg = BigDecimal.multiply(transportT, THOUSAND);
	const siteKg = BigDecimal.sum(BigDecimal.sum(scope1Kg, scope2Kg), transportKg);
	const scope1T = divSafe(scope1Kg, THOUSAND);
	const scope2T = divSafe(scope2Kg, THOUSAND);
	const a4a5T = divSafe(siteKg, THOUSAND);
	const diversionPct = BigDecimal.isPositive(wasteGenT)
		? formatTrimmed(BigDecimal.multiply(divSafe(wasteDivT, wasteGenT), HUNDRED), 1)
		: null;
	const newaterPct = BigDecimal.isPositive(waterM3)
		? BigDecimal.multiply(divSafe(newaterM3, waterM3), HUNDRED)
		: ZERO;

	return {
		electricity_kwh: formatTrimmed(electricityKwh, 1),
		diesel_litres: formatTrimmed(dieselLitres, 1),
		scope1_tco2e: formatTrimmed(scope1T, 2),
		scope2_tco2e: formatTrimmed(scope2T, 2),
		transport_tco2e: formatTrimmed(transportT, 2),
		a4_a5_tco2e: formatTrimmed(a4a5T, 2),
		site_emissions_kg: formatTrimmed(siteKg, 2),
		water_m3: formatTrimmed(waterM3, 1),
		newater_m3: formatTrimmed(newaterM3, 1),
		newater_pct: formatTrimmed(newaterPct, 1),
		waste_generated_t: formatTrimmed(wasteGenT, 2),
		waste_diverted_t: formatTrimmed(wasteDivT, 2),
		waste_hazardous_t: formatTrimmed(wasteHazT, 2),
		waste_diversion_pct: diversionPct
	};
}
