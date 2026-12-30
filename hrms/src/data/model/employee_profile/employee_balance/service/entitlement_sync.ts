import { Array as Arr, Effect, Hash, Result } from 'effect';
import { PlainDate, new_id, type EffectCtx, type Id } from '@norbital-ai/fuselage';
import { covers } from '../../../../../service/dated/+service.js';
import {
	addDays,
	addMonths,
	getErrorMessage,
	isJsonObject,
	jsonObject,
	stableJson,
	type JsonObject
} from '../../../../../service/foundation/+service.js';
import {
	byCompany,
	byStint,
	objectValue,
	refId
} from '../../../../../service/foundation/+service.js';
import { idOf, idsOf, queryRows } from '../../../../../service/reads/io.js';
import {
	NEVER,
	accountsOf,
	expired,
	ledgerKey,
	openedBy,
	retiredBy,
	useBy,
	windowOf,
	windowStart,
	type Accounts
} from './core.js';
import { lawsWith, standing, type Law } from '../../../jurisdiction/service/law.js';
import {
	LEAVE,
	MANUAL,
	heldBy,
	moved,
	movementOf,
	postedBy,
	settle,
	stintsRead,
	syncSoon,
	unsettled,
	type Ctx,
	type Plan
} from './ledger_store.js';
import { entitlementOf } from './entitlement.js';
import { entitlementPlans, manualWanted } from './posting_plans.js';
import {
	entryPlans,
	knownOf,
	rowOfCatalog,
	rowsBy,
	type Found,
	type Known,
	type StandOn
} from './entry_postings.js';

/** People synced in one pass of reads and one settle. */
const SYNC_BATCH = 40;
/** How far ahead a sync asks for the day its answer would next differ: every yearly window turns inside it. */
const HORIZON_DAYS = 367;
/** How long a balance holds a leave year. */
const YEARS_HELD = 3;
/** The months of a leave year, by the letter of its period: the calendar's, a year of service, or a month. */
const MONTHS: Readonly<Record<string, number>> = { Y: 12, S: 12, M: 1 };
/**
 * The day leave has been counted from in a balance that came with none said: the last day of the earliest leave year a
 * rule gave days in (`given`, what the ledger holds of it), or today, where none ended before it. 0025 set it so too.
 */
const countedSince = (given: Accounts | undefined, today: string): PlainDate =>
	Object.values(given?.leave ?? {})
		.flatMap((periods) =>
			Object.entries(periods).flatMap(([period, { entitled = 0 }]) => {
				const [start = '', letter = ''] = period.split('.').toReversed();
				const months = MONTHS[letter];
				if (months === undefined || entitled === 0) return [];
				return [addDays(addMonths(start, months), -1)];
			})
		)
		.reduce((first, day) => (day < first ? day : first), PlainDate.unsafe(today));

/**
 * Sync: entitlements on a day, from the rows in force and the facts of each person's employment that day. For the
 * people named, or for everyone with a stint, a keyset scan of them. More than a batch is queued a batch at a time: each
 * invocation has its own CPU limit. A row that cannot be worked out for a person raises a task naming both, and stops
 * nobody else's. It answers with the first day on which anyone's answer would differ: the day to sync next.
 */
export const syncEntitlements = Effect.fn('ledger.syncEntitlements')(function* (
	ctx: Ctx & Pick<EffectCtx, 'schedule'>,
	employees?: readonly string[]
) {
	// A full scan replaces the previous groups by position. Each group then has just one
	// timed continuation. A targeted write keeps its own key and can advance a full scan.
	let slot = 0;
	const sync = Effect.fnUntraced(function* (ids: readonly Id<'employee_profile'>[]) {
		if (ids.length <= SYNC_BATCH) return yield* syncPeople(ctx, ids);
		for (const group of Arr.chunksOf(ids, SYNC_BATCH)) {
			const key = employees === undefined ? `ledger:next:${slot++}` : ledgerKey(group);
			yield* ctx.schedule('ledger', { employees: group }, { key, conflict: 'replace' });
		}
		return undefined;
	});
	if (employees !== undefined) return yield* sync(idsOf('employee_profile', employees));
	const initial: { readonly boundary: string | null } = { boundary: null };
	// only the last page of the scan can be small enough to sync here
	const done = yield* ctx.query.employee_profile(
		{
			name: 'kiosk',
			where: { employment: { some: {} } },
			omit: ['name', 'employment'],
			limit: 1000
		},
		function* (rows, { acc }) {
			return { boundary: (yield* sync(rows.map((row) => row.id))) ?? acc.boundary };
		},
		{ initial }
	);
	return done.boundary ?? undefined;
});

/** One batch of people: what is read of them, what follows from it, and the difference written. */
const syncPeople = Effect.fnUntraced(function* (
	ctx: Ctx,
	employees: readonly Id<'employee_profile'>[]
) {
	if (employees.length === 0) return undefined;
	// their stints and balances, and what moved the leave in them: their leave, the rows HR keyed by hand and what
	// payslips gave or settled
	const own = yield* queryRows({
		...stintsRead(ctx.query, employees),
		employee_balance: ctx.query.employee_balance({
			name: 'row',
			where: { employee_id: { in: employees } },
			limit: 10000
		}),
		leave_catalog_entry: ctx.query.leave_catalog_entry({
			name: 'payroll',
			// what waits for approval has posted nothing
			as_of: 'approved',
			where: { employment_id: { is: { employee_id: { in: employees } } } },
			omit: ['encashment', 'payroll_run_id', 'employment_id.employee_id'],
			limit: 10000
		}),
		ledger_entry: ctx.query.ledger_entry({
			name: 'default',
			where: { ...MANUAL, balance_id: { is: { employee_id: { in: employees } } } },
			omit: ['note', 'balance_id.employee_id'],
			limit: 10000
		})
	});
	const employee_balance = yield* openBalances(ctx, employees, own.employee_balance);
	const named = own.employment.flatMap((row) =>
		isJsonObject(row.entity_id) ? [row.entity_id] : []
	);
	const companies = idsOf(
		'entity',
		named.map((row) => row.id)
	);
	const { got, laws } = yield* lawsWith(
		ctx.query,
		named.map((row) => row.settings_code),
		(law) =>
			queryRows({
				...law,
				entity: ctx.query.entity({
					name: 'payroll',
					where: { id: { in: companies } },
					omit: ['true_as_of', 'time_zone'],
					limit: 10000
				}),
				entity_change: ctx.query.entity_change({
					name: 'row',
					where: { entity_id: { in: companies } },
					limit: 10000
				}),
				work_event: ctx.query.work_event({
					name: 'payroll',
					where: { entity_id: { is: { id: { in: companies } } } },
					omit: ['entity_id.settings_code'],
					limit: 10000
				})
			})
	);
	const { plans, failed, boundary } = syncAnswer(
		{
			...own,
			...got,
			employee_balance,
			leave_catalog_entry: own.leave_catalog_entry.map(byStint),
			work_event: got.work_event.map(byCompany)
		},
		laws,
		ctx.today
	);
	yield* settle(ctx, plans);
	if (failed.length > 0)
		yield* ctx.import.obligation(
			{ rows: failed, on_conflict: 'keep' },
			{ key: `ledger:tasks:${ctx.today}:${Hash.string(stableJson(failed))}` }
		);
	return boundary;
});

/**
 * Opens every balance still missing, so nobody is left where every entry is refused for want of one, and counts a
 * person's leave from its own day, or from the leave years a balance loaded with none already holds.
 */
const openBalances = Effect.fnUntraced(function* (
	ctx: Ctx,
	employees: readonly Id<'employee_profile'>[],
	balances: readonly (JsonObject & {
		readonly id: Id<'employee_balance'>;
		readonly revision: number;
	})[]
) {
	const has = new Set(balances.map((row) => row.employee_id));
	// a new balance's id is minted here: an empty one needs no read back
	const opened = employees
		.filter((id) => !has.has(id))
		.map((employee_id) => ({
			id: new_id('employee_balance'),
			employee_id,
			kept_from: ctx.today,
			account: {}
		}));
	const undated = balances.filter((row) => row.kept_from == null);
	const given =
		undated.length === 0
			? []
			: (yield* queryRows({
					ledger_entry: ctx.query.ledger_entry({
						name: 'row',
						where: {
							balance_id: { in: undated.map((row) => row.id) },
							account: { eq: 'leave' },
							measure: { eq: 'entitled' },
							source: { like: 'entitlement:%' }
						},
						omit: ['note'],
						limit: 10000
					})
				})).ledger_entry;
	const held = heldBy(given);
	const uncounted = undated.map((row) => ({
		target: { id: row.id, revision: row.revision },
		set: { kept_from: countedSince(held.get(row.id), ctx.today) }
	}));
	// a scan batch keys its acts by their order: the two a retry may no longer need are keyed by what they write, so the
	// settle's write keeps its place
	const first = opened[0]?.id ?? uncounted[0]?.target.id;
	if (first !== undefined)
		yield* ctx.transaction(
			[
				...(opened.length === 0 ? [] : [ctx.create.employee_balance(opened)]),
				...(uncounted.length === 0 ? [] : [ctx.update.employee_balance(uncounted)])
			],
			{ key: `ledger:open:${first}` }
		);
	return [
		...balances.map((row) => ({
			...row,
			...uncounted.find(({ target }) => target.id === row.id)?.set
		})),
		...opened
	];
});

/** The leave and claim rows of a law. */
const rowsIn = (law: Law) =>
	(['leave', 'claim'] as const).flatMap((family) =>
		law.rows[`${family}_catalog`].map((row) => ({ family, ...rowOfCatalog(row) }))
	);

/**
 * What follows from what a sync read, on a day, and nothing else: what each source should have posted that a balance does
 * not hold, a task for each row that could not be worked out, and the first day on which any of it would differ.
 */
export const syncAnswer = (found: Found, laws: Known['laws'], day: string) => {
	const known = knownOf(found, laws);
	// a stint no terms row has reached yet (a hire still being written) owes nothing
	const agreed = Map.groupBy(
		[...known.parts.values()].filter((parts) => parts.terms.length > 0),
		(parts) => String(parts.stint.employee_id)
	);
	const entries = Map.groupBy(
		(found.leave_catalog_entry ?? []).map((row) =>
			jsonObject({ ...row, days: row.leave_catalog_entry_day })
		),
		(row) => String(known.parts.get(String(row.employment_id))?.stint.employee_id)
	);
	const moves = Map.groupBy(found.ledger_entry ?? [], (row) => String(refId(row.balance_id)));
	const retired = retiredBy(day, YEARS_HELD);
	const plans: Plan[] = [];
	const failed: {
		entity_id: Id<'entity'>;
		employee_id: Id<'employee_profile'>;
		employment_id: Id<'employment'>;
		kind: 'SYNC_FAILURE';
		title: string;
		occurrence_key: string;
	}[] = [];
	let boundary: string | undefined;
	for (const balance of found.employee_balance ?? []) {
		const who = String(balance.employee_id);
		const own = agreed.get(who) ?? [];
		const covering = own.find((parts) => covers(parts.stint.effective_range, day));
		const accounts = accountsOf(balance.account);
		// today, and the last day of each stint that ended: an exit keyed after it prorates what the last payslip settles as
		// one keyed in time, and nothing of a stint moves after its last day
		const days = own
			.flatMap(({ stint }) => {
				const { from, to } = objectValue(stint.effective_range);
				return String(from) > day ? [] : [typeof to === 'string' && to < day ? to : day];
			})
			.toSorted()
			.toReversed();
		const [latest] = days;
		/** The stint of theirs covering a day, as it stands then under the law of that day. */
		const standOn: StandOn = (on) => {
			const held = own.find((parts) => covers(parts.stint.effective_range, on));
			return held && known.stands.get(String(held.stint.id))?.(on);
		};
		const today = latest === undefined ? undefined : standOn(latest);
		if (today !== undefined) {
			const on = rowsBy(standOn);
			// what moved the leave, each in the window its own day falls in now: the days taken, and what HR moved by hand. A
			// payslip's own stands where the payslip put it, and the next run moves it
			const [byHand, slips] = Arr.partition(moves.get(String(balance.id)) ?? [], (row) =>
				String(row.source).startsWith('manual:') ? Result.succeed(row) : Result.fail(row)
			);
			const records: readonly Plan[] = [
				...entryPlans(known, 'leave', LEAVE, entries.get(who) ?? []),
				...[...Map.groupBy(byHand, (row) => String(row.source))].map(([source, held]) => ({
					source,
					balance_id: String(balance.id),
					wanted: held.map((row) => manualWanted(on, movementOf(row)))
				}))
			];
			const stands = slips.map(movementOf);
			const kept = {
				from: String(balance.kept_from),
				on,
				moved: [...records.flatMap((plan) => plan.wanted), ...stands]
			};
			const task = {
				entity_id: idOf('entity', today.contract.entity_id),
				employee_id: idOf('employee_profile', who),
				employment_id: idOf('employment', today.contract.id),
				kind: 'SYNC_FAILURE' as const
			};
			// an event of a kind the law does not name opens nothing, and nothing else would say so
			const named = objectValue(today.law.settings.lookup ?? {}).event_kinds;
			for (const event of today.subject.events)
				if (Array.isArray(named) && !named.includes(event.kind))
					failed.push({
						...task,
						title: `Event "${event.kind}" of ${event.on} is not one this law names, so it opens no leave. Choose the event again on the contract.`,
						occurrence_key: `event-kind:${task.employment_id}:${event.kind}:${event.on}`
					});
			const granted: Plan[] = [];
			// row by row: one that cannot be worked out stops no other row
			for (const { family, code } of new Map(
				days.flatMap((at) =>
					rowsIn(standOn(at)?.law ?? today.law).map((row) => [`${row.family}/${row.code}`, row])
				)
			).values()) {
				const planned = Result.try({
					try: () => entitlementPlans(family, code, kept, days, String(balance.id), accounts),
					catch: getErrorMessage
				});
				if (Result.isSuccess(planned)) granted.push(...planned.success);
				else
					failed.push({
						...task,
						title: `Leave entitlement not worked out: ${code}. ${planned.failure}`,
						// raised once a month while it stands
						occurrence_key: `entitlement-failure:${task.employment_id}:${code}:${day.slice(0, 7)}`
					});
			}
			plans.push(...unsettled([...granted, ...records], stands, accounts, retired));
		}
		// The next day to sync is the first on which this answer would differ. A day the person's facts, their company or
		// the law changes is known and taken as it is. Between two of those only the day itself moves a figure (a month of
		// service, a child's age, a window turning): no rule lists such days, so each is asked in turn, and none is
		// guessed. Only days before the earliest found so far are asked.
		const company = String(covering?.stint.entity_id);
		const turn = [
			...own.map((parts) => objectValue(parts.stint.effective_range).from),
			...[
				...(covering === undefined ? [] : [...covering.terms, ...covering.parameters]),
				...(found.entity_change ?? []).filter((row) => row.entity_id === company),
				...(found.jurisdiction_change ?? []).filter(
					(row) => standing(row) && row.jurisdiction_code === known.lineage.get(company)
				)
			].map((row) => row.effective_from),
			// the day after an event's leave runs out, what is left of it lapses
			...(today === undefined || covering === undefined
				? []
				: rowsIn(today.law).flatMap(({ lookup }) =>
						today.subject.events.flatMap((event) => {
							const last = useBy(lookup, event);
							return Object.hasOwn(openedBy(lookup), event.kind) && last !== NEVER
								? [addDays(last, 1)]
								: [];
						})
					))
		]
			.map(String)
			.filter((on) => on > day)
			.toSorted()[0];
		// nothing of a stint is synced after its last day
		const left = covering && objectValue(covering.stint.effective_range).to;
		const last = [
			boundary,
			turn,
			typeof left === 'string' ? addDays(left, 1) : undefined
		].reduce<string>(
			(first, on) => (on !== undefined && on < first ? on : first),
			addDays(day, HORIZON_DAYS)
		);
		if (turn === last) boundary = turn;
		if (today === undefined || covering === undefined) continue;
		const windowed = rowsIn(today.law).flatMap(({ family, lookup }) =>
			Object.keys(openedBy(lookup)).length > 0 ? [] : [{ family, lookup, window: windowOf(lookup) }]
		);
		/** What moves with the day alone: each row's window, and the figure its rule gives in it. */
		const figuresOn = (on: string) =>
			windowed
				.map(({ family, lookup, window }) => {
					const figure = Result.try({
						try: () => (family === 'leave' ? entitlementOf(lookup, today.person, on) : ''),
						catch: getErrorMessage
					});
					return `${windowStart(window, on, today.subject.started)}=${String(Result.merge(figure))}`;
				})
				.join(';');
		const now = figuresOn(day);
		for (let on = addDays(day, 1); on < last; on = addDays(on, 1)) {
			if (figuresOn(on) === now) continue;
			boundary = on;
			break;
		}
	}
	return { plans, failed, boundary };
};

/** Old periods leave the balance through dated movements; the ledger keeps them forever. */
export const retire = Effect.fn('ledger.retire')(function* (ctx: Ctx) {
	const today = ctx.today;
	// every balance, a keyset batch at a time: each batch writes what of it has expired
	yield* ctx.query.employee_balance({ name: 'row', limit: 1000 }, function* (rows) {
		const due = rows.flatMap((row) => {
			const movements = expired(accountsOf(row.account), today, YEARS_HELD);
			return movements.length === 0 ? [] : [moved(jsonObject(row), movements)];
		});
		if (due.length === 0) return;
		yield* ctx.transaction([
			ctx.create.ledger_entry(due.flatMap((one) => one.rows)),
			ctx.update.employee_balance(due.map((one) => one.balance))
		]);
	});
});

/**
 * A leave posting or a manual adjustment in a window that has closed can change what carried since: after a write that
 * posted these sources, the people whose it is sync again. A closed run asks for everyone it paid (`payroll_closed`).
 */
export const syncLate = Effect.fn('ledger.syncLate')(function* (
	ctx: Pick<EffectCtx<'leave_catalog_entry', 'create'>, 'query' | 'schedule' | 'today'>,
	sources: readonly string[]
) {
	const recorded = sources.filter((source) => /^(leave_catalog_entry|manual):/.test(source));
	// an approval move runs the effect with no change list, and a sync's own grants change nothing that carried
	if (recorded.length === 0) return;
	const { ledger_entry: posted } = yield* queryRows({
		ledger_entry: ctx.query.ledger_entry({
			name: 'payroll',
			where: postedBy([...new Set(recorded)]),
			omit: ['operation', 'account', 'code', 'measure', 'amount', 'effective_on', 'source'],
			limit: 10000
		})
	});
	// a window lasts a year: one that began a year ago or more has closed, whatever day of the year it opens on
	const closed = addMonths(ctx.today, -12);
	const late = posted.filter((row) => String(row.period).slice(-10) <= closed);
	yield* syncSoon(
		ctx,
		late.map((row) => objectValue(row.balance_id).employee_id)
	);
});

/** Who writes the ledger and the balance directly: sync (`payroll_execution`). A record that posts carries its rows in its own write. */
export const writesLedger = (ctx: { readonly policies: readonly string[] }) =>
	ctx.policies.includes('payroll_execution');

/** A sync that failed for good raises a task, so nothing is lost in silence. */
export const raiseFailure = Effect.fn('ledger.raiseFailure')(function* (ctx: Ctx) {
	// This workspace-wide incident can land in an unrelated entity. Keep all error
	// details in the failed run, even if an exception includes confidential values.
	// any one company carries the task: the first page is enough, however many there are
	const entity = yield* ctx.query.entity({ name: 'self_service', limit: 1 });
	const first = entity.rows[0];
	if (first === undefined) return;
	// a second failure the same day finds the task the first raised
	yield* ctx.import.obligation({
		rows: [
			{
				entity_id: first.id,
				kind: 'SYNC_FAILURE',
				title: 'Ledger sync failed. Ask the HR manager to review the failed run.',
				occurrence_key: `ledger-failure:${ctx.today}:entitlement sync`
			}
		],
		on_conflict: 'keep'
	});
});
