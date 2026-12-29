// Pure zero-runtime-dep daily unfulfilled SO/PO warning evaluation with downstream per-warehouse trajectory impact.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import {
	impact,
	project,
	type DatedAhead,
	type Delivery,
	type OpenLine,
	type Projection
} from '../projection/+service.js';
import { displayUnit, formatQty, qtyToDisplay } from '../quantities/+service.js';

const MAX_NAMED_DOWNSTREAM = 3;

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const amount = (quantity: string, unit: string) =>
	`${qtyToDisplay(quantity, unit) ?? quantity} ${displayUnit(unit, 'en') || unit}`;

export type StaffRole = 'manager' | 'logistics' | 'procurement' | 'finance';
export type StaffLookup = (...names: readonly StaffRole[]) => readonly Id<'sys_user'>[];

export type FulfillmentFinding = {
	readonly subject: string;
	readonly order: Id<'orders'> | null;
	readonly line: string;
	readonly people: readonly Id<'sys_user'>[];
};

export type FulfillmentProduct = {
	readonly product: string;
	readonly parts: {
		readonly unit: string | null;
		readonly stock: ReadonlyMap<string | null, ScaledDecimal> | null;
		readonly lines: readonly OpenLine[];
		readonly dated_ahead: readonly DatedAhead[];
	};
	readonly projection: Projection;
};

const concerned = (staff: StaffLookup, owner: Id<'sys_user'> | null): readonly Id<'sys_user'>[] => [
	...new Set([...staff('manager', 'logistics'), ...(owner !== null ? [owner] : [])])
];

const formatShortList = (deliveries: readonly Delivery[], unit: string | null): string => {
	if (deliveries.length === 0) return 'No downstream shortage';
	const shown = deliveries.slice(0, MAX_NAMED_DOWNSTREAM).map((d) => {
		const name = d.line.kind === 'order' ? d.line.orderNumber : 'Other SO';
		const short =
			d.answer.kind === 'short' ? ` (−${amount(formatQty(d.answer.by), unit ?? d.line.unit)})` : '';
		return `${name}${short}`;
	});
	const extra =
		deliveries.length > MAX_NAMED_DOWNSTREAM ? ` +${deliveries.length - MAX_NAMED_DOWNSTREAM}` : '';
	return `${deliveries.length} downstream SO${deliveries.length === 1 ? '' : 's'} short: ${shown.join(', ')}${extra}`;
};

type RankedFinding = {
	readonly finding: FulfillmentFinding;
	/** Number of downstream SOs pushed into (or deeper into) shortage. */
	readonly shortCount: number;
	/** Total downstream shortage quantity across impacted SOs. */
	readonly shortQty: ScaledDecimal;
	/** Upcoming orders (`0`) rank ahead of overdue orders (`1`) within equal shortage severity. */
	readonly overdueRank: 0 | 1;
	/** Days until due (upcoming) or days overdue (past due) — smaller = more urgent. */
	readonly urgencyDays: number;
};

const totalShortQty = (deliveries: readonly Delivery[]): ScaledDecimal =>
	deliveries.reduce(
		(acc, d) => (d.answer.kind === 'short' ? addDecimal(acc, d.answer.by) : acc),
		DECIMAL_ZERO
	);

const rankFindings = (entries: readonly RankedFinding[]): readonly FulfillmentFinding[] =>
	entries
		.toSorted((a, b) => {
			if (b.shortCount > 0 !== a.shortCount > 0) return b.shortCount > 0 ? 1 : -1;
			if (b.shortCount !== a.shortCount) return b.shortCount - a.shortCount;
			const qtyCmp = cmpDecimal(b.shortQty, a.shortQty);
			if (qtyCmp !== 0) return qtyCmp;
			if (a.overdueRank !== b.overdueRank) return a.overdueRank - b.overdueRank;
			if (a.urgencyDays !== b.urgencyDays) return a.urgencyDays - b.urgencyDays;
			return compareAscii(a.finding.subject, b.finding.subject);
		})
		.map(({ finding }) => finding);

/**
 * Pure kernel: evaluates every upcoming unfulfilled Sales Order (due within `unfulfilledSoDays`) and every
 * upcoming unfulfilled linked Purchase Order (due within `unfulfilledPoDays`), plus any overdue SO/PO that
 * actually impacts downstream stock — simulating exact per-warehouse downstream impact:
 * - **Upcoming PO (`date >= today`):** removes the PO's open arrival from `project()` and computes `impact()`
 *   to name every downstream SO that goes short (or shorter) if the PO fails to arrive.
 * - **Overdue PO (`date < today`):** surfaced here only when it would relieve currently short downstream SOs
 *   (non-shortage overdue POs already appear once under Purchase overdue).
 * - **Overdue SO (`date < today`):** surfaced here only when fulfilling it now would push downstream SOs short
 *   (non-shortage overdue SOs already appear once under Delivery overdue).
 * - **Upcoming SO (`date >= today`):** reports open qty, DO status, own shortage, and any downstream SOs
 *   impacted in the same warehouse under the current trajectory.
 * Results are ranked with shortage-causing orders strictly first.
 */
export function unfulfilledWithDownstreamImpact(input: {
	readonly today: PlainDate;
	readonly products: readonly FulfillmentProduct[];
	readonly unfulfilledSoDays: number;
	readonly unfulfilledPoDays: number;
	readonly onDeliveryOrder: ReadonlySet<string>;
	readonly staff: StaffLookup;
}): {
	readonly unfulfilled_so: readonly FulfillmentFinding[];
	readonly unfulfilled_po: readonly FulfillmentFinding[];
} {
	const soCutoff = PlainDate.addDays(input.today, input.unfulfilledSoDays);
	const poCutoff = PlainDate.addDays(input.today, input.unfulfilledPoDays);
	const unfulfilled_so: RankedFinding[] = [];
	const unfulfilled_po: RankedFinding[] = [];

	for (const product of input.products) {
		const { parts, projection } = product;
		const unit = parts.unit;
		const basis = {
			today: input.today,
			stock: parts.stock,
			unit,
			datedAhead: parts.dated_ahead
		};

		// 1. Upcoming linked POs due within threshold
		for (const arrival of projection.arrivals) {
			const { line, day } = arrival;
			if (line.kind !== 'order' || !line.linked || line.orderId === null || day > poCutoff)
				continue;
			const withoutPo = project({
				...basis,
				lines: parts.lines.filter((candidate) => candidate.lineId !== line.lineId)
			});
			const hit = impact(projection, withoutPo)
				.filter(({ worse }) => worse)
				.map(({ becomes }) => becomes);
			const daysLeft = PlainDate.diffDays(day, input.today);
			const timing = daysLeft === 0 ? 'Due today' : `Due in ${daysLeft}d (${day})`;
			unfulfilled_po.push({
				shortCount: hit.length,
				shortQty: totalShortQty(hit),
				overdueRank: 0,
				urgencyDays: daysLeft,
				finding: {
					subject: `unfulfilled_po:${line.lineId}`,
					order: line.orderId,
					line: [
						timing,
						product.product,
						`${amount(line.openQty, line.unit)} open`,
						`If unfulfilled: ${formatShortList(hit, unit)}`
					].join(' · '),
					people: concerned(input.staff, line.ownerId)
				}
			});
		}

		// 2. Overdue linked POs: surface here only when they actively block/relieve downstream shortages
		for (const { line, why } of projection.uncounted) {
			if (
				why !== 'passed' ||
				line.direction !== 'purchasing' ||
				line.kind !== 'order' ||
				!line.linked ||
				line.orderId === null ||
				line.date === null
			)
				continue;
			const overdueDays = PlainDate.diffDays(input.today, line.date);
			const withPoToday = project({
				...basis,
				lines: parts.lines.map((candidate) =>
					candidate.lineId === line.lineId ? { ...candidate, date: input.today } : candidate
				)
			});
			// Downstream SOs currently short that this overdue PO would cover/relieve if it arrived today.
			const relieved = impact(projection, withPoToday)
				.filter(
					({ was, becomes }) =>
						was.answer.kind === 'short' &&
						(becomes.answer.kind !== 'short' || cmpDecimal(becomes.answer.by, was.answer.by) < 0)
				)
				.map(({ was }) => was);
			if (relieved.length === 0) continue;
			unfulfilled_po.push({
				shortCount: relieved.length,
				shortQty: totalShortQty(relieved),
				overdueRank: 1,
				urgencyDays: overdueDays,
				finding: {
					subject: `unfulfilled_po:${line.lineId}`,
					order: line.orderId,
					line: [
						`Overdue ${overdueDays}d (${line.date})`,
						product.product,
						`${amount(line.openQty, line.unit)} open`,
						`Blocking ${formatShortList(relieved, unit)}`
					].join(' · '),
					people: concerned(input.staff, line.ownerId)
				}
			});
		}

		// 3. Upcoming SOs due within threshold
		for (const delivery of projection.deliveries) {
			const { line, day, answer } = delivery;
			if (line.kind !== 'order' || line.orderId === null || day > soCutoff) continue;
			const daysLeft = PlainDate.diffDays(day, input.today);
			const timing = daysLeft === 0 ? 'Due today' : `Due in ${daysLeft}d (${day})`;
			const hasDo = input.onDeliveryOrder.has(line.lineId);
			// Downstream SOs in the same warehouse on or after this delivery that are short on current trajectory.
			const downstreamShort = projection.deliveries.filter(
				(other) =>
					other.line.lineId !== line.lineId &&
					other.line.regionKey === line.regionKey &&
					other.day >= day &&
					other.answer.kind === 'short'
			);
			const statusPart =
				answer.kind === 'short'
					? `Short −${amount(formatQty(answer.by), unit ?? line.unit)}`
					: hasDo
						? 'DO drafted'
						: 'No DO';
			const impactPart =
				downstreamShort.length > 0
					? `Trajectory: ${formatShortList(downstreamShort, unit)}`
					: 'Trajectory: no downstream shortage';
			const severityList =
				answer.kind === 'short' ? [delivery, ...downstreamShort] : downstreamShort;
			unfulfilled_so.push({
				shortCount: severityList.length,
				shortQty: totalShortQty(severityList),
				overdueRank: 0,
				urgencyDays: daysLeft,
				finding: {
					subject: `unfulfilled_so:${line.lineId}`,
					order: line.orderId,
					line: [
						timing,
						product.product,
						`${amount(line.openQty, line.unit)} open`,
						statusPart,
						impactPart
					].join(' · '),
					people: concerned(input.staff, line.ownerId)
				}
			});
		}

		// 4. Overdue SOs: surface here only when fulfilling them now would push downstream SOs short
		for (const { line, why } of projection.uncounted) {
			if (
				why !== 'passed' ||
				line.direction !== 'sales' ||
				line.kind !== 'order' ||
				line.orderId === null ||
				line.date === null
			)
				continue;
			const overdueDays = PlainDate.diffDays(input.today, line.date);
			const injected: OpenLine = { ...line, date: input.today, reserved: '0' };
			const withLateSo = project({
				...basis,
				lines: parts.lines.map((candidate) =>
					candidate.lineId === line.lineId ? injected : candidate
				)
			});
			const hit = impact(projection, withLateSo)
				.filter(({ worse, becomes }) => worse && becomes.line.lineId !== line.lineId)
				.map(({ becomes }) => becomes);
			if (hit.length === 0) continue;
			unfulfilled_so.push({
				shortCount: hit.length,
				shortQty: totalShortQty(hit),
				overdueRank: 1,
				urgencyDays: overdueDays,
				finding: {
					subject: `unfulfilled_so:${line.lineId}`,
					order: line.orderId,
					line: [
						`Overdue ${overdueDays}d (${line.date})`,
						product.product,
						`${amount(line.openQty, line.unit)} open`,
						`If fulfilled now: ${formatShortList(hit, unit)}`
					].join(' · '),
					people: concerned(input.staff, line.ownerId)
				}
			});
		}
	}

	return {
		unfulfilled_so: rankFindings(unfulfilled_so),
		unfulfilled_po: rankFindings(unfulfilled_po)
	};
}
