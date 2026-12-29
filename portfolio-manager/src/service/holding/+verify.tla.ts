// Direct-import formal verification of Portfolio Manager `src/service/holding/+service.ts`.
// Proves owner/agent field disjointness, FX rate validation and derivation, cash/loan field clearing,
// equity cost/P&L computation, and live/signal snapshot reset on statement edits.
import {
	AGENT_HOLDING_FIELDS,
	OWNER_HOLDING_FIELDS,
	WATCHED_HOLDING_FIELDS,
	evaluateHoldingBatch,
	hasWatchedHoldingChange,
	normalizeHolding,
	type HoldingChange
} from './+service.ts';

type AssetKind = 'equity' | 'cash';
type CurrencyMode = 'base' | 'fx_valid' | 'fx_implied' | 'fx_missing' | 'fx_zero';
type WriteMode = 'create' | 'edit_qty' | 'edit_symbol';

let assetKind: AssetKind = 'equity';
let currencyMode: CurrencyMode = 'base';
let writeMode: WriteMode = 'create';

export function setHoldingCase(a: AssetKind, c: CurrencyMode, w: WriteMode) {
	assetKind = a;
	currencyMode = c;
	writeMode = w;
}

/** Field partitions are disjoint and holding statement normalization preserves every valuation invariant. */
export function holdingNormalizationSound() {
	const ownerSet = new Set<string>(OWNER_HOLDING_FIELDS);
	for (const agentField of AGENT_HOLDING_FIELDS) {
		if (ownerSet.has(agentField)) return false;
	}
	for (const watched of WATCHED_HOLDING_FIELDS) {
		if (!ownerSet.has(watched)) return false;
	}
	if (hasWatchedHoldingChange([{ set: {} }])) return false;
	if (!hasWatchedHoldingChange([{ set: { quantity: '10' } }])) return false;

	const currency = currencyMode === 'base' ? 'USD' : 'EUR';
	const fxRate =
		currencyMode === 'fx_valid' ? '1.25' : currencyMode === 'fx_zero' ? '0' : undefined;
	const valueBase = currencyMode === 'fx_implied' ? '125.00' : undefined;
	const marketValue = assetKind === 'cash' || currencyMode === 'fx_implied' ? '100.00' : undefined;

	const before =
		writeMode === 'create'
			? null
			: {
					symbol: 'AAPL',
					asset_class: assetKind,
					currency: 'USD',
					quantity: '10',
					avg_cost: assetKind === 'equity' ? '8.00' : null,
					unit_price: assetKind === 'equity' ? '10.00' : null,
					fx_rate: null,
					statement_base_currency: 'USD',
					cost_value: assetKind === 'equity' ? '80.00' : null,
					market_value: '100.00',
					value_base: '100.00',
					unrealised_pl: assetKind === 'equity' ? '20.00' : null,
					accrued_interest: null
				};

	const set = {
		...(writeMode === 'edit_symbol' ? { symbol: 'MSFT' } : {}),
		...(writeMode === 'edit_qty' ? { quantity: '20' } : {}),
		asset_class: assetKind,
		currency,
		...(assetKind === 'equity' ? { avg_cost: '8.00', unit_price: '10.00' } : {}),
		...(fxRate === undefined ? {} : { fx_rate: fxRate }),
		...(marketValue === undefined ? {} : { market_value: marketValue }),
		...(valueBase === undefined ? {} : { value_base: valueBase })
	};

	const after = {
		symbol: writeMode === 'edit_symbol' ? 'MSFT' : 'AAPL',
		asset_class: assetKind,
		currency,
		quantity: writeMode === 'edit_qty' ? '20' : '10',
		avg_cost: assetKind === 'equity' ? '8.00' : '5.00',
		unit_price: assetKind === 'equity' ? '10.00' : '5.00',
		fx_rate: fxRate ?? null,
		statement_base_currency: 'USD',
		cost_value: assetKind === 'equity' ? '80.00' : '50.00',
		market_value: marketValue ?? '100.00',
		value_base: valueBase ?? '100.00',
		unrealised_pl: assetKind === 'equity' ? '20.00' : '10.00',
		accrued_interest: null
	};

	const change: HoldingChange = { before, set, after };
	const result = normalizeHolding(change, 'USD');
	const batch = evaluateHoldingBatch([change], 'USD');

	if (currencyMode === 'fx_zero') {
		return !result.ok && result.reason === 'invalid_rate' && !batch.ok && batch.row === 0;
	}
	if (currencyMode === 'fx_missing') {
		return !result.ok && result.reason === 'missing_rate' && !batch.ok && batch.row === 0;
	}
	if (!result.ok || !batch.ok || batch.sets.length !== 1) return false;

	const { patch } = result;
	if (patch.statement_base_currency !== 'USD') return false;
	if (currencyMode === 'fx_implied' && patch.fx_rate !== '1.250000') return false;
	if (assetKind === 'cash') {
		if (
			patch.avg_cost !== null ||
			patch.unit_price !== null ||
			patch.cost_value !== null ||
			patch.unrealised_pl !== null
		) {
			return false;
		}
	} else if (writeMode === 'edit_qty' && currencyMode !== 'fx_implied') {
		// 20 * 10 = 200 market, 20 * 8 = 160 cost, 40 unrealised P&L
		if (
			patch.market_value !== '200.00' ||
			patch.cost_value !== '160.00' ||
			patch.unrealised_pl !== '40.00'
		) {
			return false;
		}
	}
	if (writeMode === 'edit_symbol') {
		if (patch['live_price'] !== null || patch['rsi'] !== null) return false;
	}
	if (writeMode === 'edit_qty') {
		if (patch['live_price'] !== null || 'rsi' in patch) return false;
	}
	return true;
}
