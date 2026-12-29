// Direct-import formal verification of `./+service.ts` (past-order outcomes, group-date precedence, others subtraction/deletion, datedBefore clamping, lastMovedOn).
import { PlainDate, cmpDecimal, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import {
	datedBefore,
	lastMovedOn,
	outcomeOf,
	pastLinesRead,
	pastOthersOf,
	pastOthersRead,
	plannedOn,
	type PastLine
} from './+service.ts';

type Shipped = '0' | '5' | '10';
type UntilCase = 'past' | 'future';
type BucketCount = 1 | 2;

const TODAY = PlainDate.unsafe('2026-06-15');
const GROUP_PAST = PlainDate.unsafe('2026-06-12');
const PAST = PlainDate.unsafe('2026-06-10');
const EARLIER = PlainDate.unsafe('2026-06-05');
const FUTURE = PlainDate.unsafe('2026-06-20');

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError(`Empty test id`);
	return raw;
};

let shipped: Shipped = '0';
let closed = false;
let readOwn = false;
let untilCase: UntilCase = 'future';
let bucketCount: BucketCount = 2;
let active = true;
let hasGroupDate = false;

export function setPastOutcome(s: Shipped, isClosed: boolean, isActive: boolean) {
	shipped = s;
	closed = isClosed;
	active = isActive;
	hasGroupDate = false;
	readOwn = false;
	bucketCount = 2;
	untilCase = 'future';
}

export function setPastBucketsAndDates(
	includeOwn: boolean,
	count: BucketCount,
	groupDate: boolean,
	u: UntilCase
) {
	shipped = '0';
	closed = false;
	active = true;
	readOwn = includeOwn;
	bucketCount = count;
	hasGroupDate = groupDate;
	untilCase = u;
}

/** Outcomes respect shipped > closed/inactive > partial > none; group date overrides order date; bucket subtraction deletes zeroed buckets; datedBefore clamps at today. */
export function pastOutcomesAndOthersSubtractionSound() {
	const p1 = testId<'products'>('p1');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const w1 = testId<'warehouses'>('w1');
	const w2 = testId<'warehouses'>('w2');

	const expectedDay = hasGroupDate ? GROUP_PAST : PAST;
	const line: PastLine = {
		id: l1,
		product: p1,
		unit: 't',
		quantity: '10',
		shipped_quantity: shipped,
		line_closed: closed,
		order: {
			id: o1,
			number: 'SO-1',
			direction: 'sales',
			warehouse: w1,
			estimated_delivery_date: PAST,
			active
		},
		group: hasGroupDate ? { estimated_delivery_date: GROUP_PAST } : null
	};
	if (plannedOn(line) !== expectedDay) return false;

	const out = outcomeOf(line, TODAY);
	if (shipped === '10' && out !== 'fulfilled') return false;
	if (shipped !== '10' && (closed || !active) && out !== 'closed') return false;
	if (shipped === '5' && !closed && active && out !== 'part') return false;
	if (shipped === '0' && !closed && active && out !== 'none') return false;

	const sums = [
		{
			key: {
				product: p1,
				unit: 't',
				quantity: '10.000',
				shipped_quantity: shipped,
				line_closed: closed,
				'order.direction': 'sales' as const,
				'order.warehouse': w1,
				'order.active': active,
				'order.estimated_delivery_date': PAST,
				'group.estimated_delivery_date': hasGroupDate ? GROUP_PAST : null
			},
			count: bucketCount
		},
		{
			key: {
				product: p1,
				unit: 't',
				quantity: '10.000',
				shipped_quantity: shipped,
				line_closed: closed,
				'order.direction': 'sales' as const,
				'order.warehouse': w2,
				'order.active': active,
				'order.estimated_delivery_date': PAST,
				'group.estimated_delivery_date': hasGroupDate ? GROUP_PAST : null
			},
			count: 1
		}
	];
	const others = pastOthersOf(sums, readOwn ? [line] : [], TODAY);
	const remainingW1 = readOwn ? bucketCount - 1 : bucketCount;
	const expectedRows = remainingW1 > 0 ? 2 : 1;
	if (others.length !== expectedRows) return false;

	const rowW1 = others.find((entry) => entry.warehouse === w1);
	const rowW2 = others.find((entry) => entry.warehouse === w2);
	if (!rowW2 || rowW2.lines !== 1 || rowW2.day !== expectedDay) return false;
	if (remainingW1 === 0) {
		if (rowW1 !== undefined) return false;
	} else {
		if (!rowW1 || rowW1.lines !== remainingW1 || rowW1.day !== expectedDay) return false;
		if (cmpDecimal(rowW1.quantity, parseDecimalUnsafe(String(remainingW1 * 10))) !== 0)
			return false;
	}

	const until = untilCase === 'past' ? PAST : FUTURE;
	const expectedLt = untilCase === 'past' ? PAST : TODAY;
	const filter = datedBefore(TODAY, { from: EARLIER, until });
	if (
		filter.or[0].group.is.estimated_delivery_date.lt !== expectedLt ||
		filter.or[1].order.is.estimated_delivery_date.lt !== expectedLt
	)
		return false;

	const linesRead = pastLinesRead(TODAY, { from: EARLIER, until }, p1);
	const othersReadSpec = pastOthersRead(TODAY, { from: EARLIER, until }, p1);
	if (linesRead.name !== 'past' || othersReadSpec.name !== 'flow') return false;
	if (linesRead.where.or[0].group.is.estimated_delivery_date.lt !== expectedLt) return false;

	const moved = lastMovedOn([
		{
			issued_on: EARLIER,
			items: [{ order_line_id: l1, quantity: '5', unit: 't', product_name: 'P1' }]
		},
		{
			issued_on: PAST,
			items: [{ order_line_id: l1, quantity: '-2', unit: 't', product_name: 'P1' }]
		}
	]);
	return moved.get(l1) === EARLIER;
}
