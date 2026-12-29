// Direct-import formal verification of production Portfolio Manager `src/service/book/+service.ts`.
// Models stateful portfolio transactions (deposit/withdraw cash, buy/sell equity, draw/repay loan, mark P/L,
// FX / live-quote valuation modes) and proves balance-sheet conservation, FX/quote precedence, stale-quote
// rejection, cost conversion, formatting determinism, and weight sum invariants.
import {
	computeMetrics,
	computeMetricsKernel,
	costInBase,
	dec,
	formatDecimal,
	formatMoneyAmount,
	formatNumberDecimal,
	isPosition,
	isQuoteBeforeStatement,
	round2,
	roundNumber,
	statementRate,
	valueLine,
	type Statement
} from './+service.ts';

let cash = 100;
let equity = 0;
let loan = 0;
let plMode: 'none' | 'present' = 'none';
let fxMode: 'live' | 'statement' | 'missing' = 'live';
let quoteAge: 'fresh' | 'stale' | 'none' = 'fresh';

export function tradeEquity(op: 'buy_100' | 'sell_100') {
	if (op === 'buy_100' && cash >= 100 && equity < 100) {
		cash -= 100;
		equity += 100;
	} else if (op === 'sell_100' && equity >= 100) {
		equity -= 100;
		cash += 100;
	}
}

export function adjustCashOrLoan(op: 'deposit_100' | 'borrow_50' | 'repay_50' | 'toggle_pl') {
	if (op === 'deposit_100' && cash < 100) {
		cash += 100;
	} else if (op === 'borrow_50' && loan < 50 && cash < 150) {
		loan += 50;
		cash += 50;
	} else if (op === 'repay_50' && loan >= 50 && cash >= 50) {
		loan -= 50;
		cash -= 50;
	} else if (op === 'toggle_pl') {
		plMode = plMode === 'present' ? 'none' : 'present';
	}
}

export function setValuationMode(
	fx: 'live' | 'statement' | 'missing',
	age: 'fresh' | 'stale' | 'none'
) {
	fxMode = fx;
	quoteAge = age;
}

/** Balance sheet identities, valuation precedence, FX/cost rules, and decimal formatting hold in every state. */
export function portfolioBalanceSheetConserved() {
	const rows = [
		...(cash === 0
			? []
			: [{ asset_class: 'cash', currency: 'USD', value: String(cash), unrealised_pl: null }]),
		...(equity === 0
			? []
			: [
					{
						asset_class: 'equity',
						currency: 'SGD',
						value: String(equity),
						unrealised_pl: plMode === 'present' ? '15.50' : null
					}
				]),
		...(loan === 0
			? []
			: [{ asset_class: 'loan', currency: 'USD', value: String(-loan), unrealised_pl: null }])
	];

	const m = computeMetricsKernel(rows);
	const mScaled = computeMetrics(
		rows.map((r) => ({
			asset_class: r.asset_class,
			currency: r.currency,
			value: dec(r.value),
			unrealised_pl: r.unrealised_pl === null ? null : dec(r.unrealised_pl)
		}))
	);
	if (formatDecimal(mScaled.net_assets, 2) !== m.net_assets) return false;

	const mCash = Number(m.cash);
	const invested = Number(m.invested);
	const total = Number(m.total_assets);
	const liab = Number(m.liabilities);
	const net = Number(m.net_assets);

	if (Math.abs(total - (mCash + invested)) > 1e-6) return false;
	if (Math.abs(net - (total - liab)) > 1e-6) return false;
	if (Math.abs(liab - loan) > 1e-6) return false;
	if (roundNumber(net + 0.005, 2) !== net + 0.01) return false;
	if (formatNumberDecimal(12.345, 2) !== '12.35') return false;
	if (formatDecimal(round2(dec('12.345')), 2) !== '12.35') return false;
	if (formatMoneyAmount(dec('1234.5')) !== '1,234.50') return false;
	if (formatMoneyAmount(dec('-1234.5')) !== '-1,234.50') return false;
	if (
		isPosition({ asset_class: 'cash' }) ||
		isPosition({ asset_class: 'loan' }) ||
		!isPosition({ asset_class: 'equity' })
	) {
		return false;
	}
	if (m.allocation.some((s) => s.label === 'loan')) return false;
	const hasPos = equity > 0;
	if (hasPos && plMode === 'none' && m.unrealised_pl !== null) return false;
	if ((!hasPos || plMode === 'present') && m.unrealised_pl === null) return false;
	const weightSum = m.allocation.reduce((acc, s) => acc + Number(s.weight), 0);
	if (total > 0 && Math.abs(weightSum - 100) > 0.02) return false;
	if (total === 0 && m.allocation.length !== 0) return false;

	// Statement FX, stale quote rejection, live vs statement valuation, and cost conversion
	const stmt: Statement = {
		currency: 'EUR',
		quantity: '10',
		market_value: '100.00',
		value_base: '120.00',
		fx_rate: fxMode === 'missing' ? null : '1.20',
		statement_base_currency: fxMode === 'missing' ? 'JPY' : 'USD',
		cost_value: '80.00',
		accrued_interest: '5.00',
		price_date: '2026-04-10',
		live_value_base: '150.00',
		price_updated_at:
			quoteAge === 'stale' ? '2026-04-09T12:00:00.000Z' : '2026-04-11T12:00:00.000Z',
		quote_basis: {
			observed_at: quoteAge === 'stale' ? '2026-04-09T12:00:00.000Z' : '2026-04-11T12:00:00.000Z',
			base_currency: 'USD'
		}
	};
	const rateOf = (c: string) => (fxMode === 'live' && c === 'EUR' ? 1.1 : undefined);
	const stmtFx = statementRate(stmt);
	if (stmtFx === null || formatDecimal(stmtFx, 2) !== '1.20') return false;

	const staleCheck = isQuoteBeforeStatement(
		quoteAge === 'stale' ? '2026-04-09' : '2026-04-11',
		stmt.price_date
	);
	if ((quoteAge === 'stale') !== staleCheck) return false;

	const liveQuote = quoteAge === 'fresh' ? { price: 12, currency: 'EUR' } : null;
	const valued = valueLine(stmt, liveQuote, rateOf, 'USD');
	if (fxMode === 'live' && quoteAge === 'fresh') {
		// (10 * 12 + 5) * 1.1 = 137.50
		if (valued.unconverted || formatDecimal(valued.value, 2) !== '137.50') return false;
	} else if (fxMode === 'missing' && quoteAge === 'stale') {
		if (!valued.unconverted || formatDecimal(valued.value, 2) !== '0.00') return false;
	} else if (quoteAge === 'none') {
		// Fresh stored live_value_base applies when no direct quote is passed
		if (valued.unconverted || formatDecimal(valued.value, 2) !== '150.00') return false;
	}

	const cost = costInBase(stmt, rateOf, 'USD');
	if (fxMode === 'missing' && cost !== null) return false;
	if (fxMode !== 'missing' && (cost === null || formatDecimal(cost, 2) !== '96.00')) return false;

	return true;
}
