// Direct-import formal verification of `./+service.ts` trigger planning & monthly statement diff (`planCommissionRunTrigger`, `diffMonthStatements`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	diffMonthStatements,
	planCommissionRunTrigger,
	type CommissionLine,
	type CommissionRunSummary,
	type HeldCommissionLine,
	type Paid,
	type StatementSnapshot
} from './+service.ts';

type HistoryCase = 'empty' | 'closed_past' | 'closed_current' | 'open_draft' | 'open_held';
type TriggerCase = 'system' | 'manual';
type RunKind = 'monthly' | 'off_cycle';
type StoredCase = 'missing' | 'synced' | 'line_diff' | 'figures_diff';

const APR = PlainDate.unsafe('2026-04-01');
const MAY = PlainDate.unsafe('2026-05-01');
const JUN_MID = PlainDate.unsafe('2026-06-15');
const JUN = PlainDate.unsafe('2026-06-01');

let historyCase: HistoryCase = 'closed_past';
let triggerCase: TriggerCase = 'manual';
let runKind: RunKind = 'monthly';
let hasMonth = true;
let hasStep = false;
let ownMonth = true;
let storedCase: StoredCase = 'missing';

export function setSystemTriggerCase(h: HistoryCase, s: boolean) {
	historyCase = h;
	triggerCase = 'system';
	runKind = 'monthly';
	hasMonth = false;
	hasStep = s;
	ownMonth = true;
	storedCase = 'missing';
}

export function setManualTriggerCase(h: HistoryCase, k: RunKind, m: boolean) {
	historyCase = h;
	triggerCase = 'manual';
	runKind = k;
	hasMonth = m;
	hasStep = false;
	ownMonth = true;
	storedCase = 'missing';
}

export function setReconcileCase(own: boolean, stored: StoredCase) {
	historyCase = 'closed_past';
	triggerCase = 'manual';
	runKind = 'monthly';
	hasMonth = true;
	hasStep = false;
	ownMonth = own;
	storedCase = stored;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Trigger planning enforces single-open-run exclusivity, approval deferral, strict month progression, and future-month rejection. */
export function commissionRunTriggerInvariants() {
	const closedApr: CommissionRunSummary = {
		kind: 'monthly',
		status: 'closed',
		period: APR
	};
	const closedMay: CommissionRunSummary = {
		kind: 'monthly',
		status: 'closed',
		period: MAY
	};
	const openDraft: CommissionRunSummary = {
		kind: 'monthly',
		status: 'draft',
		period: MAY
	};
	const openHeld: CommissionRunSummary = {
		kind: 'monthly',
		status: 'draft',
		period: MAY,
		$approval: { id: 'apr-1' }
	};

	const runs: readonly CommissionRunSummary[] =
		historyCase === 'empty'
			? []
			: historyCase === 'closed_past'
				? [closedApr]
				: historyCase === 'closed_current'
					? [closedApr, closedMay]
					: historyCase === 'open_draft'
						? [closedApr, openDraft]
						: [closedApr, openHeld];

	const plan = planCommissionRunTrigger({
		runs,
		isSystem: triggerCase === 'system',
		kind: runKind,
		month: hasMonth ? PlainDate.unsafe('2026-04-12') : undefined,
		step: hasStep ? MAY : undefined,
		today: JUN_MID
	});

	if (triggerCase === 'system') {
		if (
			historyCase === 'empty' ||
			historyCase === 'closed_past' ||
			historyCase === 'closed_current'
		)
			return plan.kind === 'noop';
		if (historyCase === 'open_held') return plan.kind === 'defer_catch_up';
		return (
			plan.kind === 'work' &&
			plan.run.period === MAY &&
			plan.restartFrom === APR &&
			plan.from === (hasStep ? MAY : APR)
		);
	}

	// Manual trigger invariants
	if (historyCase === 'open_draft' || historyCase === 'open_held') {
		return plan.kind === 'refuse' && plan.key === 'errors.commission_draft_open';
	}
	if (runKind === 'monthly') {
		if (historyCase === 'closed_current') {
			// Next month after MAY is JUN === firstOfMonth(JUN_MID): must refuse open month.
			return plan.kind === 'refuse' && plan.key === 'errors.commission_month_open';
		}
		if (historyCase === 'empty') {
			if (!hasMonth) return plan.kind === 'refuse' && plan.key === 'errors.commission_first_month';
			return plan.kind === 'create' && plan.period === APR && plan.firstStep === APR;
		}
		// closed_past (APR) -> next monthly run is MAY, starting reconciliation from first closed month APR.
		return plan.kind === 'create' && plan.period === MAY && plan.firstStep === APR;
	}
	// Manual off_cycle invariants
	if (historyCase === 'empty') {
		return plan.kind === 'refuse' && plan.key === 'errors.commission_none_closed';
	}
	const expectedPeriod = historyCase === 'closed_current' ? MAY : APR;
	return plan.kind === 'create' && plan.period === expectedPeriod && plan.firstStep === APR;
}

/** Monthly statement diff is strictly idempotent after applying creates/updates and scopes own-month figures exclusively to `own: true`. */
export function monthStatementDiffIdempotentAndSound() {
	const u1 = testId<'sys_user'>('u1');
	const o1 = testId<'orders'>('o1');
	const st1 = testId<'commission_statements'>('st1');
	const period = ownMonth ? MAY : APR;

	const receipt: CommissionLine = {
		owner: u1,
		currency: 'CNY',
		period,
		status: 'earned',
		reason: null,
		subject: 'IV:1:1',
		order: o1,
		reference: 'INV-1',
		invoiced_on: period,
		product: 'Resin A',
		quantity: '1000',
		unit: 'kg',
		floor_net: '10.00',
		spread: '2.00000000',
		basis_unit: 't',
		receipt: 'REC-1',
		due_on: JUN,
		received_on: period,
		days_to_pay: 0,
		received: '100.00',
		amount: '80.00'
	};
	const paid: readonly Paid[] = ownMonth
		? []
		: [
				{
					owner: u1,
					currency: 'CNY',
					subject: 'IV:1:1',
					order: o1,
					reference: 'INV-1',
					product: 'Resin A',
					amount: '100.00'
				}
			];

	// Compute the canonical expected line via a fresh diff against empty stored state.
	const fresh = diffMonthStatements({
		own: ownMonth,
		period,
		receipts: [receipt],
		overrides: [],
		paid,
		statements: [],
		heldLines: []
	});
	if (fresh.create.length !== 1 || fresh.update.length !== 0) return false;
	const created = fresh.create[0];
	if (!created || created.lines.length !== 1) return false;
	if (ownMonth) {
		if (created.invoices !== 1 || created.earned !== '80.00') return false;
	} else {
		if (created.invoices !== undefined || created.earned !== undefined) return false;
		if (created.lines[0]?.amount !== '-20.00') return false;
	}

	const firstCreatedLine = created.lines[0];
	if (!firstCreatedLine) return false;
	const canonicalLine: HeldCommissionLine = {
		...firstCreatedLine,
		statement: { id: st1 }
	};
	const driftedLine: HeldCommissionLine = {
		...canonicalLine,
		amount: '999.00'
	};

	const statements: readonly StatementSnapshot[] =
		storedCase === 'missing'
			? []
			: [
					{
						id: st1,
						owner: u1,
						currency: 'CNY',
						invoices: storedCase === 'figures_diff' ? 2 : 1,
						earned: storedCase === 'figures_diff' ? '99.00' : '80.00'
					}
				];
	const heldLines: readonly HeldCommissionLine[] =
		storedCase === 'missing' ? [] : storedCase === 'line_diff' ? [driftedLine] : [canonicalLine];

	const diff = diffMonthStatements({
		own: ownMonth,
		period,
		receipts: [receipt],
		overrides: [],
		paid,
		statements,
		heldLines
	});

	if (storedCase === 'missing') {
		if (diff.create.length !== 1 || diff.update.length !== 0) return false;
	} else if (storedCase === 'synced') {
		if (diff.create.length !== 0 || diff.update.length !== 0) return false;
	} else if (storedCase === 'line_diff') {
		if (diff.create.length !== 0 || diff.update.length !== 1) return false;
		const upd = diff.update[0];
		if (!upd || upd.set.lines.delete.length !== 1 || upd.set.lines.create.length !== 1)
			return false;
	} else {
		// figures_diff: only own-month runs update invoices/earned; prior correction months ignore figures.
		if (ownMonth) {
			if (diff.update.length !== 1 || diff.update[0]?.set.earned !== '80.00') return false;
		} else {
			if (diff.create.length !== 0 || diff.update.length !== 0) return false;
		}
	}

	// Post-apply idempotence: applying the diff and re-running MUST produce zero creates and zero updates.
	const nextStatements: StatementSnapshot[] =
		diff.create.length > 0
			? [
					{
						id: st1,
						owner: created.owner,
						currency: created.currency,
						invoices: created.invoices ?? 0,
						earned: created.earned ?? '0'
					}
				]
			: statements.map((st) => {
					const upd = diff.update.find((u) => u.target.id === st.id);
					if (!upd) return st;
					return {
						...st,
						invoices: upd.set.invoices ?? st.invoices,
						earned: upd.set.earned ?? st.earned
					};
				});
	const firstUpdate = diff.update[0];
	const nextHeldLines: HeldCommissionLine[] =
		diff.create.length > 0
			? created.lines.map((line) => ({ ...line, statement: { id: st1 } }))
			: firstUpdate
				? firstUpdate.set.lines.create.map((line) => ({ ...line, statement: { id: st1 } }))
				: [...heldLines];

	const secondPass = diffMonthStatements({
		own: ownMonth,
		period,
		receipts: [receipt],
		overrides: [],
		paid,
		statements: nextStatements,
		heldLines: nextHeldLines
	});
	return secondPass.create.length === 0 && secondPass.update.length === 0;
}
