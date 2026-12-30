// Direct-import formal verification of `./+service.ts` (order ownership, credit release authority, link/release guards, brand handlers).
import type { Clock } from '@norbital-ai/fuselage';
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	brandHandlers,
	lineProductEditable,
	logisticsStaff,
	managerWritableOrder,
	memberOf,
	ownSales,
	purchasing,
	pureLinkUpdate,
	releaseAsker,
	releaseOnly,
	unlinkedOrders,
	type OrderScopeRow,
	type ReleaseAskerRole
} from './+service.ts';

type RoleKind = 'admin' | 'sales' | 'finance' | 'other' | 'system';
type OrderDir = 'sales' | 'purchasing';
type OwnerMatch = 'mine' | 'other';

let role: RoleKind = 'sales';
let orderDir: OrderDir = 'sales';
let ownerMatch: OwnerMatch = 'mine';
let ownerVerified = true;

export function setReviewCase(r: RoleKind, d: OrderDir, o: OwnerMatch, v: boolean) {
	role = r;
	orderDir = d;
	ownerMatch = o;
	ownerVerified = v;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const makeActor = (r: RoleKind): Clock['actor'] =>
	r === 'system'
		? { kind: 'system', run: testId<'sys_run'>('run1'), by: { automation: 'warnings' } }
		: {
				kind: 'member',
				id: testId<'sys_user'>('u1'),
				email: null,
				phone: null,
				external: false,
				teams: [],
				team_path: [],
				admin: r === 'admin',
				party: null
			};

const makeReleaseRole = (r: RoleKind): ReleaseAskerRole =>
	r === 'admin' || r === 'finance' ? 'manager_or_finance' : r === 'sales' ? 'sales' : 'other';

/** Order ownership, manager write authority, and credit release asker permissions obey strict role boundaries. */
export function orderAndReleaseAuthoritySound() {
	const actor = makeActor(role);
	const releaseRole = makeReleaseRole(role);
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');

	const mem = memberOf({ actor });
	if ((mem !== null) !== (role !== 'system')) return false;

	const order: OrderScopeRow = {
		direction: orderDir,
		owner: ownerMatch === 'mine' ? u1 : u2,
		kingdee: {
			fid: '1',
			reference: 'SO-1',
			exchange_rate: '1',
			version: '1',
			status: 'issued',
			closed: false,
			owner_verified: ownerVerified
		}
	};
	const isOwn = ownSales({ actor })(order);
	const expectedOwn =
		role !== 'system' && orderDir === 'sales' && ownerMatch === 'mine' && ownerVerified;
	if (isOwn !== expectedOwn) return false;
	if (purchasing(order) !== (orderDir === 'purchasing')) return false;
	if (managerWritableOrder({ actor })(order) !== (orderDir === 'purchasing' || expectedOwn))
		return false;

	const asker = releaseAsker(releaseRole, actor, [order]);
	if (role === 'system' || role === 'other') {
		if (asker !== 'may_not') return false;
	} else if (role === 'admin' || role === 'finance') {
		if (asker !== 'may') return false;
	} else if (asker !== (expectedOwn ? 'may' : 'may_not')) {
		return false;
	}
	return (
		releaseAsker(releaseRole, actor, undefined) ===
		(role === 'sales' ? 'reading' : role === 'admin' || role === 'finance' ? 'may' : 'may_not')
	);
}

/** Pure link updates, release-only checks, unlinked deletion, product edit lock, and brand handler tie-breaking are exact. */
export function guardsAndLogisticsRoutingExact() {
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const b1 = testId<'brands'>('b1');
	const b2 = testId<'brands'>('b2');
	const t1 = testId<'sys_team'>('t1');

	if (!pureLinkUpdate([{ before: { linked: false }, set: { linked: true } }])) return false;
	if (pureLinkUpdate([{ before: { linked: true }, set: { linked: true } }])) return false;
	if (
		!releaseOnly([
			{
				before: {
					order: testId<'orders'>('o1'),
					product: testId<'products'>('p1'),
					unit: 't',
					reserved: '5'
				},
				set: { reserved: '2' },
				after: { reserved: '2' }
			}
		])
	)
		return false;
	if (
		unlinkedOrders([
			{ linked: false, archived: false },
			{ linked: true, archived: false }
		]) !== 1
	)
		return false;
	if (!lineProductEditable('create') || lineProductEditable('edit') || lineProductEditable('view'))
		return false;

	const handlers = brandHandlers(ownerMatch === 'mine' ? [b1, b2] : [b1], [
		{ brand: { id: b1 }, profile: { user_id: { id: u1 } } },
		{ brand: { id: b2 }, profile: { user_id: { id: u1 } } },
		{ brand: { id: b1 }, profile: { user_id: { id: u2 } } }
	]);
	if (ownerMatch === 'mine' && handlers.lead !== u1) return false;
	if (ownerMatch === 'other' && handlers.lead !== null) return false;
	return (
		logisticsStaff([{ id: u1, team: t1, active: true }], [{ id: t1 }], u1) &&
		!logisticsStaff([{ id: u1, team: t1, active: false }], [{ id: t1 }], u1)
	);
}
