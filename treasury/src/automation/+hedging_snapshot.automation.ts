import { automation, PlainDate, type QueryRow } from '@norbital-ai/fuselage';
import { addDays, addMonths, usdOn, type FxRateRow } from '../service/calculations/+service.ts';
import {
	FX_OUTCOMES,
	FX_STRUCTURES,
	OPEN_DEALS,
	WATCH_KEYS,
	dealView,
	fixingBaseUsd,
	gainUsd,
	watch
} from '../service/fx/+service.ts';

const REFERENCE = ['SGD', 'MYR', 'IDR', 'JPY', 'CNY', 'EUR'] as const;
const isCurrency = (code: string): code is Uppercase<string> => /^[A-Z]{3}$/.test(code);

const RATE_OUT = {
	currency: { kind: 'text' },
	rate_date: { kind: 'date' },
	usd_per_unit: { kind: 'text' }
} as const;

const FIXING_OUT = {
	id: { kind: 'text' },
	fixing_date: { kind: 'date' },
	settlement_date: { kind: 'date', optional: true },
	side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
	notional: { kind: 'text', optional: true },
	leveraged_notional: { kind: 'text', optional: true },
	strike: { kind: 'text', optional: true },
	firm: { kind: 'bool' },
	condition: { kind: 'text', optional: true },
	condition_side: { kind: 'enum', values: ['above', 'below'], optional: true },
	condition_level: { kind: 'text', optional: true },
	fixing_rate: { kind: 'text', optional: true },
	outcome: { kind: 'enum', values: FX_OUTCOMES, optional: true },
	settled_amount: { kind: 'text', optional: true },
	note: { kind: 'text', optional: true }
} as const;

const DEAL_OUT = {
	id: { kind: 'ref', to: 'fx_deal' },
	status: { kind: 'enum', values: ['proposal', 'draft', 'live'] },
	structure: { kind: 'enum', values: FX_STRUCTURES },
	pair: { kind: 'text' },
	side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
	trade_date: { kind: 'date', optional: true },
	notional_currency: { kind: 'text', optional: true },
	notional: { kind: 'text', optional: true },
	leveraged_notional: { kind: 'text', optional: true },
	strike: { kind: 'text', optional: true },
	knock_out: { kind: 'text', optional: true },
	knock_out_type: { kind: 'enum', values: ['at_expiry', 'continuous'], optional: true },
	knock_in: { kind: 'text', optional: true },
	spot_reference: { kind: 'text', optional: true },
	forward_reference: { kind: 'text', optional: true },
	forward_reference_date: { kind: 'date', optional: true },
	target: { kind: 'text', optional: true },
	target_rule: { kind: 'enum', values: ['prorata', 'full', 'none'] },
	dci_deposit_currency: { kind: 'text', optional: true },
	dci_deposit_amount: { kind: 'text', optional: true },
	dci_yield_pct: { kind: 'text', optional: true },
	ended_on: { kind: 'date', optional: true },
	notes: { kind: 'text', optional: true },
	fixings: { kind: 'object', many: true, fields: FIXING_OUT }
} as const;

export default automation({
	mode: 'call',
	description: 'automations.hedging_snapshot.description',
	input: {
		scope: { kind: 'enum', values: ['overview', 'fixings', 'deal', 'proposal'] },
		deal: { kind: 'ref', to: 'fx_deal', optional: true },
		proposal: { kind: 'ref', to: 'fx_proposal', optional: true }
	},
	output: {
		kind: 'union',
		by: 'scope',
		arms: {
			overview: {
				deals_count: { kind: 'int' },
				live_count: { kind: 'int' },
				valued_count: { kind: 'int' },
				total_value_usd: { kind: 'number' },
				needs_rate_count: { kind: 'int' },
				oldest_needs_rate: { kind: 'text', optional: true },
				soon_count: { kind: 'int' },
				soon_firm_count: { kind: 'int' },
				soon_firm_usd: { kind: 'number', optional: true },
				soon_unvalued: { kind: 'int' },
				closest_ko_pct: { kind: 'number', optional: true },
				ladder: {
					kind: 'object',
					many: true,
					fields: { month: { kind: 'text' }, usd: { kind: 'text' } }
				},
				ladder_unvalued: { kind: 'int' },
				live_deals: {
					kind: 'object',
					many: true,
					fields: {
						id: { kind: 'ref', to: 'fx_deal' },
						bank: { kind: 'text' },
						pair: { kind: 'text' },
						structure: { kind: 'enum', values: FX_STRUCTURES },
						side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
						strike: { kind: 'text', optional: true },
						spot: { kind: 'text', optional: true },
						left: { kind: 'int' },
						value: { kind: 'text', optional: true }
					}
				},
				reference: {
					kind: 'object',
					many: true,
					fields: { currency: { kind: 'text' }, per_usd: { kind: 'text' } }
				},
				watching: {
					kind: 'object',
					many: true,
					fields: {
						deal: { kind: 'ref', to: 'fx_deal' },
						bank: { kind: 'text' },
						pair: { kind: 'text' },
						structure: { kind: 'enum', values: FX_STRUCTURES },
						warn: { kind: 'bool' },
						key: { kind: 'enum', values: WATCH_KEYS },
						values: { kind: 'record', of: { kind: 'text' } }
					}
				}
			},
			fixings: {
				todo_count: { kind: 'int' },
				rows: {
					kind: 'object',
					many: true,
					fields: {
						deal: { kind: 'ref', to: 'fx_deal' },
						fixing_date: { kind: 'date' },
						bank: { kind: 'text' },
						pair: { kind: 'text' },
						structure: { kind: 'enum', values: FX_STRUCTURES },
						reference: { kind: 'text' },
						side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
						currency: { kind: 'text' },
						amount: { kind: 'text', optional: true },
						strike: { kind: 'text', optional: true },
						fixing_rate: { kind: 'text', optional: true },
						outcome: { kind: 'enum', values: FX_OUTCOMES, optional: true },
						exchanged: { kind: 'text', optional: true },
						gain_usd: { kind: 'text', optional: true },
						missing_rate: { kind: 'bool' },
						todo: { kind: 'bool' }
					}
				}
			},
			deal: {
				deal: { kind: 'object', optional: true, fields: DEAL_OUT },
				rates: { kind: 'object', many: true, fields: RATE_OUT }
			},
			proposal: {
				deals: { kind: 'object', many: true, fields: DEAL_OUT },
				rates: { kind: 'object', many: true, fields: RATE_OUT }
			}
		}
	},
	policies: ['reports'],
	starters: ['treasury', 'finance', 'viewer'],
	run: function* ({ scope, deal: dealId, proposal: proposalId }, ctx) {
		const today = ctx.today;
		const loadRates = function* (currencies: readonly string[], since?: PlainDate) {
			const list = [...new Set(currencies)].filter(isCurrency);
			const rows: FxRateRow[] = [];
			if (list.length === 0) return rows;
			yield* ctx.query.fx_rate(
				{
					name: 'rates',
					where: {
						currency: { in: list },
						...(since === undefined ? {} : { rate_date: { gte: since } })
					},
					limit: 1000
				},
				function* (batch) {
					rows.push(...batch);
				}
			);
			return rows;
		};
		const toRateOut = (rates: readonly FxRateRow[]) =>
			rates.map((r) => ({
				currency: r.currency,
				rate_date: PlainDate.unsafe(r.rate_date),
				usd_per_unit: r.usd_per_unit
			}));

		if (scope === 'deal') {
			if (dealId == null) return { scope: 'deal' as const, deal: null, rates: [] };
			const found = (yield* ctx.query.fx_deal({
				name: 'default',
				where: { id: { eq: dealId } },
				limit: 1,
				omit: ['bank', 'proposal', 'documents']
			})).rows[0];
			if (found === undefined) return { scope: 'deal' as const, deal: null, rates: [] };
			const rates = yield* loadRates([found.pair.slice(0, 3), found.pair.slice(3, 6)]);
			return {
				scope: 'deal' as const,
				deal: found,
				rates: toRateOut(rates)
			};
		}

		if (scope === 'proposal') {
			if (proposalId == null) return { scope: 'proposal' as const, deals: [], rates: [] };
			const deals = (yield* ctx.query.fx_deal({
				name: 'default',
				where: { proposal: { eq: proposalId } },
				limit: 100,
				omit: ['bank', 'proposal', 'documents']
			})).rows;
			const currencies = deals.flatMap((d) => [d.pair.slice(0, 3), d.pair.slice(3, 6)]);
			const rates = yield* loadRates(currencies, addDays(today, -450));
			return {
				scope: 'proposal' as const,
				deals,
				rates: toRateOut(rates)
			};
		}

		const allDeals: QueryRow<'fx_deal', 'position'>[] = [];
		yield* ctx.query.fx_deal({ name: 'position', ...OPEN_DEALS }, function* (batch) {
			allDeals.push(...batch);
		});
		const currencies = [
			...(scope === 'overview' ? REFERENCE : []),
			...allDeals.flatMap((d) => [d.pair.slice(0, 3), d.pair.slice(3, 6)])
		];
		const rates = yield* loadRates(currencies);

		if (scope === 'fixings') {
			const rows = allDeals
				.flatMap((d) => {
					const v = dealView(d, rates, today);
					const currency = d.notional_currency ?? d.pair.slice(0, 3);
					return d.fixings.map((f) => {
						const r = v.result.get(f.id);
						const converted =
							r?.gain == null
								? null
								: gainUsd(d.pair, r.gain, f.settlement_date ?? f.fixing_date, rates);
						return {
							deal: d.id,
							fixing_date: f.fixing_date,
							bank: d.bank?.code ?? '',
							pair: d.pair,
							structure: d.structure,
							reference: d.bank_reference ?? d.trade_date ?? '',
							side: d.side ?? f.side,
							currency,
							amount: f.notional ?? d.notional,
							strike: f.strike ?? d.strike,
							fixing_rate: f.fixing_rate,
							outcome: r?.outcome ?? null,
							exchanged: r?.amount ?? null,
							gain_usd: converted,
							missing_rate: r?.gain != null && converted === null,
							todo: f.fixing_date < today && (r?.outcome ?? null) === null
						};
					});
				})
				.sort((a, b) => a.fixing_date.localeCompare(b.fixing_date));
			return {
				scope: 'fixings' as const,
				todo_count: rows.filter((r) => r.todo).length,
				rows
			};
		}

		const views = allDeals.map((deal) => ({ deal, view: dealView(deal, rates, today) }));
		const live = views.filter((d) => d.view.state === 'live');
		const valued = live.filter((d) => d.view.position?.total_usd != null);
		const needs = views.flatMap((d) => d.view.needsRate.map((f) => f.fixing_date)).sort();
		const soon = live.flatMap((d) =>
			d.view.open
				.filter((f) => f.fixing_date <= addDays(today, 14))
				.map((f) => ({
					firm: f.firm,
					usd: fixingBaseUsd(d.deal, f, today, rates)
				}))
		);
		const soonFirm = soon.filter((s) => s.firm);
		const soonFirmValued = soonFirm.filter(
			(s): s is { firm: boolean; usd: number } => s.usd !== null
		);
		const ko = live
			.map((d) => d.view.position?.ko_distance_pct ?? null)
			.filter((x): x is number => x !== null);
		const ladderData = Array.from({ length: 6 }, (_, i) => addMonths(today, i).slice(0, 7)).map(
			(month) => {
				let total = 0;
				let unvalued = 0;
				for (const d of live) {
					for (const f of d.view.open) {
						if (!f.firm || !f.fixing_date.startsWith(month)) continue;
						const v = fixingBaseUsd(d.deal, f, today, rates);
						if (v === null) unvalued += 1;
						else total += v;
					}
				}
				return { month, usd: String(Math.round(total)), unvalued };
			}
		);
		const reference = REFERENCE.flatMap((c) => {
			const r = usdOn(c, today, rates);
			return r === null ? [] : [{ currency: c, per_usd: (1 / Number(r)).toFixed(4) }];
		});
		const watching = live
			.flatMap((d) =>
				watch(d.deal, d.view, today).map((w) => ({
					deal: d.deal.id,
					bank: d.deal.bank?.code ?? '',
					pair: d.deal.pair,
					structure: d.deal.structure,
					warn: w.warn,
					key: w.key,
					values: Object.fromEntries(Object.entries(w.values).map(([k, v]) => [k, String(v)]))
				}))
			)
			.sort((a, b) => Number(b.warn) - Number(a.warn));
		return {
			scope: 'overview' as const,
			deals_count: allDeals.length,
			live_count: live.length,
			valued_count: valued.length,
			total_value_usd: valued.reduce((s, d) => s + (d.view.position?.total_usd ?? 0), 0),
			needs_rate_count: needs.length,
			oldest_needs_rate: needs[0] ?? null,
			soon_count: soon.length,
			soon_firm_count: soonFirm.length,
			soon_firm_usd:
				soonFirm.length === 0
					? 0
					: soonFirmValued.length === 0
						? null
						: soonFirmValued.reduce((s, x) => s + x.usd, 0),
			soon_unvalued: soonFirm.length - soonFirmValued.length,
			closest_ko_pct: ko.length === 0 ? null : Math.min(...ko),
			ladder: ladderData.map(({ month, usd }) => ({ month, usd })),
			ladder_unvalued: ladderData.reduce((s, m) => s + m.unvalued, 0),
			live_deals: live.map(({ deal, view }) => ({
				id: deal.id,
				bank: deal.bank?.code ?? '—',
				pair: deal.pair,
				structure: deal.structure,
				side: deal.side,
				strike: deal.strike,
				spot: view.spot === null ? null : view.spot.toFixed(4),
				left: view.open.length,
				value: view.position?.total_usd == null ? null : view.position.total_usd.toFixed(2)
			})),
			reference,
			watching
		};
	}
});
