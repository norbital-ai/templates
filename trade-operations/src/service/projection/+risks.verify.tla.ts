// Direct-import formal verification of `./+service.ts` (`risksOf` urgency ordering, overdue SO/PO, unassigned PO `no_warehouse`, and unplaced surfacing).
import { PlainDate, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import { project, risksOf, type OpenLine } from './+service.ts';

const TODAY = PlainDate.unsafe('2026-06-15');
const PAST = PlainDate.unsafe('2026-06-10');

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError(`Empty test id`);
	return raw;
};

let includeShortage = true;
let includeOverdueSale = true;
let includeOverduePo = true;
let includeUnassignedPo = true;
let includeUnplaced = true;

export function setOrderRisks(sh: boolean, ovSale: boolean, ovPo: boolean) {
	includeShortage = sh;
	includeOverdueSale = ovSale;
	includeOverduePo = ovPo;
}

export function setDetailRisks(unassignedPo: boolean, unplaced: boolean) {
	includeUnassignedPo = unassignedPo;
	includeUnplaced = unplaced;
}

/** `risksOf` strictly orders shortages before overdue sales before overdue purchases before detail notices (including unassigned PO `no_warehouse`). */
export function risksRankedByUrgency() {
	const lines: OpenLine[] = [
		...(includeShortage
			? [
					{
						kind: 'order' as const,
						lineId: 'l_short',
						line: null,
						orderId: testId<'orders'>('ord-so1'),
						orderNumber: 'SO-1',
						direction: 'sales' as const,
						linked: true,
						ownerId: null,
						ownerName: null,
						batchLabel: '',
						date: TODAY,
						openQty: '10',
						reserved: '0',
						unit: 't',
						orderedOn: TODAY,
						createdAt: '2026-06-15T01:00:00Z',
						regionKey: 'warehouse:w1',
						unaudited: false,
						held: false
					}
				]
			: []),
		...(includeOverdueSale
			? [
					{
						kind: 'order' as const,
						lineId: 'l_past_so',
						line: null,
						orderId: testId<'orders'>('ord-so2'),
						orderNumber: 'SO-2',
						direction: 'sales' as const,
						linked: true,
						ownerId: null,
						ownerName: null,
						batchLabel: '',
						date: PAST,
						openQty: '2',
						reserved: '0',
						unit: 't',
						orderedOn: PAST,
						createdAt: '2026-06-10T01:00:00Z',
						regionKey: 'warehouse:w1',
						unaudited: false,
						held: false
					}
				]
			: []),
		...(includeOverduePo
			? [
					{
						kind: 'order' as const,
						lineId: 'l_past_po',
						line: null,
						orderId: testId<'orders'>('ord-po1'),
						orderNumber: 'PO-1',
						direction: 'purchasing' as const,
						linked: true,
						ownerId: null,
						ownerName: null,
						batchLabel: '',
						date: PAST,
						openQty: '5',
						reserved: '0',
						unit: 't',
						orderedOn: PAST,
						createdAt: '2026-06-10T02:00:00Z',
						regionKey: 'warehouse:w1',
						unaudited: false,
						held: false
					}
				]
			: []),
		...(includeUnassignedPo
			? [
					{
						kind: 'order' as const,
						lineId: 'l_nowh_po',
						line: null,
						orderId: testId<'orders'>('ord-po2'),
						orderNumber: 'PO-2',
						direction: 'purchasing' as const,
						linked: true,
						ownerId: null,
						ownerName: null,
						batchLabel: '',
						date: TODAY,
						openQty: '5',
						reserved: '0',
						unit: 't',
						orderedOn: TODAY,
						createdAt: '2026-06-15T02:00:00Z',
						regionKey: null,
						unaudited: false,
						held: false
					}
				]
			: [])
	];
	const proj = project({
		today: TODAY,
		stock: new Map([['warehouse:w1', parseDecimalUnsafe('0')]]),
		unit: 't',
		lines
	});
	const risks = risksOf({
		products: [{ $id: 'p1', product: 'Resin A', code: 'R-A', projection: proj }],
		unplaced: includeUnplaced ? [{ reference: 'KD-99', product: 'UNKNOWN' }] : []
	});
	const expectedCount =
		(includeShortage ? 1 : 0) +
		(includeOverdueSale ? 1 : 0) +
		(includeOverduePo ? 1 : 0) +
		(includeUnassignedPo ? 1 : 0) +
		(includeUnplaced ? 1 : 0);
	if (risks.length !== expectedCount) return false;

	if (
		includeOverduePo &&
		!risks.some((r) => r.$id === 'l_past_po' && r.reasons[0].kind === 'overdue_purchase')
	)
		return false;
	if (
		includeUnassignedPo &&
		!risks.some(
			(r) =>
				r.$id === 'l_nowh_po' &&
				r.reasons[0].kind === 'details' &&
				r.reasons[0].missing === 'no_warehouse'
		)
	)
		return false;

	const order = ['shortage', 'overdue_sale', 'overdue_purchase', 'details'] as const;
	for (let i = 1; i < risks.length; i++) {
		const prev = risks[i - 1];
		const curr = risks[i];
		if (!prev || !curr) continue;
		if (order.indexOf(prev.reasons[0].kind) > order.indexOf(curr.reasons[0].kind)) return false;
	}
	return true;
}
