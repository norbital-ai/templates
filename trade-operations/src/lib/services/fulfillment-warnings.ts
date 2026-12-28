import { BigDecimal, Context, Effect, Layer } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { amount, concerned, type Staff } from '../order-notices.js';
import { impact, project, type Delivery, type OpenLine } from '../projection.js';
import { formatQty } from '../quantities.js';
import type { ProductStock } from '../stock-availability.js';
import type { Finding } from '../warnings.js';

const MAX_NAMED_DOWNSTREAM = 3;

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

/**
 * Pure kernel: evaluates every unfulfilled Sales Order (due within `unfulfilledSoDays` or overdue) and every
 * unfulfilled linked Purchase Order (due within `unfulfilledPoDays` or overdue), simulating exact downstream
 * impact if the current trajectory remains:
 * - **Upcoming PO (`date >= today`):** removes the PO's open arrival from `project()` and computes `impact()`
 *   to name every downstream SO that goes short (or shorter) if the PO fails to arrive.
 * - **Overdue PO (`date < today`):** simulates what currently short downstream SOs depend on this late PO.
 * - **Overdue SO (`date < today`):** injects the late SO's open qty on `today` into `project()` and computes
 *   `impact()` to name every downstream SO that goes short if the late SO still claims stock.
 * - **Upcoming SO (`date >= today`):** reports open qty, DO status, own shortage, and any downstream SOs
 *   impacted under the current trajectory.
 */
export function unfulfilledWithDownstreamImpact(input: {
	readonly today: PlainDate;
	readonly products: readonly ProductStock[];
	readonly unfulfilledSoDays: number;
	readonly unfulfilledPoDays: number;
	readonly onDeliveryOrder: ReadonlySet<string>;
	readonly staff: Staff;
}): {
	readonly unfulfilled_so: readonly Finding[];
	readonly unfulfilled_po: readonly Finding[];
} {
	const soCutoff = PlainDate.addDays(input.today, input.unfulfilledSoDays);
	const poCutoff = PlainDate.addDays(input.today, input.unfulfilledPoDays);
	const unfulfilled_so: Finding[] = [];
	const unfulfilled_po: Finding[] = [];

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
				subject: `unfulfilled_po:${line.lineId}`,
				order: line.orderId,
				line: [
					timing,
					product.product,
					`${amount(line.openQty, line.unit)} open`,
					`If unfulfilled: ${formatShortList(hit, unit)}`
				].join(' · '),
				people: concerned(input.staff, line.ownerId)
			});
		}

		// 2. Overdue linked POs (excluded from live projection because date < today)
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
						(becomes.answer.kind !== 'short' ||
							BigDecimal.isLessThan(becomes.answer.by, was.answer.by))
				)
				.map(({ was }) => was);
			unfulfilled_po.push({
				subject: `unfulfilled_po:${line.lineId}`,
				order: line.orderId,
				line: [
					`Overdue ${overdueDays}d (${line.date})`,
					product.product,
					`${amount(line.openQty, line.unit)} open`,
					relieved.length > 0
						? `Blocking ${formatShortList(relieved, unit)}`
						: 'No downstream shortage'
				].join(' · '),
				people: concerned(input.staff, line.ownerId)
			});
		}

		// 3. Upcoming SOs due within threshold
		for (const delivery of projection.deliveries) {
			const { line, day, answer } = delivery;
			if (line.kind !== 'order' || line.orderId === null || day > soCutoff) continue;
			const daysLeft = PlainDate.diffDays(day, input.today);
			const timing = daysLeft === 0 ? 'Due today' : `Due in ${daysLeft}d (${day})`;
			const hasDo = input.onDeliveryOrder.has(line.lineId);
			// Downstream SOs on or after this delivery that are short on current trajectory.
			const downstreamShort = projection.deliveries.filter(
				(other) =>
					other.line.lineId !== line.lineId && other.day >= day && other.answer.kind === 'short'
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
			unfulfilled_so.push({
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
			});
		}

		// 4. Overdue SOs (excluded from live projection — simulate impact if still fulfilled today)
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
			unfulfilled_so.push({
				subject: `unfulfilled_so:${line.lineId}`,
				order: line.orderId,
				line: [
					`Overdue ${overdueDays}d (${line.date})`,
					product.product,
					`${amount(line.openQty, line.unit)} open`,
					`If fulfilled now: ${formatShortList(hit, unit)}`
				].join(' · '),
				people: concerned(input.staff, line.ownerId)
			});
		}
	}

	return { unfulfilled_so, unfulfilled_po };
}

export interface FulfillmentWarningServiceShape {
	readonly evaluateDailyFulfillment: (
		input: Parameters<typeof unfulfilledWithDownstreamImpact>[0]
	) => Effect.Effect<ReturnType<typeof unfulfilledWithDownstreamImpact>>;
}

export class FulfillmentWarningService extends Context.Service<
	FulfillmentWarningService,
	FulfillmentWarningServiceShape
>()('trade/FulfillmentWarningService') {}

export const FulfillmentWarningServiceLive = Layer.succeed(FulfillmentWarningService, {
	evaluateDailyFulfillment: (input) => Effect.sync(() => unfulfilledWithDownstreamImpact(input))
});
