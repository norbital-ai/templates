// Pure zero-runtime-dep credit release policy, formula, slot allocation, warning assessment, and state transition service.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	formatDecimalFixed,
	maxDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Actor, Row } from '@norbital-ai/fuselage';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
export type CreditEnforcementMode = 'disabled' | 'off' | 'warn' | 'password' | 'block';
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

export function computeCreditExposure(
	plan: readonly PlannedCreditItem[],
	amounts: Readonly<Record<CreditAmountKey, string>>,
	billAmount: string | null
): string {
	let used: ScaledDecimal = DECIMAL_ZERO;
	for (const item of plan) {
		const amount = item.key === 'current_bill' ? billAmount : amounts[item.key];
		if (amount === null) continue;
		const value = parseDecimalUnsafe(amount);
		used = item.sign === 1 ? addDecimal(used, value) : subDecimal(used, value);
	}
	return formatDecimalFixed(used, 2);
}

export function creditBlockReasons(input: {
	readonly controlRange: number;
	readonly limit: string;
	readonly used: string;
	readonly creditDays: number;
	readonly oldestDays: number | null;
}): readonly CreditBlockReason[] {
	const overLimit =
		(input.controlRange & 1) !== 0 &&
		cmpDecimal(parseDecimalUnsafe(input.used), parseDecimalUnsafe(input.limit)) > 0;
	const overdue =
		(input.controlRange & 2) !== 0 &&
		input.oldestDays !== null &&
		input.oldestDays > input.creditDays;
	return [
		...(overLimit ? (['over_limit'] as const) : []),
		...(overdue ? (['overdue'] as const) : [])
	];
}

export const creditNeeded = (owed: string, deliveries: readonly string[]): string => {
	let sum = parseDecimalUnsafe(owed);
	for (const amount of deliveries) sum = addDecimal(sum, parseDecimalUnsafe(amount));
	return formatDecimalFixed(sum, 2);
};

export type AgreedRaise = { readonly raise_from: string; readonly raise_to: string };

export const raiseToFit = (
	credit: { readonly credit_limit: string; readonly credit_used: string },
	deliveries: readonly string[]
): AgreedRaise => ({
	raise_from: credit.credit_limit,
	raise_to: formatDecimalFixed(
		maxDecimal(
			parseDecimalUnsafe(credit.credit_limit),
			parseDecimalUnsafe(creditNeeded(credit.credit_used, deliveries))
		),
		2
	)
});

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
	readonly usedAfter: string;
	readonly limitNeeded: string;
	readonly availableAfter: string;
};

export function allocateDeliverySlots<
	T extends { readonly fid: string; readonly amount: string | null }
>(
	currentLimit: string,
	ceilingLimit: string,
	owed: string,
	deliveries: readonly T[]
): SlotAllocation<T> {
	const liveLimit = parseDecimalUnsafe(currentLimit);
	const effective = maxDecimal(liveLimit, parseDecimalUnsafe(ceilingLimit));
	let running = parseDecimalUnsafe(owed);
	const fitting: T[] = [];
	const overflow: T[] = [];
	for (const item of deliveries) {
		const amt = item.amount === null ? DECIMAL_ZERO : parseDecimalUnsafe(item.amount);
		const next = addDecimal(running, amt);
		if (cmpDecimal(next, effective) <= 0) {
			fitting.push(item);
			running = next;
		} else {
			overflow.push(item);
		}
	}
	const limitAfter = maxDecimal(liveLimit, running);
	return {
		fitting,
		overflow,
		usedAfter: formatDecimalFixed(running, 2),
		limitNeeded: formatDecimalFixed(limitAfter, 2),
		availableAfter: formatDecimalFixed(subDecimal(limitAfter, running), 2)
	};
}

export function sortCreditDeliveries<
	T extends { readonly fid: string; readonly bill_number: string; readonly bill_on?: string | null }
>(items: readonly T[]): readonly T[] {
	return [...items].sort((a, b) => {
		const dateCmp = compareAscii(a.bill_on ?? '9999-99-99', b.bill_on ?? '9999-99-99');
		if (dateCmp !== 0) return dateCmp;
		const billCmp = compareAscii(a.bill_number, b.bill_number);
		if (billCmp !== 0) return billCmp;
		return compareAscii(a.fid, b.fid);
	});
}

export function formatBillNumbers(
	items: readonly { readonly bill_number: string }[],
	maxShown = 3
): string {
	const bills = items.map((d) => d.bill_number).filter(Boolean);
	if (bills.length <= maxShown) return bills.join(', ');
	return `${bills.slice(0, maxShown).join(', ')} (+${bills.length - maxShown})`;
}

export function amountByFid(
	amounts: readonly CreditReleaseDeliveryAmount[] | null | undefined
): ReadonlyMap<string, string> {
	return new Map((amounts ?? []).map((entry) => [entry.fid, entry.amount]));
}

export function sumDeliveryAmounts(amounts: readonly (string | null | undefined)[]): string | null {
	const present = amounts.filter((value): value is string => value != null && value !== '');
	if (present.length === 0) return null;
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const amt of present) total = addDecimal(total, parseDecimalUnsafe(amt));
	return formatDecimalFixed(total, 2);
}

export function isAdvanceSettlement(name: string | null | undefined): boolean {
	if (!name) return false;
	return name.startsWith('款到') || name.includes('预付');
}

export type DeliveryNow =
	| { readonly kind: 'void' }
	| { readonly kind: 'audited'; readonly content_hash: string }
	| { readonly kind: 'unjudged' }
	| {
			readonly kind: 'unaudited';
			readonly content_hash: string;
			readonly blocked: boolean;
			readonly agreed: boolean;
	  };

export type OpenRelease =
	| { readonly state: 'blocked' }
	| { readonly state: 'approved'; readonly approved_content_hash: string | null };

export type ReleaseMove = 'none' | 'block' | 'clear' | 'withdraw' | 'release' | 'bypass';

export const releaseMove = (open: OpenRelease | null, now: DeliveryNow): ReleaseMove => {
	if (now.kind === 'unjudged') return 'none';
	if (open === null) return now.kind === 'unaudited' && now.blocked ? 'block' : 'none';
	if (now.kind === 'void') return 'withdraw';
	const asApproved = open.state === 'approved' && open.approved_content_hash === now.content_hash;
	if (now.kind === 'audited') return asApproved ? 'release' : 'bypass';
	if (asApproved && now.agreed) return 'none';
	return now.blocked ? 'block' : 'clear';
};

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
	const limit =
		amountChecked && snapshot.credit_limit !== null
			? parseDecimalUnsafe(snapshot.credit_limit)
			: null;
	const used =
		amountChecked && snapshot.credit_used !== null
			? parseDecimalUnsafe(snapshot.credit_used)
			: null;
	const currentDiff = limit !== null && used !== null ? subDecimal(used, limit) : null;
	const currentOver =
		currentDiff !== null && cmpDecimal(currentDiff, DECIMAL_ZERO) > 0
			? formatDecimalFixed(currentDiff, 2)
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
		const added = parseDecimalUnsafe(draftOrderTotal);
		if (cmpDecimal(added, DECIMAL_ZERO) > 0) {
			const totalUsed = addDecimal(used, added);
			const diff = subDecimal(totalUsed, limit);
			if (cmpDecimal(diff, DECIMAL_ZERO) > 0) {
				projectedUsed = formatDecimalFixed(totalUsed, 2);
				projectedOver = formatDecimalFixed(diff, 2);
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

export type ReleaseLinkTarget = Pick<Row<'credit_releases'>, 'id' | 'deliveries'>;
export type OrderLinkPair = {
	readonly release: Id<'credit_releases'>;
	readonly order: Id<'orders'>;
};

const isOrderId = (value: unknown): value is Id<'orders'> =>
	typeof value === 'string' && value.length > 0;

/** Pure kernel: returns the missing `(release, order)` join rows to insert for a batch of credit releases. */
export function missingCreditReleaseLinks(
	releases: readonly ReleaseLinkTarget[],
	existing: readonly OrderLinkPair[]
): readonly OrderLinkPair[] {
	const seen = new Set(existing.map((row) => `${row.release}:${row.order}`));
	const missing: OrderLinkPair[] = [];
	for (const release of releases) {
		for (const delivery of release.deliveries) {
			if (delivery.order === null || !isOrderId(delivery.order)) continue;
			const key = `${release.id}:${delivery.order}`;
			if (seen.has(key)) continue;
			seen.add(key);
			missing.push({ release: release.id, order: delivery.order });
		}
	}
	return missing;
}

export const SYNC_CREDIT_RELEASE_FIELDS = [
	'source',
	'source_status',
	'party',
	'currency',
	'deliveries',
	'delivery_amounts',
	'delivery_count',
	'bill_numbers',
	'total_amount',
	'block_reasons',
	'released_by',
	'released_at',
	'external_code',
	'observed_at'
] as const;

export type SyncCreditReleaseField = (typeof SYNC_CREDIT_RELEASE_FIELDS)[number];

/** Selected DOs of an approval request (explicit `approved_fids`, else all blocked DOs). */
export const selectedDeliveriesOf = (
	deliveries: readonly CreditReleaseDeliveryItem[],
	approvedFids: readonly string[] | null | undefined
): readonly CreditReleaseDeliveryItem[] => {
	const blocked = deliveries.filter((d) => d.status === 'blocked');
	if (!approvedFids || approvedFids.length === 0) return blocked;
	const chosen = new Set(approvedFids);
	return blocked.filter((d) => chosen.has(d.fid));
};

export type CreditSnapshotCheck = {
	readonly party: Id<'parties'>;
	readonly credit_limit: string | null;
	readonly credit_used: string | null;
};

export type CreditReleaseRefusalKey =
	| 'errors.credit_release_not_blocked'
	| 'errors.credit_release_changed'
	| 'errors.credit_release_outgrown'
	| 'errors.credit_limit_unknown'
	| 'errors.credit_release_locked'
	| 'errors.credit_release_sync_field'
	| 'errors.credit_release_approval_only'
	| 'errors.credit_route_required'
	| 'errors.credit_raise_overdue_only'
	| 'errors.credit_release_not_approved';

export type CreditReleaseRefusal = {
	readonly ok: false;
	readonly row: number;
	readonly key: CreditReleaseRefusalKey;
	readonly field?: 'route' | 'raise_to' | SyncCreditReleaseField;
};

export type CreditReleaseApprovingRow = {
	readonly party: Id<'parties'>;
	readonly source_status: CreditDeliveryStatus;
	readonly approval_status: 'none' | 'approved';
	readonly route: 'one_time' | 'permanent' | null;
	readonly raise_from: string | null;
	readonly raise_to: string | null;
	readonly deliveries: readonly CreditReleaseDeliveryItem[];
	readonly delivery_amounts: readonly CreditReleaseDeliveryAmount[] | null;
	readonly approved_fids: readonly string[] | null;
	readonly approved_hashes: readonly CreditReleaseApprovedHash[] | null;
};

export function validateCreditReleaseApproving(
	rows: readonly CreditReleaseApprovingRow[],
	credits: readonly CreditSnapshotCheck[]
): { readonly ok: true } | CreditReleaseRefusal {
	for (const [i, before] of rows.entries()) {
		if (before.source_status !== 'blocked')
			return { ok: false, row: i, key: 'errors.credit_release_not_blocked' };
		if (before.approval_status !== 'approved') continue;
		const selected = selectedDeliveriesOf(before.deliveries, before.approved_fids);
		const approvedHashes = approvedHashByFid(before.approved_hashes);
		if (selected.length === 0 || selected.some((d) => approvedHashes.get(d.fid) !== d.content_hash))
			return { ok: false, row: i, key: 'errors.credit_release_changed' };
		if (before.route !== 'permanent') continue;
		if (before.raise_from === null || before.raise_to === null)
			return { ok: false, row: i, key: 'errors.credit_release_outgrown', field: 'route' };
		const credit = credits.find(({ party }) => party === before.party);
		if (!credit || credit.credit_limit === null || credit.credit_used === null)
			return { ok: false, row: i, key: 'errors.credit_limit_unknown', field: 'route' };
		if (
			cmpDecimal(parseDecimalUnsafe(credit.credit_limit), parseDecimalUnsafe(before.raise_from)) < 0
		)
			return { ok: false, row: i, key: 'errors.credit_release_outgrown', field: 'route' };
		const amounts = amountByFid(before.delivery_amounts);
		const slots = allocateDeliverySlots(
			credit.credit_limit,
			before.raise_to,
			credit.credit_used,
			selected.map((d) => ({ fid: d.fid, amount: amounts.get(d.fid) ?? null }))
		);
		if (slots.fitting.length === 0)
			return { ok: false, row: i, key: 'errors.credit_release_outgrown', field: 'route' };
	}
	return { ok: true };
}

type CreditReleaseSetShape = {
	readonly approval_status?: 'none' | 'approved' | undefined;
	readonly route?: 'one_time' | 'permanent' | null | undefined;
	readonly raise_from?: string | null | undefined;
	readonly raise_to?: string | null | undefined;
	readonly approved_fids?: readonly string[] | null | undefined;
	readonly approved_hashes?: readonly CreditReleaseApprovedHash[] | null | undefined;
	readonly audit_asked_at?: unknown;
	readonly deliveries?: readonly CreditReleaseDeliveryItem[] | undefined;
} & Partial<Readonly<Record<SyncCreditReleaseField, unknown>>>;

export type CreditReleaseUpdateChange<TSet extends CreditReleaseSetShape = CreditReleaseSetShape> =
	{
		readonly before: CreditReleaseApprovingRow;
		readonly set: TSet;
		readonly after: Pick<
			CreditReleaseApprovingRow,
			'party' | 'source_status' | 'approval_status' | 'route'
		>;
	};

export function planCreditReleaseSyncUpdates<TSet extends CreditReleaseSetShape>(
	changes: readonly CreditReleaseUpdateChange<TSet>[]
):
	| { readonly ok: true; readonly sets: readonly (TSet & CreditReleaseSetShape)[] }
	| CreditReleaseRefusal {
	const sets: (TSet & CreditReleaseSetShape)[] = [];
	for (const [i, { before, set, after }] of changes.entries()) {
		if (before.approval_status === 'none' && after.approval_status === 'approved')
			return { ok: false, row: i, key: 'errors.credit_release_approval_only' };
		if (
			before.approval_status === 'approved' &&
			after.approval_status === 'approved' &&
			after.source_status === 'blocked' &&
			set.deliveries !== undefined
		) {
			const chosen = new Set(before.approved_fids ?? []);
			const approvedHashes = approvedHashByFid(before.approved_hashes);
			const changedApproved = set.deliveries.some((d) => {
				if (d.status !== 'blocked') return false;
				if (chosen.size > 0 && !chosen.has(d.fid)) return false;
				const expected = approvedHashes.get(d.fid);
				return expected !== undefined && d.content_hash !== expected;
			});
			if (changedApproved) {
				sets.push({
					...set,
					approval_status: 'none' as const,
					route: null,
					raise_from: null,
					raise_to: null,
					approved_fids: null,
					approved_hashes: null
				});
				continue;
			}
		}
		sets.push(set);
	}
	return { ok: true, sets };
}

export function planCreditReleaseMemberUpdates<TSet extends CreditReleaseSetShape>(
	changes: readonly CreditReleaseUpdateChange<TSet>[],
	credits: readonly CreditSnapshotCheck[]
):
	| { readonly ok: true; readonly sets: readonly (TSet & CreditReleaseSetShape)[] }
	| CreditReleaseRefusal {
	for (const [i, { before, set }] of changes.entries()) {
		if (before.source_status === 'released' || before.source_status === 'bypassed')
			return { ok: false, row: i, key: 'errors.credit_release_locked' };
		if (before.source_status !== 'blocked')
			return { ok: false, row: i, key: 'errors.credit_release_not_blocked' };
		const forbidden = SYNC_CREDIT_RELEASE_FIELDS.find((field) => set[field] !== undefined);
		if (forbidden !== undefined)
			return { ok: false, row: i, key: 'errors.credit_release_sync_field', field: forbidden };
	}

	const sets: (TSet & CreditReleaseSetShape)[] = [];
	for (const [i, { before, set, after }] of changes.entries()) {
		if (before.approval_status === 'approved' && after.approval_status === 'none')
			return { ok: false, row: i, key: 'errors.credit_release_approval_only' };
		if (before.approval_status === 'none' && after.approval_status === 'approved') {
			if (set.raise_from !== undefined || set.approved_hashes !== undefined)
				return { ok: false, row: i, key: 'errors.credit_release_approval_only' };
			if (after.route !== 'one_time' && after.route !== 'permanent')
				return { ok: false, row: i, key: 'errors.credit_route_required', field: 'route' };
			const blocked = before.deliveries.filter((d) => d.status === 'blocked');
			const blockedFids = new Set(blocked.map((d) => d.fid));
			let selectedFids: readonly string[];
			if (set.approved_fids !== undefined && set.approved_fids !== null) {
				const unique = [...new Set(set.approved_fids)];
				if (unique.length === 0 || unique.some((fid) => !blockedFids.has(fid)))
					return { ok: false, row: i, key: 'errors.credit_release_not_blocked' };
				selectedFids = blocked.filter((d) => unique.includes(d.fid)).map((d) => d.fid);
			} else {
				selectedFids = blocked.map((d) => d.fid);
			}
			if (selectedFids.length === 0)
				return { ok: false, row: i, key: 'errors.credit_release_not_blocked' };
			const chosen = new Set(selectedFids);
			const selected = blocked.filter((d) => chosen.has(d.fid));
			const approved_hashes = selected.map((d) => ({ fid: d.fid, hash: d.content_hash }));
			if (after.route === 'one_time') {
				if (set.raise_to !== undefined && set.raise_to !== null)
					return {
						ok: false,
						row: i,
						key: 'errors.credit_release_approval_only',
						field: 'raise_to'
					};
				sets.push({
					...set,
					approved_fids: [...selectedFids],
					approved_hashes,
					raise_from: null,
					raise_to: null
				});
				continue;
			}
			if (!selected.some((d) => d.block_reasons.includes('over_limit')))
				return { ok: false, row: i, key: 'errors.credit_raise_overdue_only', field: 'route' };
			const credit = credits.find(({ party }) => party === after.party);
			if (!credit || credit.credit_limit === null || credit.credit_used === null)
				return { ok: false, row: i, key: 'errors.credit_limit_unknown', field: 'route' };
			const amounts = amountByFid(before.delivery_amounts);
			const selectedWithAmounts = selected.map((d) => ({
				fid: d.fid,
				amount: amounts.get(d.fid) ?? null
			}));
			const defaultRaise = raiseToFit(
				{ credit_limit: credit.credit_limit, credit_used: credit.credit_used },
				selectedWithAmounts.flatMap(({ amount }) => (amount === null ? [] : [amount]))
			);
			let targetRaiseTo = defaultRaise.raise_to;
			if (set.raise_to !== undefined && set.raise_to !== null) {
				if (
					cmpDecimal(parseDecimalUnsafe(set.raise_to), parseDecimalUnsafe(credit.credit_limit)) < 0
				)
					return { ok: false, row: i, key: 'errors.credit_release_outgrown', field: 'raise_to' };
				const slots = allocateDeliverySlots(
					credit.credit_limit,
					set.raise_to,
					credit.credit_used,
					selectedWithAmounts
				);
				if (slots.fitting.length === 0)
					return { ok: false, row: i, key: 'errors.credit_release_outgrown', field: 'raise_to' };
				targetRaiseTo = set.raise_to;
			}
			sets.push({
				...set,
				approved_fids: [...selectedFids],
				approved_hashes,
				raise_from: defaultRaise.raise_from,
				raise_to: targetRaiseTo
			});
			continue;
		}
		if (
			set.route !== undefined ||
			set.raise_from !== undefined ||
			set.raise_to !== undefined ||
			set.approved_fids !== undefined ||
			set.approved_hashes !== undefined
		)
			return { ok: false, row: i, key: 'errors.credit_release_approval_only' };
		if (set.audit_asked_at !== undefined && before.approval_status !== 'approved')
			return { ok: false, row: i, key: 'errors.credit_release_not_approved' };
		sets.push(set);
	}
	return { ok: true, sets };
}

export type CreditReleaseUpdateMode = 'approving' | 'sync' | 'member';

/** Classifies a `credit_releases.update` write into approving re-check, Kingdee sync, or member request. */
export const creditReleaseUpdateMode = (
	approving: boolean,
	actor: Actor
): CreditReleaseUpdateMode =>
	approving ? 'approving' : actor.kind === 'system' && 'sync' in actor.by ? 'sync' : 'member';

/** Returns the distinct customer parties whose live credit snapshots must be read for this update batch. */
export function creditReleaseUpdateParties(
	mode: CreditReleaseUpdateMode,
	changes: readonly CreditReleaseUpdateChange[]
): readonly Id<'parties'>[] {
	if (mode === 'sync') return [];
	if (mode === 'approving') {
		return [
			...new Set(
				changes.flatMap(({ before }) =>
					before.approval_status === 'approved' && before.route === 'permanent'
						? [before.party]
						: []
				)
			)
		];
	}
	return [
		...new Set(
			changes.flatMap(({ before, after }) =>
				before.approval_status === 'none' && after.approval_status === 'approved'
					? [after.party]
					: []
			)
		)
	];
}

/** Dispatches a `credit_releases.update` batch through approving validation, sync supersession, or member planning. */
export function planCreditReleaseUpdates<TSet extends CreditReleaseSetShape>(
	mode: CreditReleaseUpdateMode,
	changes: readonly CreditReleaseUpdateChange<TSet>[],
	credits: readonly CreditSnapshotCheck[]
):
	| { readonly ok: true; readonly sets: readonly (TSet & CreditReleaseSetShape)[] }
	| CreditReleaseRefusal {
	if (mode === 'approving') {
		const check = validateCreditReleaseApproving(
			changes.map(({ before }) => before),
			credits
		);
		return check.ok ? { ok: true, sets: changes.map(({ set }) => set) } : check;
	}
	if (mode === 'sync') return planCreditReleaseSyncUpdates(changes);
	return planCreditReleaseMemberUpdates(changes, credits);
}
