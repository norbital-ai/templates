import { describe, expect, it } from '@effect/vitest';
import { BigDecimal, Schema } from 'effect';
import {
	accruedDays,
	addDays,
	decimal,
	interest,
	tenorDays,
	text,
	usdOn,
	type FxRateRow
} from '../src/lib/calculations.js';
import {
	fixingBaseUsd,
	fxState,
	play,
	remainingNotionalUsd,
	workOut,
	type FxFixingFacts,
	type FxTerms
} from '../src/lib/fx.js';
import { appendNote, decodeNotes, encodeNote, type NoteKey } from '../src/lib/notes.js';
import { PRODUCTS } from '../src/lib/products.js';
import {
	compareInvoice,
	monthEndReport,
	utilisation,
	type FacilityRow,
	type LineRow
} from '../src/lib/treasury.js';

const SEED = 20260401;
const RUNS = 80;

const PositiveCents = Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 50_000_000 }));
const RateBps = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_500 }));
const TenorDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }));
const DayOffset = Schema.Int.check(Schema.isBetween({ minimum: -30, maximum: 420 }));
const SmallCount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }));

const isoDay = (offsetFromJan1: number) => String(addDays('2026-01-01', offsetFromJan1));

describe('treasury kernel properties', () => {
	it.prop(
		'interest is monotonic in principal/rate/days, down_to_cent <= nearest_cent, and 365 <= 360',
		{
			principalCents: PositiveCents,
			extraCents: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5_000_000 })),
			rateBps: RateBps,
			days: TenorDays
		},
		({ principalCents, extraCents, rateBps, days }) => {
			const p1 = (principalCents / 100).toFixed(2);
			const p2 = ((principalCents + extraCents) / 100).toFixed(2);
			const rate = (rateBps / 100).toFixed(4);
			const near360 = interest(p1, rate, days, 'actual_360', 'nearest_cent');
			const down360 = interest(p1, rate, days, 'actual_360', 'down_to_cent');
			const near365 = interest(p1, rate, days, 'actual_365', 'nearest_cent');
			const higher = interest(p2, rate, days, 'actual_360', 'nearest_cent');
			expect(near360).not.toBeNull();
			expect(down360).not.toBeNull();
			expect(near365).not.toBeNull();
			expect(higher).not.toBeNull();
			expect(Number(down360)).toBeLessThanOrEqual(Number(near360));
			expect(Number(near360) - Number(down360)).toBeLessThanOrEqual(0.0101);
			expect(Number(near365)).toBeLessThanOrEqual(Number(near360));
			expect(Number(near360)).toBeLessThanOrEqual(Number(higher));
		},
		{ arbitrary: { seed: SEED, runs: RUNS } }
	);

	it.prop(
		'accruedDays is always bounded within [0, tenorDays]',
		{
			startOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 180 })),
			tenor: TenorDays,
			asOfOffset: DayOffset
		},
		({ startOffset, tenor, asOfOffset }) => {
			const start = isoDay(startOffset);
			const due = isoDay(startOffset + tenor);
			const asOf = isoDay(asOfOffset);
			const accrued = accruedDays(start, due, asOf);
			const full = tenorDays(start, due);
			expect(full).toBe(tenor);
			expect(accrued).toBeGreaterThanOrEqual(0);
			expect(accrued).toBeLessThanOrEqual(tenor);
			if (asOf < start) expect(accrued).toBe(0);
			if (asOf >= due) expect(accrued).toBe(tenor);
		},
		{ arbitrary: { seed: SEED + 1, runs: RUNS } }
	);

	it.prop(
		'usdOn never returns a future or nonpositive rate and is invariant to row order',
		{
			queryDayOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 })),
			entries: Schema.Array(
				Schema.Struct({
					dayOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 80 })),
					micros: Schema.Int.check(Schema.isBetween({ minimum: -500_000, maximum: 2_000_000 }))
				})
			).check(Schema.isBetweenLength(0, 12))
		},
		({ queryDayOffset, entries }) => {
			const on = isoDay(queryDayOffset);
			const seen = new Set<string>();
			const rates: FxRateRow[] = [];
			for (const entry of entries) {
				const rate_date = isoDay(entry.dayOffset);
				if (seen.has(rate_date)) continue;
				seen.add(rate_date);
				rates.push({
					currency: 'SGD',
					rate_date,
					usd_per_unit: (entry.micros / 1_000_000).toFixed(6)
				});
			}
			const forward = usdOn('SGD', on, rates);
			const reversed = usdOn('SGD', on, [...rates].reverse());
			expect(forward).toBe(reversed);
			expect(usdOn('USD', on, rates)).toBe('1');
			const prior = rates
				.filter((r) => r.rate_date <= on)
				.sort((a, b) => b.rate_date.localeCompare(a.rate_date));
			if (prior[0] === undefined || Number(prior[0].usd_per_unit) <= 0) {
				expect(forward).toBeNull();
			} else {
				expect(forward).toBe(prior[0].usd_per_unit);
				expect(Number(forward)).toBeGreaterThan(0);
			}
		},
		{ arbitrary: { seed: SEED + 2, runs: RUNS } }
	);

	it.prop(
		'utilisation conserves limit = used + available and totals match bank sums for current and past dates',
		{
			limits: Schema.Array(
				Schema.Int.check(Schema.isBetween({ minimum: 100_000, maximum: 5_000_000 }))
			).check(Schema.isBetweenLength(1, 4)),
			amounts: Schema.Array(
				Schema.Struct({
					bankIndex: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
					status: Schema.Literals(['earmarked', 'applied', 'active', 'settled', 'cancelled']),
					product: Schema.Literals(['if', 'lc', 'card', 'fx', 'cash']),
					amount: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 400_000 })),
					startOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 })),
					settleOffset: Schema.Int.check(Schema.isBetween({ minimum: 45, maximum: 120 }))
				})
			).check(Schema.isBetweenLength(0, 12)),
			pastMode: Schema.Boolean
		},
		({ limits, amounts, pastMode }) => {
			const facilities: FacilityRow[] = limits.map((limit, i) => ({
				id: `f${i}`,
				name: `Facility ${i}`,
				status: 'active',
				limit: String(limit),
				max_tenor_days: 150,
				day_count_basis: 'actual_360',
				interest_rounding: 'nearest_cent',
				margin_pct: null,
				bank: { code: `BK${i}` }
			}));
			const lines: LineRow[] = amounts.map((a, i) => {
				const fac = facilities[a.bankIndex % facilities.length];
				return {
					id: `l${i}`,
					status: a.status,
					product: a.product,
					currency: 'USD',
					amount: String(a.amount),
					amount_usd: String(a.amount),
					interest_rate_pct: '5',
					day_count_basis: 'actual_360',
					start_date: isoDay(a.startOffset),
					due_date: isoDay(a.settleOffset),
					application_date: null,
					settlement_date: a.status === 'settled' ? isoDay(a.settleOffset) : null,
					facility: fac?.id ?? null
				};
			});
			const dated = pastMode
				? { as_of: isoDay(50), today: isoDay(90) }
				: { as_of: isoDay(90), today: isoDay(90) };
			const result = utilisation(facilities, lines, dated);
			const sumLimit = result.banks.reduce(
				(acc, b) => BigDecimal.sum(acc, decimal(b.limit)),
				decimal(0)
			);
			const sumUsed = result.banks.reduce(
				(acc, b) => BigDecimal.sum(acc, decimal(b.used)),
				decimal(0)
			);
			expect(text(sumLimit)).toBe(text(decimal(result.total.limit)));
			expect(text(sumUsed)).toBe(text(decimal(result.total.used)));
			for (const row of [...result.banks, result.total]) {
				const reconstructed = BigDecimal.sum(decimal(row.used), decimal(row.available));
				expect(text(reconstructed)).toBe(text(decimal(row.limit)));
				const freeCheck = BigDecimal.subtract(decimal(row.available), decimal(row.earmarked));
				expect(text(freeCheck)).toBe(text(decimal(row.free_after_earmarks)));
			}
			if (pastMode) expect(result.total.earmarked).toBe('0');
		},
		{ arbitrary: { seed: SEED + 3, runs: RUNS } }
	);

	it.prop(
		'monthEndReport conserves total_utilised over all limit-using products (including card) and brackets weighted rate',
		{
			entries: Schema.Array(
				Schema.Struct({
					product: Schema.Literals(['if', 'lc', 'tb', 'bg', 'card', 'fx', 'cash']),
					amount: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 200_000 })),
					rateBps: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 1_200 }))
				})
			).check(Schema.isBetweenLength(1, 10))
		},
		({ entries }) => {
			const facilities: FacilityRow[] = [
				{
					id: 'f1',
					name: 'Main',
					status: 'active',
					limit: '5000000',
					max_tenor_days: 150,
					day_count_basis: 'actual_360',
					interest_rounding: 'nearest_cent',
					margin_pct: null,
					bank: { code: 'AAA' }
				}
			];
			const rows = entries.map((e, i) => ({
				id: `m${i}`,
				status: 'active' as const,
				product: e.product,
				currency: 'USD' as const,
				amount: String(e.amount),
				amount_usd: String(e.amount),
				interest_rate_pct: (e.rateBps / 100).toFixed(2),
				day_count_basis: 'actual_360' as const,
				start_date: '2026-01-05',
				due_date: '2026-04-05',
				application_date: null,
				settlement_date: null,
				facility: 'f1',
				bank_reference: `M-${i}`,
				fx_rate_to_usd: '1',
				supplier_name: null,
				rounding: 'nearest_cent' as const,
				charges_usd: '0'
			}));
			const report = monthEndReport('2026-01-01', rows, facilities, []);
			const expectedUtilised = entries
				.filter((e) => PRODUCTS[e.product].uses_limit)
				.reduce((acc, e) => acc + e.amount, 0);
			expect(Number(report.figures.total_utilised)).toBe(expectedUtilised);
			expect(Number(report.figures.available)).toBe(5_000_000 - expectedUtilised);
			if (
				report.figures.lowest_rate_pct !== null &&
				report.figures.highest_rate_pct !== null &&
				report.figures.weighted_average_rate_pct !== null
			) {
				expect(Number(report.figures.weighted_average_rate_pct)).toBeGreaterThanOrEqual(
					Number(report.figures.lowest_rate_pct) - 1e-6
				);
				expect(Number(report.figures.weighted_average_rate_pct)).toBeLessThanOrEqual(
					Number(report.figures.highest_rate_pct) + 1e-6
				);
			}
		},
		{ arbitrary: { seed: SEED + 4, runs: RUNS } }
	);

	it.prop(
		'compareInvoice always partitions eligible facilities before ineligible and sorts eligible cheapest first',
		{
			bankSpecs: Schema.Array(
				Schema.Struct({
					limit: Schema.Int.check(Schema.isBetween({ minimum: 50_000, maximum: 500_000 })),
					maxTenor: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 180 })),
					rateBps: Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 900 }))
				})
			).check(Schema.isBetweenLength(2, 6)),
			invoiceAmount: Schema.Int.check(Schema.isBetween({ minimum: 50_000, maximum: 300_000 })),
			invoiceTenor: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 150 }))
		},
		({ bankSpecs, invoiceAmount, invoiceTenor }) => {
			const facilities: FacilityRow[] = bankSpecs.map((b, i) => ({
				id: `f${i}`,
				name: `Bank ${i}`,
				status: 'active',
				limit: String(b.limit),
				max_tenor_days: b.maxTenor,
				day_count_basis: 'actual_360',
				interest_rounding: 'nearest_cent',
				margin_pct: null,
				bank: { code: `B${i}` }
			}));
			const history = bankSpecs.map((b, i) => ({
				id: `h${i}`,
				status: 'settled' as const,
				product: 'if' as const,
				currency: 'USD' as const,
				amount: '50000',
				amount_usd: '50000',
				interest_rate_pct: (b.rateBps / 100).toFixed(2),
				day_count_basis: 'actual_360' as const,
				start_date: '2026-01-10',
				due_date: '2026-02-10',
				application_date: null,
				settlement_date: '2026-02-10',
				facility: `f${i}`,
				supplier: null
			}));
			const quotes = compareInvoice(
				{
					amount: String(invoiceAmount),
					tenor: invoiceTenor,
					product: 'if',
					eligible: null,
					supplier: null,
					as_of: '2026-03-01'
				},
				facilities,
				history,
				[],
				[],
				[]
			);
			let seenIneligible = false;
			let prevAllIn = -Infinity;
			for (const q of quotes) {
				if (!q.ok) {
					seenIneligible = true;
				} else {
					expect(seenIneligible).toBe(false);
					const current = Number(q.all_in_pct ?? Infinity);
					expect(current).toBeGreaterThanOrEqual(prevAllIn - 1e-6);
					prevAllIn = current;
				}
			}
		},
		{ arbitrary: { seed: SEED + 5, runs: RUNS } }
	);
});

describe('FX kernel and notes properties', () => {
	const baseTerms = (over: Partial<FxTerms> = {}): FxTerms => ({
		structure: 'trf',
		pair: 'USDSGD',
		side: 'sell',
		notional_currency: null,
		notional: '100000',
		leveraged_notional: '200000',
		strike: '1.3000',
		knock_out: null,
		knock_out_type: null,
		knock_in: null,
		target: '0.0400',
		target_rule: 'prorata',
		dci_deposit_currency: null,
		dci_deposit_amount: null,
		ended_on: null,
		...over
	});

	it.prop(
		'workOut is invariant to input fixing permutation and conserves TRF target under prorata/none',
		{
			targetRule: Schema.Literals(['prorata', 'none']),
			targetPips: Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 500 })),
			rates: Schema.Array(
				Schema.Int.check(Schema.isBetween({ minimum: 12000, maximum: 14000 }))
			).check(Schema.isBetweenLength(1, 8))
		},
		({ targetRule, targetPips, rates }) => {
			const target = (targetPips / 10_000).toFixed(4);
			const deal = baseTerms({ target, target_rule: targetRule });
			const ordered: FxFixingFacts[] = rates.map((r, i) => ({
				id: `fx-${i}`,
				fixing_date: isoDay(10 + i * 20),
				settlement_date: null,
				side: null,
				notional: null,
				leveraged_notional: null,
				strike: null,
				firm: true,
				condition: null,
				condition_side: null,
				condition_level: null,
				fixing_rate: (r / 10_000).toFixed(4),
				outcome: null,
				settled_amount: null
			}));
			const reversed = [...ordered].reverse();
			const a = workOut(deal, ordered);
			const b = workOut(deal, reversed);
			expect(a.target_used).toBe(b.target_used);
			expect(a.ended).toBe(b.ended);
			expect(a.results).toEqual(b.results);
			expect(Number(a.target_used)).toBeLessThanOrEqual(Number(target) + 1e-8);
		},
		{ arbitrary: { seed: SEED + 6, runs: RUNS } }
	);

	it.prop(
		'play and workOut agree on USD outcome at any constant spot rate, and 0-fixing live deals never end',
		{
			side: Schema.Literals(['sell', 'buy']),
			spotScaled: Schema.Int.check(Schema.isBetween({ minimum: 12000, maximum: 14000 })),
			count: SmallCount,
			leveraged: Schema.Boolean
		},
		({ side, spotScaled, count, leveraged }) => {
			const spot = spotScaled / 10_000;
			const deal = baseTerms({
				structure: 'trf',
				side,
				notional: '100000',
				leveraged_notional: leveraged ? '200000' : null,
				target: '0.0300',
				target_rule: 'prorata'
			});
			expect(fxState('live', workOut(deal, []), deal, [], '2026-03-10')).toBe('live');

			const rows: FxFixingFacts[] = Array.from({ length: count }, (_, i) => ({
				id: `p-${i}`,
				fixing_date: isoDay(30 + i * 25),
				settlement_date: null,
				side: null,
				notional: null,
				leveraged_notional: null,
				strike: null,
				firm: true,
				condition: null,
				condition_side: null,
				condition_level: null,
				fixing_rate: spot.toFixed(4),
				outcome: null,
				settled_amount: null
			}));
			const worked = workOut(deal, rows);
			const openRows = rows.map((r) => ({ ...r, fixing_rate: null }));
			const played = play(deal, openRows, () => spot, '0', null);
			const workedUsd = worked.results.reduce(
				(acc, r) => acc + (r.gain === null ? 0 : Number(r.gain) / spot),
				0
			);
			expect(played.usd).not.toBeNull();
			expect(played.usd ?? 0).toBeCloseTo(workedUsd, 1);
		},
		{ arbitrary: { seed: SEED + 7, runs: RUNS } }
	);

	it.prop(
		'fixingBaseUsd and remainingNotionalUsd are consistent and reject third-currency notionals',
		{
			notional: Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 500_000 })),
			count: SmallCount,
			notionalMode: Schema.Literals(['base', 'quote', 'third'])
		},
		({ notional, count, notionalMode }) => {
			const notional_currency =
				notionalMode === 'base' ? 'USD' : notionalMode === 'quote' ? 'SGD' : 'EUR';
			const deal = baseTerms({
				structure: 'fwd',
				pair: 'USDSGD',
				notional_currency,
				notional: String(notional),
				strike: '1.2500'
			});
			const open: FxFixingFacts[] = Array.from({ length: count }, (_, i) => ({
				id: `n-${i}`,
				fixing_date: isoDay(30 + i * 20),
				settlement_date: null,
				side: null,
				notional: null,
				leveraged_notional: null,
				strike: null,
				firm: true,
				condition: null,
				condition_side: null,
				condition_level: null,
				fixing_rate: null,
				outcome: null,
				settled_amount: null
			}));
			const rates: FxRateRow[] = [
				{ currency: 'SGD', rate_date: '2026-01-10', usd_per_unit: '0.80' },
				{ currency: 'EUR', rate_date: '2026-01-10', usd_per_unit: '1.10' }
			];
			const single = fixingBaseUsd(
				deal,
				open[0] ?? { notional: null, strike: null },
				'2026-01-15',
				rates
			);
			const total = remainingNotionalUsd(deal, open, '2026-01-15', rates);
			if (notionalMode === 'third') {
				expect(single).toBeNull();
				expect(total).toBeNull();
			} else {
				expect(single).not.toBeNull();
				expect(total).not.toBeNull();
				expect(total ?? 0).toBeCloseTo((single ?? 0) * count, 4);
			}
		},
		{ arbitrary: { seed: SEED + 8, runs: RUNS } }
	);

	const ALL_NOTE_KEYS: readonly NoteKey[] = [
		'notes.advice_rate_differs',
		'notes.advice_interest_differs',
		'notes.form_filled',
		'notes.form_po_differs',
		'notes.form_currency_differs',
		'notes.form_facility_differs',
		'notes.form_proforma_total',
		'notes.form_proforma_currency',
		'notes.proposal_no_pair',
		'notes.fx_scheduled_date'
	];

	it.prop(
		'structured notes round-trip through encodeNote/appendNote/decodeNotes without duplicates',
		{
			keyIndex: Schema.Int.check(
				Schema.isBetween({ minimum: 0, maximum: ALL_NOTE_KEYS.length - 1 })
			),
			valueA: Schema.String.check(Schema.isBetweenLength(1, 12)),
			plainText: Schema.String.check(Schema.isBetweenLength(1, 20))
		},
		({ keyIndex, valueA, plainText }) => {
			const key = ALL_NOTE_KEYS[keyIndex] ?? 'notes.form_filled';
			const cleanPlain = plainText.replace(/[\r\n|]/g, ' ').trim();
			const encoded = encodeNote(key, { v: valueA.replace(/[\r\n]/g, '') });
			const appendedTwice = appendNote(appendNote(null, encoded), encoded);
			expect(appendedTwice).toBe(encoded);
			const combined = cleanPlain === '' ? appendedTwice : appendNote(appendedTwice, cleanPlain);
			const decoded = decodeNotes(combined, (k, vals) =>
				vals === undefined ? k : `${k}=${vals['v'] ?? ''}`
			);
			expect(decoded[0]).toBe(`${key}=${valueA.replace(/[\r\n]/g, '')}`);
			if (cleanPlain !== '' && cleanPlain !== encoded) {
				expect(decoded).toContain(cleanPlain);
			}
		},
		{ arbitrary: { seed: SEED + 9, runs: RUNS } }
	);
});
