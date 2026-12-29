// Direct-import formal verification of `./+service.ts`
// global/customer credit policy resolution, formula planning, exposure, and ceiling-bounded slot allocation.
import {
	ORG_CREDIT_PLAN,
	allocateDeliverySlots,
	computeCreditExposure,
	creditBlockReasons,
	creditNeeded,
	effectiveCustomerControlRange,
	planCreditFormula,
	resolveGlobalCreditPolicy,
	scopeFromControlRange
} from './+service.ts';

type Control = 0 | 2 | 3;
type RangeStr = '0' | '1' | '2' | '3';
type Ceiling = '100' | '150' | '200';

let policyEnabled = true;
let policyControl: Control = 2;
let policyRange: RangeStr = '3';
let customerManaged = true;
let customerDayControl = true;
let ceiling: Ceiling = '150';

export function setGlobalPolicy(enabled: boolean, control: Control, range: RangeStr) {
	policyEnabled = enabled;
	policyControl = control;
	policyRange = range;
}

export function setCustomerAndCeiling(managed: boolean, dayCtrl: boolean, nextCeiling: Ceiling) {
	customerManaged = managed;
	customerDayControl = dayCtrl;
	ceiling = nextCeiling;
}

/** Global + per-customer credit policy combinations are fail-safe, plan formulas cleanly, and respect dayControl masking. */
export function policyBlockingIsFailSafe() {
	const planned = planCreditFormula('3', [
		{ bit: 1, caption: '当前单据金额', operator: '+' },
		{ bit: 2, caption: '已审核发票金额', operator: '+' }
	]);
	if (!planned.ok || planned.items.length !== 2) return false;

	const global = resolveGlobalCreditPolicy({
		isOrgPolicy: true,
		creditEnabled: policyEnabled ? '1' : '0',
		options: [{ mask: '0', control_range: policyRange, control: policyControl, credit_object: 1 }],
		fields: []
	});
	if (!global.ok) return false;
	const eff = effectiveCustomerControlRange(global, {
		creditManaged: customerManaged,
		dayControl: customerDayControl
	});
	if (eff.scope !== scopeFromControlRange(eff.controlRange)) return false;
	if (!policyEnabled || !customerManaged || policyControl < 2 || policyRange === '0') {
		if (eff.blocking) return false;
	}
	if (!customerDayControl && (eff.controlRange & 2) !== 0) return false;
	return true;
}

/** Slot allocation partitions deliveries deterministically without exceeding the effective credit ceiling. */
export function slotAllocationRespectsCeilingAndPartition() {
	const exposure = computeCreditExposure(
		ORG_CREDIT_PLAN,
		{
			invoices_audited: '80.00',
			invoices_paid: '30.00',
			refunds_unsettled: '0.00',
			receipts_unsettled: '0.00',
			advances_unsettled: '0.00',
			stock_out_audited: '0.00',
			stock_out_hooked: '0.00'
		},
		'0.00'
	);
	if (exposure !== '50.00') return false;
	if (creditNeeded(exposure, ['40.00', '50.00']) !== '140.00') return false;

	const deliveries = [
		{ fid: 'd1', amount: '40.00' },
		{ fid: 'd2', amount: '50.00' },
		{ fid: 'd3', amount: '70.00' }
	];
	const alloc = allocateDeliverySlots('100.00', `${ceiling}.00`, exposure, deliveries);
	const eff = Number(ceiling);
	const usedAfter = Number(alloc.usedAfter);
	const limitNeeded = Number(alloc.limitNeeded);
	const availAfter = Number(alloc.availableAfter);
	const expectedLimit = Math.max(100, usedAfter);
	const reasons = creditBlockReasons({
		controlRange: 3,
		limit: `${ceiling}.00`,
		used: alloc.usedAfter,
		creditDays: 30,
		oldestDays: 30
	});
	return (
		alloc.fitting.length + alloc.overflow.length === deliveries.length &&
		usedAfter <= eff &&
		limitNeeded === expectedLimit &&
		availAfter === expectedLimit - usedAfter &&
		availAfter >= 0 &&
		reasons.length === 0
	);
}
