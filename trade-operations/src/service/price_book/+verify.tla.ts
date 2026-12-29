// Direct-import formal verification of Trade Operations `src/service/price_book/+service.ts`.
// Proves month calendar ranges, warehouse region disambiguation, export seeding, edit diffing, and import validation.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	buildFloorMatrixExportRows,
	monthDays,
	monthStartOf,
	nextMonthOf,
	planFloorMatrixImport,
	priceBookExportMonthRead,
	priceBookExportPriorRead,
	priceBookFilter,
	priceBookFloors,
	priceBookImportFloorsRead,
	priceBookImportProductsRead,
	priceBookImportTermsRead,
	priceBookMonths,
	priceBookRows,
	priceBookTermsRead,
	warehouseRegionLabels
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type MonthCase = '2024-02' | '2026-02' | '2026-12';
type ImportMode = 'valid_update' | 'unchanged' | 'stale' | 'unknown_group';

let monthCase: MonthCase = '2024-02';
let importMode: ImportMode = 'valid_update';

export function setPriceBookCase(m: MonthCase, i: ImportMode) {
	monthCase = m;
	importMode = i;
}

/** Price book calendar, export matrix seeding, edit diffing, and import validation invariants hold. */
export function priceBookContractsHold() {
	const days = monthDays(monthCase);
	const expectedDays = monthCase === '2024-02' ? 29 : monthCase === '2026-02' ? 28 : 31;
	if (days.length !== expectedDays) return false;
	if (monthStartOf(monthCase) !== `${monthCase}-01`) return false;
	const nextMonth = nextMonthOf(monthCase);
	if (monthCase === '2026-12' && nextMonth !== '2027-01-01') return false;

	const p1 = testId<'products'>('p1');
	const f1 = testId<'pricing_floors'>('f1');
	if (priceBookFilter('SOUTH', 'CNY', monthCase).currency.eq !== 'CNY') return false;
	if (priceBookExportMonthRead('CNY', monthCase).where.currency.eq !== 'CNY') return false;
	if (priceBookExportPriorRead('CNY', monthCase).where.effective_on.lt !== `${monthCase}-01`)
		return false;
	if (priceBookImportProductsRead(['SKU-1']).name !== 'listed') return false;
	if (priceBookImportTermsRead('CNY', [p1]).where.currency.eq !== 'CNY') return false;
	if (priceBookImportFloorsRead('CNY', [p1], monthCase).where.currency.eq !== 'CNY') return false;

	const labels = warehouseRegionLabels([
		{ name: 'WH-A', group_code: 'SOUTH', group_name: '华南' },
		{ name: 'WH-B', group_code: 'EAST1', group_name: '华东' },
		{ name: 'WH-C', group_code: 'EAST2', group_name: '华东' }
	]);
	if (labels.get('SOUTH') !== '华南' || labels.get('EAST1') !== 'EAST1') return false;

	const months = priceBookMonths(
		{
			rows: [
				{
					key: { group_code: 'SOUTH', currency: 'CNY', effective_on: PlainDate.make('2026-01-01') },
					count: 1
				},
				{
					key: { group_code: 'SOUTH', currency: 'CNY', effective_on: PlainDate.make('2026-03-01') },
					count: 1
				}
			],
			next: null
		},
		'SOUTH',
		'CNY'
	);
	if (months[0] !== '2026-03' || months[1] !== '2026-01') return false;

	const day1 = PlainDate.make('2026-04-01');
	const day2 = PlainDate.make('2026-04-02');
	const bookRows = priceBookRows(
		[{ id: p1, name: 'Resin A', external_code: 'SKU-1', source_number: 'SKU-1' }],
		[
			{
				id: f1,
				revision: 2,
				product: p1,
				group_code: 'SOUTH',
				currency: 'CNY',
				effective_on: day1,
				unit: 'MT',
				floor_price: '8000.00',
				tax_inclusive: true,
				tax_rate: '13',
				updated_at: Instant.make('2026-04-01T00:00:00.000Z')
			}
		],
		{ group_code: 'SOUTH', currency: 'CNY', month: '2026-04' }
	);
	const row0 = bookRows[0];
	if (!row0) return false;

	const edits = [
		{ row: row0, day: day1, price: '8000.00' },
		{ row: row0, day: day2, price: '8100.00' }
	];
	if (priceBookTermsRead(edits).where.product.in[0] !== p1) return false;
	const plannedEdits = priceBookFloors(edits, { rows: [], next: null });
	if (plannedEdits.length !== 1 || plannedEdits[0]?.effective_on !== day2) return false;

	const exported = buildFloorMatrixExportRows({
		month: '2026-04',
		warehouses: [{ name: 'WH-A', group_code: 'SOUTH', group_name: '华南' }],
		products: [
			{
				id: p1,
				external_code: 'SKU-1',
				source_number: 'SKU-1',
				spec: null,
				brand: { name: 'B1' },
				category: null
			}
		],
		monthFloors: [],
		priorFloors: [
			{ product: p1, group_code: 'SOUTH', effective_on: '2026-03-30', floor_price: '7900' }
		]
	});
	if (exported.length !== 1 || exported[0]?.latestPrice !== '7900') return false;

	const plan = planFloorMatrixImport({
		parsed: {
			cells: [
				{
					rowNo: 2,
					code: 'SKU-1',
					group: importMode === 'unknown_group' ? 'BAD' : '华南',
					date: '2026-04-01',
					price: importMode === 'unchanged' ? '8000' : '8200'
				}
			],
			stamp: '2026-04-01T08:00:00Z',
			months: ['2026-04'],
			invalid: []
		},
		currency: 'CNY',
		warehouses: [{ name: 'WH-A', group_code: 'SOUTH', group_name: '华南' }],
		knownGroups: ['SOUTH'],
		products: [
			{
				id: p1,
				external_code: 'SKU-1',
				source_number: 'SKU-1',
				unit: 'kg',
				tax_rate: '13',
				active: true
			}
		],
		existing: [
			{
				revision: 2,
				product: p1,
				group_code: 'SOUTH',
				effective_on: '2026-04-01',
				unit: 'MT',
				floor_price: '8000.00',
				tax_inclusive: true,
				tax_rate: '13',
				updated_at: importMode === 'stale' ? '2026-04-01T09:00:00Z' : '2026-04-01T07:00:00Z'
			}
		]
	});

	if (importMode === 'valid_update') return plan.rows.length === 1 && plan.issues.length === 0;
	if (importMode === 'unchanged') return plan.unchanged === 1 && plan.rows.length === 0;
	if (importMode === 'stale') return plan.issues[0]?.reason === 'stale';
	return plan.issues[0]?.reason === 'unknown_group';
}
