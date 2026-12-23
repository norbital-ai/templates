import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { moneyFirst, paymentTiming, validUntil } from '../src/lib/contract-terms.js';

it.each([
	['2026-12-22', 3, '2027-03-22'],
	['2026-11-30', 3, '2027-02-28'],
	['2027-11-30', 3, '2028-02-29'],
	['2026-01-31', 1, '2026-02-28'],
	['2026-08-31', 24, '2028-08-31']
])('an offer of %s for %i months stands until %s', (ordered_on, months, until) => {
	expect(validUntil(PlainDate.unsafe(ordered_on), months)).toBe(until);
});

it.each([
	'款到发货',
	'款到自提（收半年承兑）',
	'预收全款',
	'发货前收90天承兑',
	'预付部分货款，提货前付清',
	'预付10%，送货前付余款',
	'预付20%定金，余款发货前付清',
	'预付部分货款，余款到货前付清',
	'预收部分定金，余款款到卸货',
	'T/T in advance',
	'T/T BEFORE ETA DATE',
	'30% deposit, balance before shipment',
	'T/T 7 days before delivery'
])('%s asks for all the money before the goods', (terms) => {
	expect(paymentTiming(terms)).toBe('before_delivery');
});

it.each([
	'',
	'*',
	'电汇',
	'Net 30',
	'30 DAYS',
	'T/T 60 DAYS AFTER B/L DATE',
	'L/C at sight',
	'即期信用证',
	'月结30天收承兑',
	'票到60天',
	'货到付款',
	'货到票到付款',
	'提货后7天内付款',
	'发货后（依开票日期为准）30天付款',
	'合同签订3天内付款',
	'送货后即付款/款到发货',
	'发货前支付50%货款，货到7天内付尾款',
	'发货前收3个月承兑，余款电汇',
	'预付部分定金，剩余到货后付款',
	'预付20%',
	'30% in advance',
	'30% in advance and 70% on delivery'
])('%s leaves money due after the goods, or does not say', (terms) => {
	expect(paymentTiming(terms)).toBe('after_delivery');
});

it.each([
	['款到发货', { kind: 'all', by: 'delivery' }],
	['款到自提（收半年承兑）', { kind: 'all', by: 'delivery' }],
	['发货前收90天承兑', { kind: 'all', by: 'delivery' }],
	['预收全款', { kind: 'all', by: 'delivery' }],
	['T/T in advance', { kind: 'all', by: 'delivery' }],
	['合同签订3天内付款', { kind: 'all', by: 'signing', days: 3 }],
	['预付30%订金，余款发货前付清', { kind: 'share', percent: 30, by: 'signing', days: null }],
	['预付10%，送货前付余款', { kind: 'share', percent: 10, by: 'signing', days: null }],
	[
		'30% deposit, balance before shipment',
		{ kind: 'share', percent: 30, by: 'signing', days: null }
	],
	['发货前支付50%货款，货到7天内付尾款', { kind: 'share', percent: 50, by: 'delivery' }],
	['定金6万，余款发货前付', { kind: 'sum', amount: 60_000, by: 'signing', days: null }],
	['预收10万定金，余款货到7天内付款', { kind: 'sum', amount: 100_000, by: 'signing', days: null }],
	['预付部分货款，提货前付清', { kind: 'part', by: 'signing', days: null }],
	['预付部分定金，剩余到货后付款', { kind: 'part', by: 'signing', days: null }]
] as const)('%s asks for money before the goods', (terms, asked) => {
	expect(moneyFirst(terms)).toEqual(asked);
});

it.each([
	'',
	'月结30天',
	'货到付款',
	'货到30天内付款',
	'票到60天',
	'提货后7天内付款',
	'银行转账',
	'送样',
	// one or the other, nobody can say which
	'送货后即付款/款到发货',
	// a part before the goods with no figure, and not called a deposit
	'发货前收3个月承兑，余款电汇'
])('%s asks for nothing before the goods that can be checked', (terms) => {
	expect(moneyFirst(terms)).toBeNull();
});
