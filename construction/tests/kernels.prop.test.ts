import { BigDecimal, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import {
	certifiedNetOfTax,
	computeCatalogCashflowBreakdown,
	computeLeafTaskProgress,
	computeProjectCommercial,
	computeSiteEmissions
} from '../src/lib/commercial/analytics.js';
import { moneyStr, roundHalf, toDecimal, ZERO } from '../src/lib/commercial/decimal.js';
import { computeDocumentTotals } from '../src/lib/commercial/lines.js';
import {
	reconcileThreeWayMatchGroup,
	reconcileThreeWayMatchGroups,
	type MatchChildInput,
	type MatchParentSummary
} from '../src/lib/commercial/match.js';
import { DEFAULT_MATERIAL_DENSITIES } from '../src/lib/bim/config.js';
import { evaluateComplianceRules, validateSopRule } from '../src/lib/bim/compliance.js';
import { priceLineCalc, recomputeTakeoffLine } from '../src/lib/bim/pricing.js';
import type { BimTakeoffLine, ExtractedBimModel } from '../src/lib/bim/schema.js';
import {
	parseMsProjectXml,
	parsePrimaveraXer
} from '../src/data/model/projects/tasks/schedule-parsers.js';
import { evidentProject } from '../src/data/model/project_messages/intake-pure.js';
import { fixtureId } from './test-runtime.js';

const SEED = 20260615;
const OPT = { arbitrary: { seed: SEED, runs: 60 } } as const;

const PosCents = Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 500_000_00 }));
const SmallCents = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200_000_00 }));
const RatePct = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 25 }));
const CapPct = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }));
const ProgressPct = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));

const centsToMoney = (cents: number): string => moneyStr(BigDecimal.make(BigInt(cents), 2));

const decimalEq = (a: string, b: string): boolean => BigDecimal.equals(toDecimal(a), toDecimal(b));

it.prop(
	'multi-claim progression conserves net cumulative valuation with zero GST double-deduction',
	{
		contractCents: PosCents,
		taxRate: RatePct,
		retentionRate: RatePct,
		retentionCapRate: CapPct,
		deltas: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 35 }))).check(
			Schema.isMinLength(2),
			Schema.isMaxLength(6)
		),
		asCertified: Schema.Array(Schema.Boolean).check(Schema.isMinLength(6), Schema.isMaxLength(6))
	},
	({ contractCents, taxRate, retentionRate, retentionCapRate, deltas, asCertified }) => {
		const contractValue = centsToMoney(contractCents);
		const client = {
			retention_rate: String(retentionRate),
			retention_cap_rate: String(retentionCapRate),
			tax_rate: String(taxRate)
		};

		let cumulativeProgress = 0;
		const certifiedNetHistory: string[] = [];
		const pendingNetHistory: string[] = [];
		let totalClaimedSubtotal = ZERO;

		for (let i = 0; i < deltas.length; i++) {
			cumulativeProgress = Math.min(100, cumulativeProgress + (deltas[i] ?? 0));
			const valuation = computeProjectCommercial({
				contracts: [
					{ direction: 'upstream', contract_type: 'main_contract', value: contractValue }
				],
				client,
				progress: { total: String(cumulativeProgress), tasks: 1 },
				claimedNetOfTax: { certified: certifiedNetHistory, pending: pendingNetHistory }
			});

			const claimSubtotal = valuation.net_claimable_now;
			totalClaimedSubtotal = BigDecimal.sum(totalClaimedSubtotal, toDecimal(claimSubtotal));

			const docTotals = computeDocumentTotals({
				lines: null,
				subtotal: claimSubtotal,
				tax_rate: String(taxRate),
				retention_amount: '0.00',
				certified_amount: null
			});

			if (asCertified[i]) {
				certifiedNetHistory.push(
					moneyStr(certifiedNetOfTax(docTotals.total_amount, String(taxRate)))
				);
			} else {
				pendingNetHistory.push(docTotals.subtotal);
			}
		}

		const oracle = computeProjectCommercial({
			contracts: [{ direction: 'upstream', contract_type: 'main_contract', value: contractValue }],
			client,
			progress: { total: String(cumulativeProgress), tasks: 1 },
			claimedNetOfTax: { certified: [], pending: [] }
		});
		const diff = BigDecimal.abs(
			BigDecimal.subtract(totalClaimedSubtotal, toDecimal(oracle.net_cumulative_value))
		);
		const maxDrift = BigDecimal.make(BigInt(deltas.length), 2);
		expect(BigDecimal.isLessThanOrEqualTo(diff, maxDrift)).toBe(true);
	},
	OPT
);

it.prop(
	'certifiedNetOfTax inverts GST addition within 1 cent for any subtotal and tax rate',
	{
		cents: SmallCents,
		taxRate: RatePct
	},
	({ cents, taxRate }) => {
		const subtotal = centsToMoney(cents);
		const totals = computeDocumentTotals({
			lines: null,
			subtotal,
			tax_rate: String(taxRate),
			retention_amount: '0.00',
			certified_amount: null
		});
		const recovered = certifiedNetOfTax(totals.total_amount, String(taxRate));
		const diff = BigDecimal.abs(BigDecimal.subtract(recovered, toDecimal(subtotal)));
		expect(BigDecimal.isLessThanOrEqualTo(diff, BigDecimal.make(1n, 2))).toBe(true);
	},
	OPT
);

it.prop(
	'computeLeafTaskProgress ignores WBS summary parents regardless of parent progress_pct',
	{
		parentPcts: Schema.Array(ProgressPct).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
		extraLeaves: Schema.Array(ProgressPct).check(Schema.isMaxLength(8))
	},
	({ parentPcts, extraLeaves }) => {
		const leaves = [
			...parentPcts.map((pct, i) => ({ wbs_path: `${i + 1}.1`, progress_pct: String(pct) })),
			...extraLeaves.map((pct, i) => ({
				wbs_path: `${(i % parentPcts.length) + 1}.${i + 2}`,
				progress_pct: String(pct)
			}))
		];
		const parents = parentPcts.map((pct, i) => ({
			wbs_path: String(i + 1),
			progress_pct: String((pct + 50) % 101)
		}));
		const withParents = computeLeafTaskProgress([...parents, ...leaves]);
		const leavesOnly = computeLeafTaskProgress(leaves);
		expect(withParents.tasks).toBe(leaves.length);
		expect(decimalEq(withParents.total, leavesOnly.total)).toBe(true);
	},
	OPT
);

it.prop(
	'computeDocumentTotals is idempotent on line-free documents and maintains net = total - retention',
	{
		subtotalCents: SmallCents,
		taxRate: RatePct,
		retentionCents: SmallCents
	},
	({ subtotalCents, taxRate, retentionCents }) => {
		const input = {
			lines: null,
			subtotal: centsToMoney(subtotalCents),
			tax_rate: String(taxRate),
			retention_amount: centsToMoney(retentionCents),
			certified_amount: null
		};
		const once = computeDocumentTotals(input);
		const twice = computeDocumentTotals({
			lines: null,
			subtotal: once.subtotal,
			tax_rate: String(taxRate),
			retention_amount: centsToMoney(retentionCents),
			certified_amount: null
		});
		expect(twice).toEqual(once);
		expect(BigDecimal.isGreaterThanOrEqualTo(toDecimal(once.tax_amount), ZERO)).toBe(true);
		const expectedNet = BigDecimal.subtract(
			toDecimal(once.total_amount),
			toDecimal(centsToMoney(retentionCents))
		);
		expect(decimalEq(once.net_amount, moneyStr(expectedNet))).toBe(true);
	},
	OPT
);

it.prop(
	'catalog cashflow conserves standalone POs, lump-sum contracts/invoices, and approved -> incurred ad-hoc commitments',
	{
		lumpUpstreamCents: PosCents,
		standalonePoCents: PosCents,
		lumpInvoiceCents: SmallCents,
		adhocCents: PosCents,
		draftAdhocCents: SmallCents
	},
	({ lumpUpstreamCents, standalonePoCents, lumpInvoiceCents, adhocCents, draftAdhocCents }) => {
		const baseInput = {
			bim_assets: [],
			contracts: [
				{
					direction: 'upstream' as const,
					status: 'active' as const,
					contract_value: centsToMoney(lumpUpstreamCents),
					lines: null
				}
			],
			documents: [
				{
					doc_type: 'purchase_order' as const,
					direction: 'outflow' as const,
					status: 'issued' as const,
					contract_id: null,
					subtotal: centsToMoney(standalonePoCents),
					lines: null
				},
				{
					doc_type: 'invoice' as const,
					direction: 'outflow' as const,
					status: 'issued' as const,
					contract_id: null,
					subtotal: centsToMoney(lumpInvoiceCents),
					lines: null
				}
			]
		};

		const approved = computeCatalogCashflowBreakdown({
			...baseInput,
			adhoc_costs: [
				{
					status: 'draft',
					catalog_code: 'GEN-TEMP',
					catalog_name: 'Draft Adhoc',
					title: 'Draft Adhoc',
					unit: 'ls',
					amount: centsToMoney(draftAdhocCents)
				},
				{
					status: 'approved',
					catalog_code: 'GEN-CRANE',
					catalog_name: 'Crane',
					title: 'Crane',
					unit: 'month',
					amount: centsToMoney(adhocCents)
				}
			]
		});

		const incurred = computeCatalogCashflowBreakdown({
			...baseInput,
			adhoc_costs: [
				{
					status: 'draft',
					catalog_code: 'GEN-TEMP',
					catalog_name: 'Draft Adhoc',
					title: 'Draft Adhoc',
					unit: 'ls',
					amount: centsToMoney(draftAdhocCents)
				},
				{
					status: 'incurred',
					catalog_code: 'GEN-CRANE',
					catalog_name: 'Crane',
					title: 'Crane',
					unit: 'month',
					amount: centsToMoney(adhocCents)
				}
			]
		});

		expect(decimalEq(approved.total_adhoc_costs, centsToMoney(adhocCents))).toBe(true);
		const expectedPo = BigDecimal.sum(
			toDecimal(centsToMoney(standalonePoCents)),
			toDecimal(centsToMoney(adhocCents))
		);
		expect(decimalEq(approved.total_po_committed, moneyStr(expectedPo))).toBe(true);
		expect(decimalEq(incurred.total_po_committed, approved.total_po_committed)).toBe(true);
		expect(
			decimalEq(
				incurred.rows.find((r) => r.code === 'GEN-CRANE')?.budget_variance ?? '0',
				approved.rows.find((r) => r.code === 'GEN-CRANE')?.budget_variance ?? '0'
			)
		).toBe(true);
		const unalloc = incurred.rows.find((r) => r.code === 'UNALLOCATED');
		expect(unalloc?.source).toBe('unallocated');
		expect(decimalEq(incurred.total_so_value, centsToMoney(lumpUpstreamCents))).toBe(true);
		const expectedInvoiced = BigDecimal.sum(
			toDecimal(centsToMoney(lumpInvoiceCents)),
			toDecimal(centsToMoney(adhocCents))
		);
		expect(decimalEq(incurred.total_invoiced_outflow, moneyStr(expectedInvoiced))).toBe(true);
	},
	OPT
);

it.prop(
	'computeSiteEmissions is non-negative and additive across split monthly logs',
	{
		aElec: SmallCents,
		bElec: SmallCents,
		aDiesel: SmallCents,
		bDiesel: SmallCents,
		aTrans: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
		bTrans: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 }))
	},
	({ aElec, bElec, aDiesel, bDiesel, aTrans, bTrans }) => {
		const logA = {
			electricity_kwh: centsToMoney(aElec),
			diesel_litres: centsToMoney(aDiesel),
			transport_tco2e: String(aTrans)
		};
		const logB = {
			electricity_kwh: centsToMoney(bElec),
			diesel_litres: centsToMoney(bDiesel),
			transport_tco2e: String(bTrans)
		};
		const combined = computeSiteEmissions([logA, logB]);
		const merged = computeSiteEmissions([
			{
				electricity_kwh: moneyStr(
					BigDecimal.sum(toDecimal(logA.electricity_kwh), toDecimal(logB.electricity_kwh))
				),
				diesel_litres: moneyStr(
					BigDecimal.sum(toDecimal(logA.diesel_litres), toDecimal(logB.diesel_litres))
				),
				transport_tco2e: String(aTrans + bTrans)
			}
		]);
		expect(BigDecimal.isGreaterThanOrEqualTo(toDecimal(combined.site_emissions_kg), ZERO)).toBe(
			true
		);
		expect(combined.site_emissions_kg).toBe(merged.site_emissions_kg);
		expect(combined.a4_a5_tco2e).toBe(merged.a4_a5_tco2e);
	},
	OPT
);

it.prop(
	'reconcileThreeWayMatchGroup is order-independent across arbitrary sibling permutations',
	{
		parentCents: PosCents,
		childAmounts: Schema.Array(PosCents).check(Schema.isMinLength(1), Schema.isMaxLength(8))
	},
	({ parentCents, childAmounts }) => {
		const parent: MatchParentSummary = {
			id: 'po-1',
			total_amount: centsToMoney(parentCents),
			status: 'issued'
		};
		const children: MatchChildInput[] = childAmounts.map((c, i) => ({
			id: `inv-${i}`,
			parent_document_id: 'po-1',
			doc_type: 'invoice',
			status: 'issued',
			total_amount: centsToMoney(c)
		}));
		const forward = reconcileThreeWayMatchGroup({ parent, doc_type: 'invoice', children });
		const reversed = reconcileThreeWayMatchGroup({
			parent,
			doc_type: 'invoice',
			children: [...children].reverse()
		});
		for (const child of children) {
			expect(reversed.get(child.id)).toEqual(forward.get(child.id));
		}
		const verdicts = new Set([...forward.values()].map((v) => v.match_status));
		expect(verdicts.size).toBe(1);
	},
	OPT
);

it.prop(
	'cancelling a sibling converges every remaining sibling to the exact verdict without that sibling',
	{
		parentCents: PosCents,
		keptCents: Schema.Array(PosCents).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
		cancelledCents: PosCents
	},
	({ parentCents, keptCents, cancelledCents }) => {
		const parent: MatchParentSummary = {
			id: 'po-1',
			total_amount: centsToMoney(parentCents),
			status: 'issued'
		};
		const kept: MatchChildInput[] = keptCents.map((c, i) => ({
			id: `inv-${i}`,
			parent_document_id: 'po-1',
			doc_type: 'invoice',
			status: 'issued',
			total_amount: centsToMoney(c)
		}));
		const cancelled: MatchChildInput = {
			id: 'inv-cancelled',
			parent_document_id: 'po-1',
			doc_type: 'invoice',
			status: 'cancelled',
			total_amount: centsToMoney(cancelledCents)
		};

		const withCancelled = reconcileThreeWayMatchGroup({
			parent,
			doc_type: 'invoice',
			children: [...kept, cancelled]
		});
		const withoutCancelled = reconcileThreeWayMatchGroup({
			parent,
			doc_type: 'invoice',
			children: kept
		});

		expect(withCancelled.get('inv-cancelled')?.match_status).toBe('unmatched');
		for (const child of kept) {
			expect(withCancelled.get(child.id)).toEqual(withoutCancelled.get(child.id));
		}

		const cancelledParentMap = new Map<string, MatchParentSummary>([
			['po-1', { ...parent, status: 'cancelled' }]
		]);
		const underCancelledParent = reconcileThreeWayMatchGroups({
			parentsById: cancelledParentMap,
			children: kept
		});
		for (const child of kept) {
			expect(underCancelledParent.get(child.id)?.match_status).toBe('unmatched');
		}
	},
	OPT
);

it.prop(
	'priceLineCalc and recomputeTakeoffLine are monotonic in qty, waste, and rate',
	{
		qty1: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5000 })),
		qtyDelta: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
		rate1: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5000 })),
		rateDelta: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
		waste: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
		carbonFactor: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
	},
	({ qty1, qtyDelta, rate1, rateDelta, waste, carbonFactor }) => {
		const a = priceLineCalc(toDecimal(qty1), waste, rate1, carbonFactor);
		const b = priceLineCalc(toDecimal(qty1 + qtyDelta), waste, rate1 + rateDelta, carbonFactor);
		expect(BigDecimal.isGreaterThanOrEqualTo(b.pricedQty, a.pricedQty)).toBe(true);
		expect(BigDecimal.isGreaterThanOrEqualTo(b.amount, a.amount)).toBe(true);
		expect(BigDecimal.isGreaterThanOrEqualTo(b.carbon, a.carbon)).toBe(true);

		const line: BimTakeoffLine = {
			asset_key: 'k1',
			ifc_class: 'IFCWALL',
			classification: 'Wall',
			discipline: 'structural',
			storey: 'L1',
			element_count: 1,
			quantity_basis: 'area',
			unit: 'm2',
			measured_qty: String(qty1),
			waste_factor_pct: String(waste),
			priced_qty: '0',
			unit_rate: String(rate1),
			amount: '0.00',
			carbon_factor: String(carbonFactor),
			carbon: '0',
			status: 'matched',
			match_method: 'rule'
		};
		const updated = recomputeTakeoffLine(line, {
			measured_qty: String(qty1 + qtyDelta),
			unit_rate: String(rate1 + rateDelta)
		});
		expect(updated.amount).toBe(moneyStr(roundHalf(b.amount, 2)));
		expect(updated.status).toBe('override');
	},
	OPT
);

it('DEFAULT_MATERIAL_DENSITIES omits concrete and contains only positive finite densities', () => {
	expect('concrete' in DEFAULT_MATERIAL_DENSITIES).toBe(false);
	for (const [, density] of Object.entries(DEFAULT_MATERIAL_DENSITIES)) {
		expect(Number.isFinite(density) && density > 0).toBe(true);
	}
});

it.prop(
	'evaluateComplianceRules respects lte/gte/eq boundary thresholds for model-level numeric metrics',
	{
		unassignedPct: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
		threshold: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
		operator: Schema.Literals(['lte', 'gte', 'eq'])
	},
	({ unassignedPct, threshold, operator }) => {
		const valid = validateSopRule({
			scope: 'model',
			metric: 'unassigned_storey_pct',
			operator,
			threshold_num: String(threshold)
		});
		expect(valid.ok).toBe(true);

		const total = 100;
		const extracted: ExtractedBimModel = {
			schema: 'IFC4',
			project_name: 'Synthetic Test Project',
			total_asset_count: total,
			storeys: unassignedPct < 100 ? ['L1'] : [],
			archetypes: [],
			buckets: [
				...(unassignedPct > 0
					? [
							{
								archetype_id: 'a1',
								storey: 'Unassigned',
								element_count: unassignedPct,
								length_m: 0,
								area_m2: 0,
								volume_m3: 0,
								weight_kg: 0,
								length_measured_count: 0,
								area_measured_count: 0,
								volume_measured_count: 0,
								weight_measured_count: 0,
								sample_express_ids: [1]
							}
						]
					: []),
				...(unassignedPct < 100
					? [
							{
								archetype_id: 'a2',
								storey: 'L1',
								element_count: 100 - unassignedPct,
								length_m: 0,
								area_m2: 0,
								volume_m3: 0,
								weight_kg: 0,
								length_measured_count: 0,
								area_measured_count: 0,
								volume_measured_count: 0,
								weight_measured_count: 0,
								sample_express_ids: [2]
							}
						]
					: [])
			]
		};

		const report = evaluateComplianceRules({
			extracted,
			checkedAt: '2026-06-15T00:00:00.000Z',
			rules: [
				{
					code: 'TEST-STOREY',
					name: 'Storey containment',
					authority: 'corenet_x',
					severity: 'error',
					scope: 'model',
					metric: 'unassigned_storey_pct',
					operator,
					threshold_num: String(threshold),
					active: true
				}
			]
		});
		const finding = report.findings[0];
		const expectedPass =
			operator === 'lte'
				? unassignedPct <= threshold
				: operator === 'gte'
					? unassignedPct >= threshold
					: unassignedPct === threshold;
		expect(finding?.status).toBe(expectedPass ? 'pass' : 'fail');
	},
	OPT
);

it.prop(
	'parsePrimaveraXer and parseMsProjectXml clamp progress to [0, 100] and preserve dates and milestones',
	{
		rawPct: Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 180 })),
		milestone: Schema.Boolean,
		dayStart: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 15 })),
		spanDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 }))
	},
	({ rawPct, milestone, dayStart, spanDays }) => {
		const pad = (n: number) => String(n).padStart(2, '0');
		const start = `2026-06-${pad(dayStart)}`;
		const end = `2026-06-${pad(dayStart + spanDays)}`;

		const xer = [
			'%T\tPROJWBS',
			'%F\twbs_id\twbs_short_name\twbs_name\tparent_wbs_id',
			'%R\t1\tSTR\tStructure\t',
			'%T\tTASK',
			'%F\ttask_id\ttask_code\twbs_id\ttask_name\ttask_type\ttarget_start_date\ttarget_end_date\tphys_complete_pct',
			`%R\t10\tA100\t1\tPour Slab\t${milestone ? 'TT_Mile' : 'TT_Task'}\t${start} 08:00\t${end} 17:00\t${rawPct}`
		].join('\n');
		const xerTasks = parsePrimaveraXer(xer);
		expect(xerTasks).toHaveLength(1);
		expect(xerTasks[0]?.is_milestone).toBe(milestone);
		expect(xerTasks[0]?.start_date).toBe(start);
		expect(xerTasks[0]?.end_date).toBe(end);
		const xerPct = Number(xerTasks[0]?.progress_pct ?? '-1');
		expect(xerPct).toBeGreaterThanOrEqual(0);
		expect(xerPct).toBeLessThanOrEqual(100);

		const xml = `<Project><Tasks>
			<Task><UID>1</UID><OutlineNumber>1</OutlineNumber><Name>Summary</Name><Summary>1</Summary><PercentComplete>50</PercentComplete></Task>
			<Task><UID>2</UID><OutlineNumber>1.1</OutlineNumber><Name>Leaf Task</Name><Summary>0</Summary><Milestone>${milestone ? 1 : 0}</Milestone><Start>${start}T08:00:00</Start><Finish>${end}T17:00:00</Finish><PercentComplete>${rawPct}</PercentComplete></Task>
		</Tasks></Project>`;
		const xmlTasks = parseMsProjectXml(xml);
		expect(xmlTasks).toHaveLength(1);
		expect(xmlTasks[0]?.is_milestone).toBe(milestone);
		expect(xmlTasks[0]?.start_date).toBe(start);
		expect(xmlTasks[0]?.end_date).toBe(end);
		const xmlPct = Number(xmlTasks[0]?.progress_pct ?? '-1');
		expect(xmlPct).toBeGreaterThanOrEqual(0);
		expect(xmlPct).toBeLessThanOrEqual(100);
	},
	OPT
);

it.prop(
	'evidentProject selects a uniquely mentioned project over contact fallback and stays undefined when ambiguous',
	{
		pickIndex: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))
	},
	({ pickIndex }) => {
		const projects = [
			{
				id: fixtureId('projects', '019f0100-0001-7000-8000-000000000001'),
				project_name: 'Alpha Tower',
				project_number: 'PRJ-ALP',
				status: 'active' as const
			},
			{
				id: fixtureId('projects', '019f0100-0002-7000-8000-000000000002'),
				project_name: 'Beta Depot',
				project_number: 'PRJ-BET',
				status: 'active' as const
			},
			{
				id: fixtureId('projects', '019f0100-0003-7000-8000-000000000003'),
				project_name: 'Gamma Civic',
				project_number: 'PRJ-GAM',
				status: 'active' as const
			}
		] as const;
		const chosen = projects[pickIndex];
		const other = projects[(pickIndex + 1) % 3];
		if (!chosen || !other) throw new Error('Invalid project index');
		expect(evidentProject(`Update for ${chosen.project_number}`, other.id, projects)?.id).toBe(
			chosen.id
		);
		expect(
			evidentProject(`${chosen.project_number} and ${other.project_number}`, null, projects)
		).toBeUndefined();
	},
	OPT
);
