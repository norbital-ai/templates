import { Decimal, type Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';

export type CreditFormulaKey =
	| 'current_bill'
	| 'invoices_audited'
	| 'invoices_paid'
	| 'refunds_unsettled'
	| 'receipts_unsettled'
	| 'advances_unsettled'
	| 'stock_out_audited'
	| 'stock_out_hooked';

export type CreditAmountKey = Exclude<CreditFormulaKey, 'current_bill'>;
export type CreditBlockReason = 'over_limit' | 'overdue';

/**
 * Mirrored Kingdee KIS sales-out credit enforcement state:
 * - `disabled`: global `t_SystemProfile` (`IC/CreditEnable`) is off (`!= '1'`).
 * - `off`: globally enabled, but `ICCreditOption (FGroupID=2).FCreditControl = 0` (不予控制).
 * - `warn`: `FCreditControl = 1` (预警提示 — warns only, does not block).
 * - `password`: `FCreditControl = 2` (设置密码权限 — blocks unless password override).
 * - `block`: `FCreditControl = 3` (取消交易 — hard block).
 */
export type CreditEnforcementMode = 'disabled' | 'off' | 'warn' | 'password' | 'block';

/** Effective checks enforced: `none`, `amount` (bit 1), `term` (bit 2), or `both` (bits 1|2). */
export type CreditControlScope = 'none' | 'amount' | 'term' | 'both';

export type RawCreditOption = {
	readonly mask: string;
	readonly control_range: string;
	readonly control: number;
	readonly credit_object?: number | null;
};

export function scopeFromControlRange(controlRange: number): CreditControlScope {
	const amount = (controlRange & 1) !== 0;
	const term = (controlRange & 2) !== 0;
	if (amount && term) return 'both';
	if (amount) return 'amount';
	if (term) return 'term';
	return 'none';
}

export type GlobalCreditPolicy =
	| {
			readonly ok: true;
			readonly enabled: boolean;
			readonly enforcement: CreditEnforcementMode;
			readonly scope: CreditControlScope;
			readonly controlRange: number;
			readonly blocking: boolean;
			readonly customerTargeted: boolean;
			readonly formulaMask: string | null;
			readonly plan: readonly PlannedCreditItem[];
	  }
	| {
			readonly ok: false;
			readonly column: string;
			readonly reason: string;
	  };

export type EffectiveCustomerControl = {
	readonly controlRange: number;
	readonly scope: CreditControlScope;
	readonly blocking: boolean;
};

/**
 * Resolve Kingdee's global sales-out credit control settings (`IC/CreditEnable`, `ICCreditOption FGroupID=2`,
 * and `ICCreditField`) into an explicit, unambiguous enforcement state.
 */
export function resolveGlobalCreditPolicy(input: {
	readonly isOrgPolicy: boolean;
	readonly creditEnabled: string;
	readonly options: readonly RawCreditOption[];
	readonly fields: readonly CreditFieldSpec[] | undefined;
}): GlobalCreditPolicy {
	const enabled = input.creditEnabled === '1';
	const { options } = input;
	const fields = input.fields ?? [];

	if (options.length !== 1 || !options[0]) {
		if (!enabled && options.length === 0) {
			return {
				ok: true,
				enabled: false,
				enforcement: 'disabled',
				scope: 'none',
				controlRange: 0,
				blocking: false,
				customerTargeted: false,
				formulaMask: null,
				plan: input.isOrgPolicy ? ORG_CREDIT_PLAN : []
			};
		}
		return {
			ok: false,
			column: 'ICCreditOption',
			reason: 'Expected one sales-out credit option row (FGroupID=2)'
		};
	}

	const option = options[0];
	if (
		![0, 1, 2, 3].includes(option.control) ||
		!['0', '1', '2', '3'].includes(option.control_range)
	) {
		return {
			ok: false,
			column: 'ICCreditOption',
			reason:
				'Expected one sales-out credit option with FCreditControl in 0..3 and FRangeCustom in 0..3'
		};
	}

	const rawRange = Number(option.control_range);
	const customerTargeted =
		option.credit_object === undefined || option.credit_object === null
			? true
			: (option.credit_object & 1) !== 0;

	const enforcement: CreditEnforcementMode = !enabled
		? 'disabled'
		: option.control === 0
			? 'off'
			: option.control === 1
				? 'warn'
				: option.control === 2
					? 'password'
					: 'block';

	const effectiveRange = enabled && customerTargeted ? rawRange : 0;
	const scope = scopeFromControlRange(effectiveRange);
	const blocking =
		enabled && customerTargeted && (option.control === 2 || option.control === 3) && rawRange !== 0;

	let plan: readonly PlannedCreditItem[];
	if (input.isOrgPolicy && fields.length === 0) {
		plan = ORG_CREDIT_PLAN;
	} else {
		const planned = planCreditFormula(option.mask, fields);
		if (!planned.ok) {
			if (!enabled) {
				plan = input.isOrgPolicy ? ORG_CREDIT_PLAN : [];
			} else {
				return planned;
			}
		} else {
			plan = planned.items;
		}
	}

	return {
		ok: true,
		enabled,
		enforcement,
		scope,
		controlRange: effectiveRange,
		blocking,
		customerTargeted,
		formulaMask: option.mask,
		plan
	};
}

/** Combine Kingdee's global credit policy with a customer's per-customer flags (`FIsCreditMgr`, `FDayControl`). */
export function effectiveCustomerControlRange(
	global: Extract<GlobalCreditPolicy, { readonly ok: true }>,
	customer: {
		readonly creditManaged?: boolean;
		readonly dayControl?: boolean;
	}
): EffectiveCustomerControl {
	if (!global.enabled || !global.customerTargeted || customer.creditManaged === false) {
		return { controlRange: 0, scope: 'none', blocking: false };
	}
	const amountBit = (global.controlRange & 1) !== 0 ? 1 : 0;
	const termBit = (global.controlRange & 2) !== 0 && (customer.dayControl ?? true) ? 2 : 0;
	const controlRange = amountBit | termBit;
	return {
		controlRange,
		scope: scopeFromControlRange(controlRange),
		blocking: global.blocking && controlRange !== 0
	};
}

/** KIS ICCreditField catalogue names verified on KIS PRD/TEST (FGroupID = 2, 销售出库). */
const CREDIT_FORMULA_ITEMS = {
	当前单据金额: { key: 'current_bill', sign: 1 },
	当前单据金额合计: { key: 'current_bill', sign: 1 },
	已审核发票金额: { key: 'invoices_audited', sign: 1 },
	已审核的已收款发票金额: { key: 'invoices_paid', sign: -1 },
	已审核未核销的应收退款单金额: { key: 'refunds_unsettled', sign: 1 },
	已审核未核销的收款单金额: { key: 'receipts_unsettled', sign: -1 },
	已审核未核销的预收单金额: { key: 'advances_unsettled', sign: -1 },
	已审核的销售出库单金额: { key: 'stock_out_audited', sign: 1 },
	已钩稽的销售出库单金额: { key: 'stock_out_hooked', sign: -1 }
} as const satisfies Record<string, { readonly key: CreditFormulaKey; readonly sign: 1 | -1 }>;

const CREDIT_CATALOGUE: ReadonlyMap<
	string,
	{ readonly key: CreditFormulaKey; readonly sign: 1 | -1 }
> = new Map(Object.entries(CREDIT_FORMULA_ITEMS));

export type CreditFieldSpec = {
	readonly bit: number;
	readonly caption: string;
	readonly operator: string;
};

export type PlannedCreditItem = {
	readonly key: CreditFormulaKey;
	readonly caption: string;
	readonly bit: number;
	readonly sign: 1 | -1;
};

export type CreditFormulaPlan =
	| { readonly ok: true; readonly items: readonly PlannedCreditItem[] }
	| { readonly ok: false; readonly column: string; readonly reason: string };

/** Decode KIS's ICCreditOption.FMainAmtCustom bitmask against ICCreditField; refuse any unmapped item or sign. */
export function planCreditFormula(
	maskText: string,
	fields: readonly CreditFieldSpec[]
): CreditFormulaPlan {
	const mask = Number(maskText);
	if (
		!/^\d+$/.test(maskText) ||
		!Number.isSafeInteger(mask) ||
		mask < 0 ||
		mask >= 2 ** 31 ||
		fields.length > 64
	)
		return {
			ok: false,
			column: 'ICCreditOption.FMainAmtCustom',
			reason: 'Invalid or oversized native credit formula'
		};
	const items: PlannedCreditItem[] = [];
	const seen = new Set<CreditFormulaKey>();
	for (let bit = 1; bit <= mask && bit <= 0x40000000; bit *= 2) {
		if ((mask & bit) === 0) continue;
		const matching = fields.filter((field) => field.bit === bit);
		const field = matching[0];
		const known = field ? (CREDIT_CATALOGUE.get(field.caption) ?? null) : null;
		if (matching.length !== 1 || !field || !known)
			return {
				ok: false,
				column: 'ICCreditField',
				reason: 'Every selected credit bit requires one known catalogue item'
			};
		const operator = field.operator.trim();
		if (seen.has(known.key) || operator !== (known.sign === 1 ? '+' : '-'))
			return {
				ok: false,
				column: 'ICCreditField',
				reason: 'Duplicate credit item or unsupported native operator'
			};
		seen.add(known.key);
		items.push({ key: known.key, caption: field.caption, bit, sign: known.sign });
	}
	return { ok: true, items };
}

/** Exact KIS 已用额度; pass `billAmount = null` for customer baseline without a proposed DO. */
export function computeCreditExposure(
	plan: readonly PlannedCreditItem[],
	amounts: Readonly<Record<CreditAmountKey, string>>,
	billAmount: string | null
): string {
	let used = BigDecimal.fromBigInt(0n);
	for (const item of plan) {
		const amount = item.key === 'current_bill' ? billAmount : amounts[item.key];
		if (amount === null) continue;
		const value = BigDecimal.fromStringUnsafe(amount);
		used = item.sign === 1 ? BigDecimal.sum(used, value) : BigDecimal.subtract(used, value);
	}
	return Decimal.text(used, 2);
}

/** Why KIS would refuse this 销售出库 at 审核; none lets it through. Exactly at the limit, or on the last credit day, passes. */
export function creditBlockReasons(input: {
	readonly controlRange: number;
	readonly limit: string;
	readonly used: string;
	readonly creditDays: number;
	/** The age in days of the customer's oldest open receivable. */
	readonly oldestDays: number | null;
}): readonly CreditBlockReason[] {
	const overLimit =
		(input.controlRange & 1) !== 0 &&
		BigDecimal.isGreaterThan(
			BigDecimal.fromStringUnsafe(input.used),
			BigDecimal.fromStringUnsafe(input.limit)
		);
	const overdue =
		(input.controlRange & 2) !== 0 &&
		input.oldestDays !== null &&
		input.oldestDays > input.creditDays;
	return [
		...(overLimit ? (['over_limit'] as const) : []),
		...(overdue ? (['overdue'] as const) : [])
	];
}

/** What a customer owes once these delivery orders are audited too: the least limit that lets all of them through. */
export const creditNeeded = (owed: string, deliveries: readonly string[]) =>
	Decimal.text(
		BigDecimal.sumAll([owed, ...deliveries].map((amount) => BigDecimal.fromStringUnsafe(amount))),
		2
	);
/** What an approver agreed to: a raise of the limit from `raise_from`, to `raise_to` at the most. */
export type AgreedRaise = { readonly raise_from: string; readonly raise_to: string };
/** The raise that lets these delivery orders of a customer through, never below the limit there is. */
export const raiseToFit = (
	credit: { readonly credit_limit: string; readonly credit_used: string },
	deliveries: readonly string[]
): AgreedRaise => ({
	raise_from: credit.credit_limit,
	raise_to: Decimal.text(
		BigDecimal.max(
			BigDecimal.fromStringUnsafe(credit.credit_limit),
			BigDecimal.fromStringUnsafe(creditNeeded(credit.credit_used, deliveries))
		),
		2
	)
});
/**
 * Whether a customer's limit may be brought to `needed`. It may where the limit has room already, or where an approver
 * agreed to that much and the limit is no lower than it was then: one lowered since was lowered on purpose.
 */
export const raiseAgreed = (
	limit: string,
	needed: string,
	agreed: readonly AgreedRaise[]
): boolean => {
	const [now, need] = [BigDecimal.fromStringUnsafe(limit), BigDecimal.fromStringUnsafe(needed)];
	return (
		!BigDecimal.isGreaterThan(need, now) ||
		agreed.some(
			({ raise_from, raise_to }) =>
				!BigDecimal.isGreaterThan(BigDecimal.fromStringUnsafe(raise_from), now) &&
				!BigDecimal.isGreaterThan(need, BigDecimal.fromStringUnsafe(raise_to))
		)
	);
};

export type CreditDeliveryStatus = 'blocked' | 'released' | 'cleared' | 'withdrawn' | 'bypassed';

export type CreditReleaseDeliveryItem = {
	readonly fid: string;
	readonly bill_number: string;
	readonly bill_on?: string | null;
	readonly order?: string | null;
	readonly order_number?: string | null;
	readonly delivery?: string | null;
	readonly block_reasons: readonly CreditBlockReason[];
	readonly content_hash: string;
	readonly status: CreditDeliveryStatus;
	readonly released_by?: string | null;
	readonly released_at?: string | null;
};

export type CreditReleaseApprovedHash = {
	readonly fid: string;
	readonly hash: string;
};

export const approvedHashByFid = (
	entries: readonly CreditReleaseApprovedHash[] | null | undefined
): ReadonlyMap<string, string> => new Map((entries ?? []).map((e) => [e.fid, e.hash]));

export type CreditReleaseDeliveryAmount = {
	readonly fid: string;
	readonly amount: string;
};

export type SlotAllocation<T extends { readonly fid: string }> = {
	readonly fitting: readonly T[];
	readonly overflow: readonly T[];
	/** Running credit used after auditing every fitting DO. */
	readonly usedAfter: string;
	/** Minimum credit limit required to audit every fitting DO (`max(currentLimit, usedAfter)`). */
	readonly limitNeeded: string;
	/** Available credit remaining under `effectiveLimit` after auditing every fitting DO. */
	readonly availableAfter: string;
};

/**
 * Deterministic slot allocation across ordered DOs given the customer's live `owed` balance and a target credit limit
 * ceiling (`max(currentLimit, ceiling)`). Walks DOs in order: each DO that keeps running exposure `<= effectiveLimit`
 * fits and will be audited; any DO that exceeds the ceiling stays blocked for the next cycle.
 */
export function allocateDeliverySlots<
	T extends { readonly fid: string; readonly amount: string | null }
>(
	currentLimit: string,
	ceilingLimit: string,
	owed: string,
	deliveries: readonly T[]
): SlotAllocation<T> {
	const liveLimit = BigDecimal.fromStringUnsafe(currentLimit);
	const effective = BigDecimal.max(liveLimit, BigDecimal.fromStringUnsafe(ceilingLimit));
	let running = BigDecimal.fromStringUnsafe(owed);
	const fitting: T[] = [];
	const overflow: T[] = [];
	for (const item of deliveries) {
		const amt =
			item.amount === null ? BigDecimal.fromBigInt(0n) : BigDecimal.fromStringUnsafe(item.amount);
		const next = BigDecimal.sum(running, amt);
		if (!BigDecimal.isGreaterThan(next, effective)) {
			fitting.push(item);
			running = next;
		} else {
			overflow.push(item);
		}
	}
	return {
		fitting,
		overflow,
		usedAfter: Decimal.text(running, 2),
		limitNeeded: Decimal.text(BigDecimal.max(liveLimit, running), 2),
		availableAfter: Decimal.text(BigDecimal.subtract(effective, running), 2)
	};
}

/** Deterministic order for affected DOs within one credit release case: oldest bill date first, then bill number, then fid. */
export function sortCreditDeliveries<
	T extends { readonly fid: string; readonly bill_number: string; readonly bill_on?: string | null }
>(items: readonly T[]): readonly T[] {
	return [...items].sort((a, b) => {
		const dateCmp = (a.bill_on ?? '9999-99-99').localeCompare(b.bill_on ?? '9999-99-99');
		if (dateCmp !== 0) return dateCmp;
		const billCmp = a.bill_number.localeCompare(b.bill_number);
		if (billCmp !== 0) return billCmp;
		return a.fid.localeCompare(b.fid);
	});
}

/** Concise label of the DO numbers in a credit release case (e.g. `XOUT-001`, `XOUT-001, XOUT-002`, `XOUT-001, XOUT-002 (+2)`). */
export function formatBillNumbers(
	items: readonly { readonly bill_number: string }[],
	maxShown = 3
): string {
	const bills = items.map((d) => d.bill_number).filter(Boolean);
	if (bills.length <= maxShown) return bills.join(', ');
	return `${bills.slice(0, maxShown).join(', ')} (+${bills.length - maxShown})`;
}

/** Map `delivery_amounts` entries by `fid` for O(1) lookup. */
export function amountByFid(
	amounts: readonly CreditReleaseDeliveryAmount[] | null | undefined
): ReadonlyMap<string, string> {
	return new Map((amounts ?? []).map((entry) => [entry.fid, entry.amount]));
}

/** Sum decimal amounts (2 dp); `null` when no amounts are present. */
export function sumDeliveryAmounts(amounts: readonly (string | null | undefined)[]): string | null {
	const present = amounts.filter((value): value is string => value != null && value !== '');
	if (present.length === 0) return null;
	return Decimal.text(
		BigDecimal.sumAll(present.map((amount) => BigDecimal.fromStringUnsafe(amount))),
		2
	);
}

export const ORG_CREDIT_PLAN: readonly PlannedCreditItem[] = [
	{ key: 'current_bill', caption: '当前单据金额', bit: 1, sign: 1 },
	{ key: 'invoices_audited', caption: '已审核发票金额', bit: 2, sign: 1 },
	{ key: 'invoices_paid', caption: '已审核的已收款发票金额', bit: 4, sign: -1 },
	{ key: 'refunds_unsettled', caption: '已审核未核销的应收退款单金额', bit: 64, sign: 1 },
	{ key: 'receipts_unsettled', caption: '已审核未核销的收款单金额', bit: 256, sign: -1 },
	{ key: 'advances_unsettled', caption: '已审核未核销的预收单金额', bit: 1024, sign: -1 },
	{ key: 'stock_out_audited', caption: '已审核的销售出库单金额', bit: 16384, sign: 1 },
	{ key: 'stock_out_hooked', caption: '已钩稽的销售出库单金额', bit: 65536, sign: -1 }
];

export type OrderCreditWarning = {
	readonly held: boolean;
	readonly currency: string;
	readonly creditLimit: string | null;
	readonly creditUsed: string | null;
	readonly currentOver: string | null;
	readonly projectedUsed: string | null;
	readonly projectedOver: string | null;
};

/** Early-warning check for a sales order against the customer's latest Kingdee credit snapshot. */
export function orderCreditAssessment(
	snapshot: {
		readonly currency: string;
		readonly credit_limit: string | null;
		readonly credit_used: string | null;
		readonly credit_hold: boolean;
		readonly control_mode?: CreditEnforcementMode;
		readonly control_scope?: CreditControlScope;
	} | null,
	orderCurrency: string | null | undefined,
	draftOrderTotal: string | null | undefined
): OrderCreditWarning | null {
	if (!snapshot) return null;
	if (
		snapshot.control_mode === 'disabled' ||
		snapshot.control_mode === 'off' ||
		snapshot.control_scope === 'none'
	)
		return null;
	const amountChecked =
		snapshot.control_scope === undefined ||
		snapshot.control_scope === 'amount' ||
		snapshot.control_scope === 'both';
	const zero = BigDecimal.fromBigInt(0n);
	const limit =
		amountChecked && snapshot.credit_limit !== null
			? BigDecimal.fromStringUnsafe(snapshot.credit_limit)
			: null;
	const used =
		amountChecked && snapshot.credit_used !== null
			? BigDecimal.fromStringUnsafe(snapshot.credit_used)
			: null;
	const currentDiff = limit !== null && used !== null ? BigDecimal.subtract(used, limit) : null;
	const currentOver =
		currentDiff !== null && BigDecimal.isGreaterThan(currentDiff, zero)
			? Decimal.text(currentDiff, 2)
			: null;
	let projectedUsed: string | null = null;
	let projectedOver: string | null = null;
	if (
		limit !== null &&
		used !== null &&
		orderCurrency === snapshot.currency &&
		draftOrderTotal != null &&
		draftOrderTotal !== ''
	) {
		const added = BigDecimal.fromStringUnsafe(draftOrderTotal);
		if (BigDecimal.isGreaterThan(added, zero)) {
			const totalUsed = BigDecimal.sum(used, added);
			const diff = BigDecimal.subtract(totalUsed, limit);
			if (BigDecimal.isGreaterThan(diff, zero)) {
				projectedUsed = Decimal.text(totalUsed, 2);
				projectedOver = Decimal.text(diff, 2);
			}
		}
	}
	if (!snapshot.credit_hold && currentOver === null && projectedOver === null) return null;
	return {
		held: snapshot.credit_hold,
		currency: snapshot.currency,
		creditLimit: snapshot.credit_limit,
		creditUsed: snapshot.credit_used,
		currentOver,
		projectedUsed,
		projectedOver
	};
}

/** Advance-payment settlements (`款到` / `预付`) — helps Finance distinguish payment-pending vs credit-limit blocks. */
export function isAdvanceSettlement(name: string | null | undefined): boolean {
	if (!name) return false;
	return name.startsWith('款到') || name.includes('预付');
}

/** Where a release stands, in one word: with its approvers, approved and not audited yet, or what it came to. */
export const releaseStatus = <S extends string>(release: {
	readonly source_status: S;
	readonly approval_status: 'none' | 'approved';
	readonly $approval?: Row<'credit_releases'>['$approval'];
}) =>
	release.source_status !== 'blocked' || release.approval_status !== 'approved'
		? release.source_status
		: release.$approval === undefined
			? ('approved' as const)
			: ('awaiting' as const);

/** A DO that Kingdee would refuse to audit, as Kingdee holds it now. */
export type DeliveryNow =
	| { readonly kind: 'void' }
	| { readonly kind: 'audited'; readonly content_hash: string }
	/** Its customer's credit cannot be worked out: whatever was said of it stands. */
	| { readonly kind: 'unjudged' }
	| {
			readonly kind: 'unaudited';
			readonly content_hash: string;
			readonly blocked: boolean;
			/** Letting it through takes no higher limit than its approver agreed to. */
			readonly agreed: boolean;
	  };
/** Its release here, while it is open. */
export type OpenRelease =
	| { readonly state: 'blocked' }
	| { readonly state: 'approved'; readonly approved_content_hash: string | null };
export type ReleaseMove =
	| 'none'
	/** Open a release, or bring an open one to what Kingdee now says: an approval it had is for something else. */
	| 'block'
	/** It can be audited as it stands. */
	| 'clear'
	| 'withdraw'
	/** It was audited as approved. */
	| 'release'
	/** It was audited without an approval here. */
	| 'bypass';

/**
 * What becomes of a DO's release. Kingdee never says that it refused an audit, so a release is opened for a DO that is
 * unaudited and that its settings would refuse; an audited DO closes the one it has, and never opens one.
 */
export const releaseMove = (open: OpenRelease | null, now: DeliveryNow): ReleaseMove => {
	if (now.kind === 'unjudged') return 'none';
	if (open === null) return now.kind === 'unaudited' && now.blocked ? 'block' : 'none';
	if (now.kind === 'void') return 'withdraw';
	const asApproved = open.state === 'approved' && open.approved_content_hash === now.content_hash;
	if (now.kind === 'audited') return asApproved ? 'release' : 'bypass';
	// an approval stands until the DO is audited, even once a raised limit lets it through
	if (asApproved && now.agreed) return 'none';
	return now.blocked ? 'block' : 'clear';
};
