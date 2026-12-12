import { Array as Arr, DateTime, Effect, Hash, Result } from 'effect';
import { new_id, type EffectCtx, type Id } from '@norbital-ai/fuselage';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import {
	addDays,
	getErrorMessage,
	isJsonObject,
	jsonObject,
	stableJson,
	type Json,
	type JsonObject,
	type Refusal
} from '../../../../../lib/foundation.js';
import { idOf, idsOf, objectValue, queryRows } from '../../../../../lib/reads.js';
import {
	NEVER,
	accountsOf,
	apply,
	eventsOf,
	expired,
	ledgerKey,
	openedBy,
	useBy,
	windowOf,
	windowStart
} from './core.js';
import { employerOn } from '../../../entity/service/company.js';
import { employmentOn, startsOf } from '../../service/person.js';
import { lawsWith, type Law } from '../../../jurisdiction/service/law.js';
import {
	FIELDS,
	MANUAL,
	covers,
	manualOf,
	settle,
	stintsOf,
	stintsRead,
	uniqueIds,
	type Ctx,
	type Plan
} from './ledger_store.js';
import { entitlementOf, type LeaveRow } from './entitlement.js';
import { entitlementPlans } from './posting_plans.js';
import { personOf } from './entry_postings.js';

type CompanyData = Readonly<
	Record<
		'jurisdiction' | 'jurisdiction_change' | 'entity' | 'entity_change' | 'work_event',
		readonly JsonObject[]
	>
>;
const NO_COMPANY: CompanyData = {
	jurisdiction: [],
	jurisdiction_change: [],
	entity: [],
	entity_change: [],
	work_event: []
};
/** Per-entity cache across sync batches so overlapping batches never re-fetch companies or laws. */
interface CompanyCache {
	readonly entities: Map<string, JsonObject>;
	readonly changes: Map<string, readonly JsonObject[]>;
	readonly workEvents: Map<string, readonly JsonObject[]>;
	readonly loaded: Set<string>;
	/** The next day each jurisdiction's law changes, if it does inside the horizon. */
	readonly lawTurns: Map<string, string | undefined>;
}
/** People synced in one pass of reads and one settle. */
const SYNC_BATCH = 40;
/** How far ahead a sync asks for the day its answer would next differ: every yearly window turns inside it. */
const HORIZON_DAYS = 367;
const rangeFrom = (stint: JsonObject) =>
	isJsonObject(stint.effective_range) ? String(stint.effective_range.from) : '';

/**
 * Sync: entitlements on a day, from the rows in force and the facts of each person's employment that day. For the
 * people named, a batch of them at a time, or for everyone with a stint, a keyset scan of batches; each batch a read
 * keyed by its people, one of their companies and the settle's one. A company's law and events are read once and kept
 * for its next batches.
 * A row that cannot be worked out for a person raises a task naming both, and stops nobody else's. It answers with
 * `boundary`, the first day on which anyone's answer would differ: the day to sync next.
 */
export const syncEntitlements = Effect.fn('ledger.syncEntitlements')(function* (
	ctx: Ctx & Pick<EffectCtx, 'schedule'>,
	employees?: readonly string[]
) {
	if (employees?.length === 0) return { people: 0, boundary: undefined };
	const companies: CompanyCache = {
		entities: new Map(),
		changes: new Map(),
		workEvents: new Map(),
		loaded: new Set(),
		lawTurns: new Map()
	};
	// Each invocation has its own CPU limit. Queue large sets under the usual per-group key.
	// A full scan replaces the previous groups by position. Each group then has just one
	// timed continuation. A targeted write keeps its own key and can advance a full scan.
	let slot = 0;
	const sync = Effect.fnUntraced(function* (
		ids: readonly Id<'employee_profile'>[],
		before?: string
	) {
		if (ids.length <= SYNC_BATCH) return yield* syncPeople(ctx, ids, companies, before);
		for (const group of Arr.chunksOf(ids, SYNC_BATCH)) {
			const key = employees === undefined ? `ledger:next:${slot++}` : ledgerKey(group);
			yield* ctx.schedule('ledger', { employees: group }, { key, conflict: 'replace' });
		}
		return { people: 0, boundary: before };
	});
	if (employees !== undefined)
		return yield* sync(idsOf('employee_profile', [...new Set(employees)]));
	const initial: { readonly people: number; readonly boundary: string | null } = {
		people: 0,
		boundary: null
	};
	// everyone with a stint: a keyset scan of them
	const done = yield* ctx.query(
		{
			employee_profile: { where: { employment: { some: {} } }, fields: ['id'], limit: 1000 }
		},
		function* (rows, { acc }) {
			const synced = yield* sync(
				rows.map((row) => row.id),
				acc.boundary ?? undefined
			);
			return { people: acc.people + synced.people, boundary: synced.boundary ?? null };
		},
		{ initial }
	);
	return { people: done.people, boundary: done.boundary ?? undefined };
});

const syncPeople = Effect.fnUntraced(function* (
	ctx: Ctx,
	employees: readonly Id<'employee_profile'>[],
	companies: CompanyCache,
	/** The earliest day an earlier batch found its answer would differ: nothing later is looked for. */
	before: string | undefined
) {
	const day = ctx.today;
	// their stints, balances and the rows HR keyed by hand
	const own = yield* queryRows(ctx.query, {
		...stintsRead(employees),
		employee_balance: {
			where: { employee_id: { in: employees } },
			fields: ['employee_id', 'account'],
			limit: 10000
		},
		ledger_entry: {
			where: { ...MANUAL, balance_id: { is: { employee_id: { in: employees } } } },
			fields: FIELDS,
			limit: 10000
		}
	});
	// a balance row opens with the person's first stint; a pass opens any that is still missing, so nobody is left where
	// every entry is refused for want of one. Its id is minted here: an empty balance needs no read back
	const has = new Set(own.employee_balance.map((row) => row.employee_id));
	const opened = employees
		.filter((id) => !has.has(id))
		.map((employee_id) => ({ id: new_id('employee_balance'), employee_id, account: {} }));
	// a scan batch keys its acts by their order: the two a retry may no longer need are keyed by what they write, so the
	// settle's write keeps its place
	const [first] = opened;
	if (first !== undefined)
		yield* ctx.act({ 'employee_balance.create': opened }, { key: `ledger:open:${first.id}` });
	// the companies those stints name: each entity and law is read once and reused across overlapping batches
	const named = own.employment.flatMap((row) =>
		isJsonObject(row.entity_id) ? [row.entity_id] : []
	);
	const ids = idsOf(
		'entity',
		named.map((row) => row.id)
	);
	const missingIds = ids.filter((id) => !companies.loaded.has(id));
	const codes = [...new Set(named.map((row) => String(row.settings_code)))];
	const { got: theirs, laws } = yield* lawsWith(
		ctx.query,
		codes,
		(law, fresh): Effect.Effect<CompanyData, ReadFailed | Refusal> =>
			missingIds.length === 0 && fresh.length === 0
				? Effect.succeed(NO_COMPANY)
				: queryRows(ctx.query, {
						entity: {
							where: { id: { in: missingIds } },
							fields: ['id', 'settings_code'],
							limit: 10000
						},
						entity_change: { where: { entity_id: { in: missingIds } }, limit: 10000 },
						...law,
						work_event: {
							where: { entity_id: { in: missingIds } },
							fields: [
								'id',
								'entity_id',
								'employment_id',
								'catalog_code',
								'from',
								'to',
								'location'
							],
							limit: 10000
						}
					})
	);
	if (missingIds.length > 0) {
		const newChanges = Map.groupBy(theirs.entity_change ?? [], (row) => String(row.entity_id));
		const newEvents = Map.groupBy(
			(theirs.work_event ?? []).map((row) => ({
				code: row.catalog_code ?? null,
				entity_id: row.entity_id ?? null,
				employment_id: row.employment_id == null ? null : row.employment_id,
				from: row.from ?? null,
				to: row.to == null ? null : row.to,
				location: row.location ?? null
			})),
			(row) => String(row.entity_id)
		);
		for (const row of theirs.entity ?? []) companies.entities.set(String(row.id), row);
		for (const id of missingIds) {
			companies.changes.set(id, newChanges.get(id) ?? []);
			companies.workEvents.set(id, newEvents.get(id) ?? []);
			companies.loaded.add(id);
		}
	}
	const read = {
		...own,
		employee_balance: [...own.employee_balance, ...opened.map((row) => jsonObject(row))]
	};
	const manual = manualOf(read.ledger_entry ?? []);
	// a stint's law is its entity's jurisdiction as it stands on the day
	const lineage = new Map(
		[...companies.entities].map(([id, row]) => [id, String(row.settings_code)])
	);
	const lawIn = (entity: unknown, on: string) => laws(lineage.get(String(entity)), on);
	// the next day a company's law changes: its rows are one object between two changes, so the day is halved to
	const lawTurn = (entity: unknown): readonly string[] => {
		const code = lineage.get(String(entity));
		if (code === undefined) return [];
		if (!companies.lawTurns.has(code)) {
			const held = laws(code, day)?.rows.leave_catalog;
			const same = (ahead: number) => laws(code, addDays(day, ahead))?.rows.leave_catalog === held;
			let [low, high] = [1, HORIZON_DAYS];
			while (low < high) {
				const mid = Math.floor((low + high) / 2);
				if (same(mid)) low = mid + 1;
				else high = mid;
			}
			companies.lawTurns.set(code, same(low) ? undefined : addDays(day, low));
		}
		const found = companies.lawTurns.get(code);
		return found === undefined ? [] : [found];
	};
	// a law's rows are the same between two of its changes: read once, whatever days ask
	const decoded = new WeakMap<object, readonly (LeaveRow & { readonly account: string })[]>();
	const rowsOf = (law: Law | undefined) => {
		if (law === undefined) return [];
		const held = decoded.get(law.rows.leave_catalog);
		if (held !== undefined) return held;
		const rows = (['leave', 'claim'] as const).flatMap((account) =>
			law.rows[`${account}_catalog`].map((row) => ({
				account,
				code: String(row.code),
				lookup: objectValue(row.lookup)
			}))
		);
		decoded.set(law.rows.leave_catalog, rows);
		return rows;
	};
	// a stint no terms row has reached yet (a hire still being written) owes nothing
	const { parts: stints } = stintsOf(read);
	const agreed = Map.groupBy(
		stints.filter((parts) => parts.terms.length > 0),
		(parts) => String(parts.stint.employee_id)
	);
	const eventsFor = (contract: JsonObject) =>
		(companies.workEvents.get(String(contract.entity_id)) ?? []).filter(
			(event) => event.employment_id == null || event.employment_id === String(contract.id)
		);
	const chains = Map.groupBy(
		stints.map((parts) => parts.stint),
		(row) => String(row.employee_id)
	);
	const employerAt = (entity: unknown, on: string) => {
		const entityKey = String(entity);
		const company = companies.entities.get(entityKey);
		return company === undefined
			? undefined
			: employerOn(company, companies.changes.get(entityKey) ?? [], on);
	};
	const plans: Plan[] = [];
	const failed: {
		entity_id: Id<'entity'>;
		employee_id: Id<'employee_profile'>;
		employment_id: Id<'employment'>;
		title: string;
		occurrence_key: string;
	}[] = [];
	let boundary = before;
	for (const balance of read.employee_balance ?? []) {
		const own = agreed.get(String(balance.employee_id)) ?? [];
		const accounts = accountsOf(balance.account);
		const chain = chains.get(String(balance.employee_id)) ?? [];
		/**
		 * What the sync says of this person on a day: the stint covering it as it stands then, under the law of that day,
		 * and each row's plans, or why a row cannot be worked out. `undefined` on a day no stint of theirs covers.
		 */
		const answerOn = (on: string) => {
			const now = own.find((parts) => covers(parts.stint.effective_range, on));
			if (now === undefined) return undefined;
			const contract = employmentOn(now, on);
			const law = lawIn(contract.entity_id, on);
			if (law === undefined) return undefined;
			const starts = startsOf(now.stint, chain, lineage, now.profile.cumulative_service === true);
			const subject = {
				scope: law.code,
				started: starts.service_started_on,
				events: eventsOf(contract)
			};
			const personOn = (held: JsonObject, at: string) =>
				personOf(held, starts, employerAt(held.entity_id, at), eventsFor(held));
			const person = personOn(contract, on);
			return {
				contract,
				law,
				person,
				started: subject.started,
				events: subject.events,
				// row by row: one that cannot be worked out stops no other row
				rows: rowsOf(law).map((row) => ({
					code: row.code,
					planned: Result.try({
						try: () =>
							entitlementPlans(
								[row],
								person,
								subject,
								String(balance.id),
								accounts,
								on,
								// a window that closed settles under the law of its last day and the stint covering it, as it stood then
								({ code }, at) => {
									const then = own.find((parts) => covers(parts.stint.effective_range, at));
									const held = then === undefined ? contract : employmentOn(then, at);
									const found = rowsOf(lawIn(held.entity_id, at)).find(
										(item) => item.code === code
									);
									return found === undefined
										? undefined
										: { lookup: found.lookup, person: personOn(held, at) };
								},
								manual.get(String(balance.id)),
								// an event's days stand under this stint's law as it stood on the event's date
								(code, at) =>
									rowsOf(lawIn(contract.entity_id, at)).find(
										(item) => item.account === 'leave' && item.code === code
									)?.lookup
							),
						catch: getErrorMessage
					})
				}))
			};
		};
		const covering = own.find((parts) => covers(parts.stint.effective_range, day));
		// no stint covers today: the latest to have ended is answered on its last day, so an exit keyed after it prorates
		// what the last payslip settles as one keyed in time, and nothing of it moves after that day
		const ended =
			covering === undefined
				? own
						.flatMap(({ stint }) => {
							const { to } = objectValue(stint.effective_range);
							return typeof to === 'string' && to < day ? [to] : [];
						})
						.toSorted()
						.at(-1)
				: undefined;
		const today = answerOn(ended ?? day);
		if (today !== undefined) {
			const task = {
				entity_id: idOf('entity', today.contract.entity_id),
				employee_id: idOf('employee_profile', balance.employee_id),
				employment_id: idOf('employment', today.contract.id)
			};
			// an event of a kind the law does not name opens nothing, and nothing else would say so
			const named = objectValue(today.law.settings.lookup ?? {}).event_kinds;
			for (const event of Array.isArray(named) ? today.events : [])
				if (Array.isArray(named) && !named.includes(event.kind))
					failed.push({
						...task,
						title: `Event "${event.kind}" of ${event.on} is not one this law names, so it opens no leave. Choose the event again on the contract.`,
						occurrence_key: `event-kind:${String(today.contract.id)}:${event.kind}:${event.on}`
					});
			for (const { code, planned } of today.rows)
				if (Result.isSuccess(planned)) plans.push(...planned.success);
				else
					failed.push({
						...task,
						title: `Leave entitlement not worked out: ${code}. ${planned.failure}`,
						// raised once a month while it stands
						occurrence_key: `entitlement-failure:${String(today.contract.id)}:${code}:${day.slice(0, 7)}`
					});
		}
		// The next day to sync is the first on which this answer would differ. A day the person's facts, their company or
		// the law changes is known and taken as it is. Between two of those only the day itself moves a figure (a month of
		// service, a child's age, a window turning): no rule lists such days, so each is asked in turn, and none is
		// guessed. Only days before the earliest found so far are asked.
		const turn = [
			...own.map((parts) => rangeFrom(parts.stint)),
			...(covering === undefined
				? []
				: [
						...[...covering.terms, ...covering.parameters].map((row) => String(row.effective_from)),
						...(companies.changes.get(String(covering.stint.entity_id)) ?? []).map((row) =>
							String(row.effective_from)
						),
						...lawTurn(covering.stint.entity_id)
					]),
			// the day after an event's leave runs out, what is left of it lapses
			...(today === undefined || covering === undefined
				? []
				: rowsOf(today.law).flatMap(({ lookup }) =>
						today.events.flatMap((event) => {
							const last = useBy(lookup, event);
							return Object.hasOwn(openedBy(lookup), event.kind) && last !== NEVER
								? [addDays(last, 1)]
								: [];
						})
					))
		]
			.filter((on) => on > day)
			.toSorted()[0];
		// nothing of a stint is synced after its last day
		const left = isJsonObject(covering?.stint.effective_range)
			? covering.stint.effective_range.to
			: null;
		const last = [
			boundary,
			turn,
			addDays(day, HORIZON_DAYS),
			...(typeof left === 'string' ? [addDays(left, 1)] : [])
		]
			.flatMap((on) => (on === undefined ? [] : [on]))
			.toSorted()[0];
		if (turn !== undefined && turn === last) boundary = turn;
		if (today === undefined || covering === undefined || last === undefined) continue;
		const windowed = rowsOf(today.law).flatMap(({ account, lookup }) =>
			Object.keys(openedBy(lookup)).length > 0
				? []
				: [{ account, lookup, window: windowOf(lookup) }]
		);
		/** What moves with the day alone: each row's window, and the figure its rule gives in it. */
		const figuresOn = (on: string) =>
			windowed
				.map(({ account, lookup, window }) => {
					const figure =
						account === 'leave'
							? Result.try({
									try: () => entitlementOf(lookup, today.person, on),
									catch: getErrorMessage
								})
							: undefined;
					return `${windowStart(window, on, today.started)}=${
						figure === undefined
							? ''
							: Result.isSuccess(figure)
								? String(figure.success)
								: figure.failure
					}`;
				})
				.join(';');
		const now = figuresOn(day);
		for (let on = addDays(day, 1); on < last; on = addDays(on, 1)) {
			if (figuresOn(on) === now) continue;
			boundary = on;
			break;
		}
	}
	yield* settle(ctx, plans);
	if (failed.length > 0)
		yield* ctx.act(
			{ 'obligation.import': { rows: failed, on_conflict: 'keep' } },
			{ key: `ledger:tasks:${day}:${Hash.string(stableJson(failed))}` }
		);
	return { people: (read.employee_balance ?? []).length, boundary };
});

const YEARS_HELD = 3;
/** Old periods leave the balance through dated movements; the ledger keeps them forever. */
export const retire = Effect.fn('ledger.retire')(function* (ctx: Ctx) {
	const today = ctx.today;
	// every balance, a keyset batch at a time: each batch writes what of it has expired
	yield* ctx.query(
		{ employee_balance: { fields: ['account', 'revision'], limit: 1000 } },
		function* (rows) {
			const due = rows.flatMap((balance) => {
				const movements = expired(accountsOf(balance.account), today, YEARS_HELD);
				return movements.length === 0 ? [] : [{ balance, movements }];
			});
			if (due.length === 0) return;
			const acts: Record<string, Json> = {
				'ledger_entry.create': due.flatMap(({ balance, movements }) =>
					// `REMOVE` only drops the emptied key from the balance: the ledger keeps the movement that emptied it
					movements
						.filter((row) => row.operation !== 'REMOVE')
						.map((row) => jsonObject({ ...row, balance_id: balance.id }))
				),
				'employee_balance.update': due.map(({ balance, movements }) => ({
					target: { id: balance.id, revision: balance.revision },
					set: jsonObject({ account: apply(accountsOf(balance.account), movements) })
				}))
			};
			yield* ctx.act(acts);
		}
	);
});

/** The leave postings and manual adjustments of these rows in a window that has closed. */
const lateIn = (today: unknown, rows: readonly JsonObject[]) => {
	// a window lasts a year: one that began a year ago or more has closed, whatever day of the year it opens on
	const closed = DateTime.formatIsoDate(
		DateTime.subtract(DateTime.makeUnsafe(String(today)), { years: 1 })
	);
	return rows.filter(
		(row) =>
			(String(row.source).startsWith('leave_catalog_entry:') ||
				String(row.source).startsWith('manual:') ||
				(String(row.source).startsWith('payroll_run:') && row.account === 'leave')) &&
			String(row.period).slice(-10) <= closed
	);
};
/** A leave posting or a manual adjustment in a window that has closed can change what carried since: its people sync again. */
export const syncLate = Effect.fn('ledger.syncLate')(function* (
	ctx: Pick<EffectCtx, 'query' | 'schedule' | 'today'>,
	rows: readonly JsonObject[]
) {
	const late = lateIn(ctx.today, rows);
	if (late.length === 0) return;
	const { employee_balance: balances = [] } = yield* queryRows(ctx.query, {
		employee_balance: {
			where: { id: { in: idsOf('employee_balance', uniqueIds(late, 'balance_id')) } },
			fields: ['employee_id'],
			limit: 1000
		}
	});
	const employees = uniqueIds(balances, 'employee_id').map((id) => idOf('employee_profile', id));
	yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
});

/**
 * After a write that carried postings (their rows go straight to storage): the same look at what its sources posted,
 * each row read with its person, in one read.
 */
export const syncLatePosted = Effect.fn('ledger.syncLatePosted')(function* (
	ctx: Pick<EffectCtx, 'query' | 'schedule' | 'today'>,
	sources: readonly string[]
) {
	// an approval move runs the effect with no change list: nothing was written
	if (sources.length === 0) return;
	const { ledger_entry: posted } = yield* queryRows(ctx.query, {
		ledger_entry: {
			where: { source: { in: [...sources] } },
			fields: ['source', 'account', 'period', 'balance_id'],
			limit: 10000,
			balance_id: { fields: ['employee_id'] }
		}
	});
	const late = lateIn(ctx.today, posted);
	if (late.length === 0) return;
	const employees = idsOf(
		'employee_profile',
		late.flatMap((row) => {
			const person = objectValue(row.balance_id).employee_id;
			return typeof person === 'string' ? [person] : [];
		})
	);
	yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
});

/** Who writes the ledger and the balance directly: sync (`payroll_execution`). A record that posts carries its rows in its own write. */
export const writesLedger = (ctx: { readonly policies: readonly string[] }) =>
	ctx.policies.includes('payroll_execution');

/** A sync that failed for good raises a task, so nothing is lost in silence. */
export const raiseFailure = Effect.fn('ledger.raiseFailure')(function* (ctx: Ctx) {
	// This workspace-wide incident can land in an unrelated entity. Keep all error
	// details in the failed run, even if an exception includes confidential values.
	// any one company carries the task: the first page is enough, however many there are
	const { entity } = yield* ctx.query({ entity: { fields: ['id'], limit: 1 } });
	const first = entity.rows[0];
	if (first === undefined) return;
	// a second failure the same day finds the task the first raised
	yield* ctx.act({
		'obligation.import': {
			rows: [
				{
					entity_id: first.id,
					title: 'Ledger sync failed. Ask the HR manager to review the failed run.',
					occurrence_key: `ledger-failure:${ctx.today}:entitlement sync`
				}
			],
			on_conflict: 'keep'
		}
	});
});
