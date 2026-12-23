import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import type { JsonObject } from '../src/lib/foundation.ts';
import { queryRows, type Reader } from '../src/lib/reads.ts';
import { exitsIn, isExitDuty } from '../src/data/model/employee_profile/service/dependants.ts';
import {
	accountsOf,
	apply,
	isMeasure,
	isPeriodKey,
	leftIn,
	type Accounts,
	type Movement
} from '../src/data/model/employee_profile/employee_balance/service/core.ts';

/**
 * What the ledger must always be, checked from outside its service. Hard findings: a balance figure that is not the sum
 * of its ledger rows (`H1`), a ledger source that still holds something and has no record, a run being one only once it
 * is closed (`H3`), an entry shown as paid by a closed run that has no payslip for its person (`H6`), an open exit task
 * on a stint that is no exit or whose last day moved (`H9`). A watch: an entitlement or what is left of it below zero
 * (`W1`).
 * It reads and reports; it repairs nothing.
 */
export type Finding = {
	readonly invariant: 'H1' | 'H3' | 'H6' | 'H9' | 'W1';
	readonly subject: string;
	readonly message: string;
	readonly employee_id?: string;
};
export type Workspace = Readonly<Record<string, readonly JsonObject[]>>;

const ENTRIES = ['leave_catalog_entry', 'claim_catalog_entry', 'adhoc_catalog_entry'] as const;
/** The months a closed run stays watched: an older one is long settled. */
const WATCHED_MONTHS = 2;
const nothing = (value: number) => Math.abs(value) < 1e-8;
const flat = (accounts: Accounts) =>
	Object.entries(accounts).flatMap(([account, codes]) =>
		Object.entries(codes).flatMap(([code, periods]) =>
			Object.entries(periods).flatMap(([period, measures]) =>
				Object.entries(measures).map(
					([measure, value]) => [[account, code, period, measure].join('/'), value] as const
				)
			)
		)
	);
/** What these ledger rows hold, by `account/code/period/measure`: the ledger's own fold. */
const held = (rows: readonly JsonObject[]) =>
	new Map(
		flat(
			apply(
				{},
				rows.flatMap((row): Movement[] =>
					isPeriodKey(row.period) && isMeasure(row.measure)
						? [
								{
									account: String(row.account),
									code: String(row.code),
									period: row.period,
									measure: row.measure,
									operation: row.operation === 'DEDUCT' ? 'DEDUCT' : 'ADD',
									amount: Number(row.amount ?? 0),
									effective_on: String(row.effective_on),
									source: String(row.source)
								}
							]
						: []
				)
			)
		)
	);

/** The findings in a workspace's rows as read on `today`. */
export const findings = (rows: Workspace, today: string): readonly Finding[] => {
	const found: Finding[] = [];
	const ledger = rows.ledger_entry ?? [];
	const byBalance = Map.groupBy(ledger, (row) => String(row.balance_id));
	for (const balance of rows.employee_balance ?? []) {
		const id = String(balance.id);
		const employee_id = String(balance.employee_id);
		const accounts = accountsOf(balance.account);
		const stands = new Map(flat(accounts));
		const says = held(byBalance.get(id) ?? []);
		for (const key of new Set([...stands.keys(), ...says.keys()])) {
			const [figure, sum] = [stands.get(key) ?? 0, says.get(key) ?? 0];
			if (!nothing(figure - sum))
				found.push({
					invariant: 'H1',
					subject: `${id}/${key}`,
					employee_id,
					message: `The balance holds ${figure} at ${key}; its ledger rows sum to ${sum}.`
				});
		}
		for (const [account, codes] of Object.entries(accounts))
			for (const [code, periods] of Object.entries(codes))
				for (const [period, measures] of Object.entries(periods)) {
					// a window with no figure of its own is unlimited or not yet opened: nothing to fall below
					const figured =
						measures.entitled !== undefined ||
						measures.carried !== undefined ||
						measures.limit !== undefined;
					const left = leftIn(measures);
					// claims beyond a yearly limit are not paid: a claim row is never over-taken
					const over = account !== 'claim' && figured && left < 0 && !nothing(left);
					if ((measures.entitled ?? 0) < 0 || over)
						found.push({
							invariant: 'W1',
							subject: `${id}/${account}/${code}/${period}`,
							employee_id,
							message: `${code} is over-taken in ${period}: ${measures.entitled ?? 0} entitled, ${left} left.`
						});
				}
	}

	const closed = (rows.payroll_run ?? []).filter((run) => run.state === 'CLOSED');
	const idsIn = (records: readonly JsonObject[] = []) =>
		new Set(records.map((row) => String(row.id)));
	const exists = new Map<string, ReadonlySet<string>>([
		...ENTRIES.map((model) => [model, idsIn(rows[model])] as const),
		// a draft posts nothing: only a closed run stands behind a ledger row
		['payroll_run', idsIn(closed)]
	]);
	for (const [source, posted] of Map.groupBy(ledger, (row) => String(row.source))) {
		// a retention row empties an old key; no record stands behind it
		if (source.startsWith('retention:')) continue;
		const live = [...Map.groupBy(posted, (row) => String(row.balance_id)).values()].some(
			(own) => ![...held(own).values()].every(nothing)
		);
		if (!live) continue;
		const at = source.indexOf(':');
		const [kind, id] = [source.slice(0, at), source.slice(at + 1)];
		const there =
			kind === 'entitlement'
				? posted.every((row) => id.startsWith(`${String(row.balance_id)}:`))
				: kind === 'manual'
					? posted.every((row) => row.id === id)
					: exists.get(kind)?.has(id) === true;
		if (!there)
			found.push({
				invariant: 'H3',
				subject: source,
				message: `The ledger still holds what ${source} posted, and no such record stands.`
			});
	}

	const since = DateTime.formatIsoDate(
		DateTime.add(DateTime.makeUnsafe(today), { months: -WATCHED_MONTHS })
	);
	const watched = new Set(
		closed.filter((run) => String(run.pay_date) >= since).map((run) => String(run.id))
	);
	const person = new Map(
		(rows.employment ?? []).map((row) => [String(row.id), String(row.employee_id)])
	);
	const paid = new Set(
		(rows.payslip ?? []).map((row) => `${String(row.payroll_run_id)}/${String(row.employee_id)}`)
	);
	for (const model of ENTRIES)
		for (const entry of rows[model] ?? []) {
			const run = String(entry.payroll_run_id);
			const employee_id = person.get(String(entry.employment_id));
			if (watched.has(run) && !paid.has(`${run}/${employee_id}`))
				found.push({
					invariant: 'H6',
					subject: `${model}:${String(entry.id)}`,
					...(employee_id === undefined ? {} : { employee_id }),
					message: `${model} ${String(entry.id)} shows as paid by a run that holds no payslip for its person.`
				});
		}

	const exits = exitsIn(rows.employment ?? [], rows.entity ?? []);
	for (const task of rows.obligation ?? []) {
		const key = String(task.occurrence_key);
		const to = exits.get(String(task.employment_id));
		if (
			task.employment_id != null &&
			isExitDuty(key) &&
			(to === undefined || !key.endsWith(`:${to}`))
		)
			found.push({
				invariant: 'H9',
				subject: `obligation:${String(task.id)}`,
				message: `The exit task ${key} is open and its exit ${to === undefined ? 'no longer stands' : 'moved'}.`
			});
	}
	return found;
};

/** Reads the workspace in one request, every root in pages, and answers its findings. */
export const verify = Effect.fn('integrity.verify')(function* (read: Reader, today: string) {
	const entries = { fields: ['id', 'employment_id', 'payroll_run_id'], limit: 10000 } as const;
	const rows = yield* queryRows(read, {
		employee_balance: { fields: ['id', 'employee_id', 'account'], limit: 10000 },
		// a test workspace is read whole: this oracle never runs in the product
		ledger_entry: {
			fields: [
				'id',
				'balance_id',
				'source',
				'operation',
				'account',
				'code',
				'period',
				'measure',
				'amount',
				'effective_on'
			],
			limit: 10000
		},
		leave_catalog_entry: entries,
		claim_catalog_entry: entries,
		adhoc_catalog_entry: entries,
		payroll_run: { fields: ['id', 'state', 'pay_date'], limit: 10000 },
		payslip: {
			where: {
				payroll_run_id: {
					is: {
						pay_date: {
							gte: PlainDate.unsafe(
								DateTime.formatIsoDate(
									DateTime.add(DateTime.makeUnsafe(today), { months: -WATCHED_MONTHS })
								)
							)
						}
					}
				}
			},
			fields: ['payroll_run_id', 'employee_id'],
			limit: 10000
		},
		employment: {
			fields: ['id', 'employee_id', 'effective_range', 'entity_id'],
			limit: 10000
		},
		entity: { fields: ['id', 'settings_code'], limit: 10000 },
		obligation: {
			where: { state: { eq: 'OPEN' }, employment_id: { is_null: false } },
			fields: ['id', 'employment_id', 'occurrence_key'],
			limit: 10000
		}
	});
	return findings(rows, today);
});
