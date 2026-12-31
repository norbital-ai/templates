// Direct-import formal verification of `./+service.ts` (stock assembly, freshness window, live & scope classification, query builders).
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import {
	commitmentQueryFor,
	confirmedAt,
	daysAheadRead,
	feeds,
	freshAt,
	isLive,
	pastDaysRead,
	scopeOf,
	stockAvailability,
	stockParts,
	stockProjection,
	type StockAvailabilityAnswer
} from './+service.ts';

type LedgerState = 'connected' | 'paused' | 'error';
type AgeMins = 10 | 45;
type OnHand = '0' | '5';

const TODAY = PlainDate.make('2026-06-15');
const OBSERVED = Instant.make('2026-06-15T10:00:00.000Z');

let ledgerState: LedgerState = 'connected';
let ageMins: AgeMins = 10;
let onHand: OnHand = '5';

export function setAvailabilityCase(s: LedgerState, age: AgeMins, qty: OnHand) {
	ledgerState = s;
	ageMins = age;
	onHand = qty;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const isTestInstanceId = <D extends string>(raw: string): raw is InstanceId<D> => raw.length > 0;
const testInstanceId = <D extends string>(raw: string): InstanceId<D> => {
	if (!isTestInstanceId<D>(raw)) throw new RangeError('Empty test instance id');
	return raw;
};

/** Stock freshness holds iff ledger is connected and confirmed stock is within the configured freshness window. */
export function freshnessLiveAndReadBuildersSound() {
	const src = testInstanceId<'kingdee'>('int1');
	const prod = testId<'products'>('p1');
	const wh = testId<'warehouses'>('w1');

	const ledger = {
		id: src,
		state: ledgerState,
		status: { observed: { [feeds.stock]: OBSERVED } }
	};
	const conf = confirmedAt(ledger, feeds.stock);
	if ((conf !== null) !== (ledgerState === 'connected')) return false;

	const answer: StockAvailabilityAnswer = {
		sys_integration: { rows: [ledger] },
		products: {
			rows: [
				{
					id: prod,
					revision: 1,
					source: src,
					name: 'Resin A',
					external_code: 'RA',
					source_number: 'RA-01',
					unit: 't'
				}
			]
		},
		commercial_settings: {
			rows: [{ stock_fresh_minutes: 30 }]
		},
		warehouses: {
			rows: [
				{
					id: wh,
					revision: 1,
					source: src,
					external_code: 'W1',
					source_number: 'WH-1',
					name: 'East Hub',
					address: null,
					address_override: null,
					group_code: 'EAST',
					group_name: 'East',
					active: true,
					source_updated_at: OBSERVED,
					created_at: OBSERVED,
					created_by: null,
					updated_at: OBSERVED,
					updated_by: null
				}
			]
		},
		stock_snapshots: {
			rows: [
				{
					key: { source: src, product: prod, warehouse: wh, unit: 't' },
					sum: { on_hand: onHand }
				}
			]
		},
		order_lines: { rows: [] },
		source_stock_commitments: {
			rows: [
				{
					source: { id: src, name: 'Main' },
					observed_at: OBSERVED,
					summary_entries: [
						{
							direction: 'out',
							product_code: 'RA',
							warehouse: wh,
							unit: 't',
							delivery_on: TODAY,
							quantity: '1',
							order_count: 2
						}
					]
				}
			]
		}
	};

	if (commitmentQueryFor(true) !== 'default' || commitmentQueryFor(false) !== 'summary')
		return false;

	const nowMs = Date.parse(OBSERVED) + ageMins * 60_000;
	const parts = stockParts(answer);
	if (parts.products.length !== 1 || parts.regionOf(wh) !== 'warehouse:w1') return false;
	const summaryLines = parts.products[0]?.lines ?? [];
	if (summaryLines.length !== 1 || summaryLines[0]?.kind !== 'others') return false;

	const projected = stockProjection(answer, { today: TODAY });
	const firstProj = projected.products[0];
	if (!firstProj) return false;
	const checked = freshAt(firstProj, projected.freshness, nowMs);
	const avail = stockAvailability(answer, { today: TODAY, now: nowMs });
	const firstAvail = avail.products[0];
	if (!firstAvail || firstAvail.stock_fresh !== checked.stock_fresh) return false;

	const expectedFresh = ledgerState === 'connected' && ageMins < 30;
	if (firstAvail.stock_fresh !== expectedFresh) return false;
	if (isLive(firstAvail) !== true) return false;
	if (
		scopeOf({ region_key: null }) !== 'none' ||
		scopeOf({ region_key: 'warehouse:w1' }) !== 'warehouse:w1'
	)
		return false;

	const ahead = daysAheadRead(TODAY);
	const past = pastDaysRead(PlainDate.make('2026-05-15'), TODAY, { source: src, product: prod });
	return (
		ahead.where.on_date.gte === TODAY && past.where.on_date.gte === PlainDate.make('2026-05-01')
	);
}
