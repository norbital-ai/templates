// Direct-import formal verification of `./+service.ts` formatting, line diffs, staff routing, and header/approval filters.
import type { Actor } from '@norbital-ai/fuselage';
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	amount,
	buildOrderStandings,
	byOf,
	changedHeaderOrderIds,
	concerned,
	excludedApprovalParticipants,
	factPair,
	lineFact,
	lineFacts,
	listed,
	membersByRole,
	moved,
	orderBadges,
	orderLabel,
	orderTitle,
	stableHash,
	staffOf,
	tableRows
} from './+service.ts';

type LineDiffKind = 'none' | 'qty' | 'price' | 'product';
type ActorKind = 'member' | 'system';

let diffKind: LineDiffKind = 'qty';
let actorKind: ActorKind = 'member';
let includeFinance = false;

export function setLineDiffCase(d: LineDiffKind) {
	diffKind = d;
	actorKind = 'member';
	includeFinance = false;
}

export function setActorFinanceCase(a: ActorKind, fin: boolean) {
	diffKind = 'qty';
	actorKind = a;
	includeFinance = fin;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Notice formatting, line diffing, staff lookup, table truncation, and approval participant exclusion are deterministic and exact. */
export function noticeFormattingAndHelpersSound() {
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const u3 = testId<'sys_user'>('u3');
	const tMgr = testId<'sys_team'>('t_mgr');
	const tLog = testId<'sys_team'>('t_log');
	const tFin = testId<'sys_team'>('t_fin');
	const p1 = testId<'products'>('p1');
	const p2 = testId<'products'>('p2');
	const o1 = testId<'orders'>('o1');

	const actor: Actor =
		actorKind === 'member'
			? {
					kind: 'member',
					id: u1,
					email: null,
					phone: null,
					external: false,
					teams: [],
					team_path: [],
					admin: false,
					party: null
				}
			: { kind: 'system', run: testId<'sys_run'>('r1'), by: { automation: 'warnings' } };
	if ((byOf(actor) === u1) !== (actorKind === 'member')) return false;

	if (amount('2000', 'kg') !== '2 MT') return false;
	if (moved('A', 'B') !== 'A → B') return false;
	if (stableHash('abc') !== stableHash('abc')) return false;

	const baseLine = {
		product_name: 'Resin A',
		product: p1,
		quantity: '1000',
		unit: 'kg',
		unit_price: '10',
		discount_pct: '0',
		tax_rate: '13',
		packaging: null,
		purchase_order_no: null
	};
	const nextLine =
		diffKind === 'none'
			? baseLine
			: diffKind === 'qty'
				? { ...baseLine, quantity: '2000' }
				: diffKind === 'price'
					? { ...baseLine, unit_price: '12' }
					: { ...baseLine, product: p2, product_name: 'Resin B' };
	if (lineFact(baseLine) !== 'Resin A 1 MT') return false;
	const facts = lineFacts(baseLine, nextLine);
	if (diffKind === 'none' && facts.length !== 0) return false;
	if (diffKind !== 'none' && facts.length !== 1) return false;

	const [k1, v1] = factPair('2026-06-15 · Resin A 1 MT');
	const [k2] = factPair('Resin A 1 MT → 2 MT');
	if (k1 !== '2026-06-15' || v1 !== 'Resin A 1 MT' || k2 !== 'Resin A') return false;

	const teams = [
		{ id: tMgr, policies: ['manager' as const] },
		{ id: tLog, policies: ['logistics' as const] },
		{ id: tFin, policies: ['finance' as const] }
	];
	const users = [
		{ id: u1, team: tMgr },
		{ id: u2, team: tLog },
		{ id: u3, team: tFin }
	];
	const staff = staffOf(users, teams);
	const who = concerned(staff, u3);
	if (who.length !== 3) return false;

	const roles = membersByRole(teams, users, includeFinance);
	if (roles.managers.length !== 1 || roles.logistics.length !== 1) return false;
	if (includeFinance && roles.finance?.length !== 1) return false;
	if (!includeFinance && roles.finance !== undefined) return false;

	const label = orderLabel(
		{ number: 'SO-1', direction: 'sales', party_name: 'Acme', owner_name: 'Alice' },
		['Bob']
	);
	if (
		label.title !==
			orderTitle({ number: 'SO-1', direction: 'sales', party_name: 'Acme', owner_name: 'Alice' }, [
				'Bob'
			]) ||
		label.badges !== orderBadges({ direction: 'sales', owner_name: 'Alice' }, ['Bob'])
	)
		return false;

	if (
		tableRows(
			[
				['a', 'b'],
				['c', 'd']
			],
			1
		).split('\n').length !== 2
	)
		return false;
	if (!listed([{ line: 'L1', under: ['U1'] }]).includes('– U1')) return false;

	const baseOrder = {
		id: o1,
		direction: 'sales' as const,
		party: testId<'parties'>('pt1'),
		owner: u1,
		warehouse: null,
		ordered_on: PlainDate.unsafe('2026-06-15'),
		estimated_delivery_date: null,
		currency: 'CNY' as const,
		tax_inclusive: true,
		payment_method: null,
		order_source: null,
		payment_terms: null,
		payment_time: null,
		trade: { kind: 'domestic' as const },
		contact: null,
		party_order_no: null,
		delivery_address: null,
		logistics_handler: null,
		contract_remarks: null
	};
	const changed = changedHeaderOrderIds(
		[{ ...baseOrder, contract_remarks: diffKind === 'none' ? null : 'Updated' }],
		new Map([[o1, baseOrder]])
	);
	if (changed.has(o1) !== (diffKind !== 'none')) return false;

	const nowMs = Date.parse('2026-06-15T10:00:00.000Z');
	const excluded = excludedApprovalParticipants(
		[
			{
				requester: u2,
				closed_by: `member:${u1}`,
				closed_at: '2026-06-15T09:59:58.000Z',
				$records: [o1]
			}
		],
		new Set([o1]),
		byOf(actor),
		nowMs
	);
	if (actorKind === 'member' && (!excluded.has(u1) || !excluded.has(u2))) return false;
	if (actorKind === 'system' && excluded.size !== 0) return false;

	const standings = buildOrderStandings(
		[
			{
				id: o1,
				number: 'SO-1',
				direction: 'sales',
				party_name: 'Acme',
				owner: u1,
				owner_name: 'Alice',
				lines: [{ product_name: 'Resin A', quantity: '1000', unit: 'kg', group: null }]
			}
		],
		new Map([[o1, [u2]]]),
		new Map([
			[u1, 'Alice'],
			[u2, 'Bob']
		])
	);
	return standings.get(o1)?.deliveries[0] === 'Resin A 1 MT';
}
