// Direct-import formal verification of `./+service.ts` (`buildOrderNotices`, `buildCreditReleaseNotices`, `orderRecipients`, `creditReleaseRecipients`).
import type { Actor } from '@norbital-ai/fuselage';
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	buildCreditReleaseNotices,
	buildOrderNotices,
	creditReleaseRecipients,
	orderRecipients,
	type CreditReleaseEvent,
	type DirectOrderEvent,
	type OrderStanding
} from './+service.ts';

type Mode = 'single_order' | 'two_orders_grouped' | 'policy_fallback';
type CreditAction = 'credit_blocked' | 'credit_approved' | 'credit_bypassed' | 'credit_superseded';

let mode: Mode = 'single_order';
let creditAction: CreditAction = 'credit_blocked';

export function setOrderMode(m: Mode) {
	mode = m;
	creditAction = 'credit_blocked';
}

export function setCreditAction(c: CreditAction) {
	mode = 'single_order';
	creditAction = c;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Writers never receive their own notices, batched order writes collapse per recipient, and each credit release emits at most one notice. */
export function noticeBuildersExcludeWriterAndPreserveCardinality() {
	const writer = testId<'sys_user'>('u_writer');
	const mgr = testId<'sys_user'>('u_mgr');
	const log = testId<'sys_user'>('u_log');
	const fin = testId<'sys_user'>('u_fin');
	const o1 = testId<'orders'>('o1');
	const o2 = testId<'orders'>('o2');
	const p1 = testId<'parties'>('p1');
	const cr1 = testId<'credit_releases'>('cr1');

	const actor: Actor = {
		kind: 'member',
		id: writer,
		email: null,
		phone: null,
		external: false,
		teams: [],
		team_path: [],
		admin: false,
		party: null
	};

	const ordRecip = orderRecipients(actor, [writer, mgr]);
	if (ordRecip.some((r) => 'user' in r && r.user === writer)) return false;
	const crRecip = creditReleaseRecipients(actor, [writer, fin]);
	if (crRecip.some((r) => 'user' in r && r.user === writer)) return false;

	const standings = new Map<Id<'orders'>, OrderStanding>([
		[
			o1,
			{
				id: o1,
				owner: writer,
				label: {
					title: 'SO-Alice · Acme · SO-1',
					badges: '`SO` `Alice`',
					number: 'SO-1',
					party: 'Acme'
				},
				deliveries: ['2026-06-20 · Resin A 1 MT']
			}
		],
		[
			o2,
			{
				id: o2,
				owner: writer,
				label: {
					title: 'SO-Alice · Beta · SO-2',
					badges: '`SO` `Alice`',
					number: 'SO-2',
					party: 'Beta'
				},
				deliveries: ['2026-06-21 · Resin B 2 MT']
			}
		]
	]);

	const events: readonly DirectOrderEvent[] =
		mode === 'two_orders_grouped'
			? [
					{ action: 'edited', order: o1, facts: ['Resin A 1 MT → 2 MT'] },
					{ action: 'edited', order: o2, facts: ['Resin B 2 MT → 3 MT'] }
				]
			: [{ action: 'created', order: o1 }];

	const roles =
		mode === 'policy_fallback'
			? null
			: { managers: [mgr, writer], logistics: [log], finance: [fin] };
	const orderNotices = buildOrderNotices(actor, events, standings, { roles });
	if (orderNotices.length !== 1) return false;
	const first = orderNotices[0];
	if (!first) return false;
	if (first.to.some((r) => 'user' in r && r.user === writer)) return false;
	if (mode === 'two_orders_grouped' && first.title.key !== 'notifications.orders.edited_many')
		return false;

	const creditEvents: readonly CreditReleaseEvent[] = [
		{
			action: creditAction,
			release: {
				id: cr1,
				revision: 2,
				party: p1,
				currency: 'CNY',
				route: 'permanent',
				raise_from: '100.00',
				raise_to: '200.00',
				bill_numbers: 'DO-1',
				released_by: 'Admin'
			},
			deliveries: [
				{
					fid: 'f1',
					bill_number: 'DO-1',
					order: o1,
					order_number: 'SO-1',
					block_reasons: ['over_limit'],
					released_by: null
				}
			]
		}
	];
	const creditNotices = buildCreditReleaseNotices(
		actor,
		creditEvents,
		new Map([[p1, 'Acme']]),
		new Map([[o1, writer]]),
		{ roles }
	);
	if (creditNotices.length !== 1) return false;
	const cn = creditNotices[0];
	return cn !== undefined && !cn.to.some((r) => 'user' in r && r.user === writer);
}
