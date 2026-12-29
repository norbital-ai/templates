// Direct-import formal verification of `./+service.ts` (`against`, `flips`, `reservedShort`, `ordersDue`, `everyMorning`, `alertNotices`).
import { PlainDate, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import { staffOf } from '../order_notices/+service.js';
import { project } from '../projection/+service.js';
import type { ProductStock } from '../stock_availability/+service.js';
import {
	against,
	alertNotices,
	everyMorning,
	flips,
	ordersDue,
	reservedShort,
	type Told
} from './+service.ts';

type StockLevel = 'short' | 'covered' | 'over_reserved';

const TODAY = PlainDate.make('2026-06-15');
const DUE = PlainDate.make('2026-06-16');

let stockLevel: StockLevel = 'short';
let wasToldShort = false;
let hasDo = false;

export function setAlertCase(level: StockLevel, told: boolean, doExists: boolean) {
	stockLevel = level;
	wasToldShort = told;
	hasDo = doExists;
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

/** Alert deduplication (`against`), projection flips (short/recovery/reserved_short), morning checks, and per-user notice grouping stay sound. */
export function flipsAndMorningAlertsSound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const uSales = testId<'sys_user'>('u_sales');
	const tMgr = testId<'sys_team'>('t_mgr');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const rk = `warehouse:${w1}`;

	const staff = staffOf([{ id: uMgr, team: tMgr }], [{ id: tMgr, policies: ['manager'] }]);

	const stockQty = stockLevel === 'short' ? '2' : stockLevel === 'over_reserved' ? '3' : '10';
	const reservedQty = stockLevel === 'over_reserved' ? '5' : '0';
	const projection = project({
		today: TODAY,
		unit: 't',
		stock: new Map([[rk, parseDecimalUnsafe(stockQty)]]),
		lines: [
			{
				kind: 'order',
				lineId: l1,
				line: l1,
				orderId: o1,
				orderNumber: 'SO-1',
				direction: 'sales',
				linked: true,
				ownerId: uSales,
				ownerName: 'Seller',
				batchLabel: '',
				date: DUE,
				openQty: '6',
				reserved: reservedQty,
				unit: 't',
				orderedOn: TODAY,
				createdAt: '2026-06-15T00:00:00.000Z',
				regionKey: rk,
				unaudited: false,
				held: false
			}
		]
	});

	const s1 = testInstanceId<'kingdee'>('s1');
	const availStr = stockLevel === 'covered' ? '4' : '0';
	const productStock: ProductStock = {
		$id: p1,
		source_id: s1,
		code: 'P1',
		product: 'Resin A',
		unit: 't',
		stock: stockQty,
		reserved: reservedQty,
		due: '6',
		available: availStr,
		stock_as_of: '2026-06-15T09:00:00.000Z',
		stock_fresh: true,
		short_from: null,
		regions: [
			{
				region_key: rk,
				region: 'WH-1',
				stock: stockQty,
				reserved: reservedQty,
				due: '6',
				available: availStr
			}
		],
		projection,
		parts: {
			product: {
				id: p1,
				revision: 1,
				name: 'Resin A',
				source: s1,
				external_code: 'P1',
				source_number: 'P1',
				unit: 't'
			},
			unit: 't',
			stock: new Map([[rk, parseDecimalUnsafe(stockQty)]]),
			stock_as_of: '2026-06-15T09:00:00.000Z',
			days_read_at: null,
			lines: [],
			dated_ahead: []
		},
		planned: true
	};

	const stock = { products: [productStock], unplaced: [] };
	const told: readonly Told[] = wasToldShort
		? [{ id: testId<'check_alerts'>('ca1'), check: 'short', subject: l1, stage: '0', revision: 1 }]
		: [];

	const directAgainst = against('short', [], told);
	if (directAgainst.gone.length !== (wasToldShort ? 1 : 0)) return false;

	const rs = reservedShort(stock, staff);
	if (rs.length > 0 !== (stockLevel === 'over_reserved')) return false;

	const flip = flips(stock, staff, told);
	if (stockLevel === 'short') {
		if (wasToldShort && flip.short.length !== 0) return false;
		if (!wasToldShort && flip.short.length !== 1) return false;
	}
	if (stockLevel === 'covered' && wasToldShort && flip.again.length !== 1) return false;

	const dueIds = ordersDue(stock, TODAY, 3);
	if (dueIds.length !== 1 || dueIds[0] !== o1) return false;

	const morning = everyMorning({
		today: TODAY,
		shortDays: 3,
		deliveryOrderDays: 3,
		stock,
		onDeliveryOrder: hasDo ? new Set([l1]) : new Set(),
		staff,
		admins: [uMgr]
	});
	if (stockLevel === 'covered' && (morning.undelivered.length === 1) !== !hasDo) return false;

	const notices = alertNotices(
		'morning',
		{ ...morning, again: flip.again },
		new Map([
			[
				o1,
				{ title: 'SO-Seller · Acme · SO-1', badges: '`SO` `Seller`', number: 'SO-1', party: 'Acme' }
			]
		])
	);
	return stockLevel === 'covered' && hasDo && !wasToldShort
		? notices.length === 0
		: notices.length >= 1;
}
