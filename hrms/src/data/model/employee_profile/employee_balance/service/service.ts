/**
 * Public facade for the employee balance & ledger service.
 * Implementation is split by responsibility into:
 * - `ledger_store.ts` (atomic ledger settlement, inversion & manual adjustments)
 * - `posting_plans.ts` (pure wanted-movement plan builders)
 * - `entry_postings.ts` (entry & payroll run ledger posting orchestration)
 * - `guards.ts` (leave/claim/facts validation guards)
 * - `entitlement_sync.ts` (entitlement sync, late-posting carry sync & retirement)
 */
export { carry, manualAdjustments, movementOf, settle, type Plan } from './ledger_store.js';
export {
	adhocWanted,
	claimWanted,
	entitlementPlans,
	heldOn,
	leaveWanted,
	manualWanted,
	payslipLeave,
	payslipTotals,
	usedBefore,
	withheld,
	type Kept,
	type RowOn,
	type Subject,
	type Withheld
} from './posting_plans.js';
export {
	entriesUndone,
	entryPostings,
	byDay,
	entryRead,
	lawOf,
	leavePostings,
	postingsUndone,
	rowsBy,
	standingIn,
	type Known,
	type Stand
} from './entry_postings.js';
export { assertCashable, assertFactsHold, assertLeft, assertWorked, leaveTaken } from './guards.js';
export {
	raiseFailure,
	retire,
	syncEntitlements,
	syncLate,
	syncLatePosted,
	writesLedger
} from './entitlement_sync.js';
