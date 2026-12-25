import { randomUUID } from 'node:crypto';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { bindKingdeeOwner, confirm, workspace, PROBE_NET30, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';
import { Context, Effect, Layer } from 'effect';
import type { DatabaseRequest, DatabaseResult, Json } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import {
	directApprovedSalesOrderSql,
	directApprovedPurchaseOrderSql,
	purchaseOrderSql,
	sourceOrderSql
} from '../src/integration/kingdee/submission.js';
import { purchaseAmendmentSql, sourceAmendmentSql } from '../src/integration/kingdee/amendment.js';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import { sourceFixture } from './source-fixture.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

export type KingdeeRecords = Record<string, Json[]>;
const decodeXml = (value: string) =>
	value
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&gt;', '>')
		.replaceAll('&lt;', '<')
		.replaceAll('&amp;', '&');
const attributes = (value: string) =>
	Object.fromEntries(
		[...value.matchAll(/([A-Za-z0-9_]+)="([^"]*)"/g)].map((match) => [
			match[1] ?? '',
			decodeXml(match[2] ?? '')
		])
	);
const string = (value: Json | undefined, name: string) => {
	if (typeof value !== 'string') throw new Error(`Fixture requires ${name}`);
	return value;
};
const padded = (value: string) => value.padStart(20, '0');
/** A `RAISERROR` of the template's own SQL, as the driver passes it on. */
export const refusal = (message: string) => new FacilityFailure({ kind: 'invalid', message });

/** Use the adapter’s projected aliases and numeric FItemID identities. */
export function kingdeeCatalogue(name = 'Kingdee'): KingdeeRecords {
	return {
		'/parties': [
			{
				external_code: '101',
				source_number: 'CUST-101',
				item_class: 1,
				deleted: 0,
				unused: 0,
				customer_name: `${name} customer`,
				customer_deleted: 0,
				customer_address: null,
				customer_phone: null,
				customer_mobile: null,
				supplier_address: null,
				supplier_phone: null,
				supplier_mobile: null,
				supplier_name: null,
				supplier_deleted: null
			},
			{
				external_code: '201',
				source_number: 'SUP-201',
				item_class: 8,
				deleted: 0,
				unused: 0,
				customer_name: null,
				customer_deleted: null,
				customer_address: null,
				customer_phone: null,
				customer_mobile: null,
				supplier_address: null,
				supplier_phone: null,
				supplier_mobile: null,
				supplier_name: `${name} supplier`,
				supplier_deleted: 0
			}
		],
		'/brands': [],
		'/products': [
			{
				external_code: '301',
				source_number: 'ITEM-301',
				name: `${name} resin`,
				spec: 'A',
				unit: 'kg',
				deleted: 0,
				unused: 0,
				detail_deleted: 0
			}
		],
		'/settlements': [
			{ external_code: '1', code: 'PROBE-NET30', name: 'Probe net 30', deleted: 0 },
			{ external_code: '2', code: 'PROBE-NET60', name: 'Probe net 60', deleted: 0 }
		],
		'/packagings': [
			{ external_code: '2720', source_number: '001', name: '25kg/包', deleted: 0, unused: 0 },
			{ external_code: '2722', source_number: '003', name: '800kg/包', deleted: 0, unused: 0 }
		],
		'/warehouses': [
			{
				external_code: '502',
				source_number: 'WH-502',
				name: `${name} warehouse`,
				group_code: 'GROUP',
				deleted: 0,
				unused: 0
			}
		]
	};
}
export type FixtureSubmission = {
	remote: string;
	hash: string;
	header: Record<string, string>;
	lines: Record<string, string>[];
};
/** A narrow scripted SQL link for native model tests: it runs no SQL Server. */
export function kingdeeFixture(records: () => KingdeeRecords = () => kingdeeCatalogue()) {
	const identity = randomUUID();
	const read = sourceFixture(records, identity);
	const calls: DatabaseRequest[] = [];
	const submissions = new Map<string, FixtureSubmission>();
	const tables: Record<string, SqlRow[]> = {
		SEOrder: [],
		SEOrderEntry: [],
		POOrder: [],
		POOrderEntry: [],
		ICOrderAlter: []
	};
	const state: {
		unreachable: number;
		loseNextReceipt: boolean;
		lostReceipts: number;
		abortAmendments: number;
		/** Runs once as the next amendment reaches Kingdee: another writer's change in between, or a refusal it throws. */
		beforeAmendment?: (() => void) | undefined;
	} = { unreachable: 0, loseNextReceipt: false, lostReceipts: 0, abortAmendments: 0 };
	// SQL Server stamps a row it writes; KIS saves a bill whole, so an entry edit moves its header too
	const stamps = new Map<string, { readonly image: string; readonly version: number }>();
	let clock = 0;
	const hex = (version: number) => `0x${version.toString(16).padStart(16, '0')}`;
	const stamp = () => {
		for (const order of ['SEOrder', 'POOrder'])
			for (const row of tables[order] ?? []) {
				const fid = `${order}:${String(row.fid)}`;
				const image = JSON.stringify([
					{ ...row, rowversion: null },
					(tables[`${order}Entry`] ?? []).filter((entry) => entry.fid === row.fid)
				]);
				if (stamps.get(fid)?.image !== image) stamps.set(fid, { image, version: ++clock });
			}
		return clock + 1;
	};
	let reinserted = 0;
	const receipt = (remote: string, hash: string) => {
		if (state.loseNextReceipt) {
			state.loseNextReceipt = false;
			state.lostReceipts++;
			throw new Error('The committed source receipt was lost');
		}
		return { rows: [{ remote, hash }] };
	};
	const configuration = (purchases = false) => ({
		baseCurrency: 'CNY',
		branchNo: '0',
		writeAccount: `${identity}/${identity}`,
		...(purchases ? { purchaseAccount: `${identity}/${identity}` } : {}),
		billerId: '1',
		maxWindowMinutes: 15,
		currencyBindings: JSON.stringify({ CNY: { id: '1', base: true } }),
		settlementRules: JSON.stringify({
			'PROBE-NET30': { creditDays: 30, fromMonthEnd: false },
			'PROBE-NET60': { creditDays: 60, fromMonthEnd: false }
		})
	});
	const settlementsById = new Map<string, string>([
		['1', 'PROBE-NET30'],
		['2', 'PROBE-NET60']
	]);
	const settlementIdFor = (code: string) => {
		for (const [id, known] of settlementsById) if (known === code) return id;
		const id = String(settlementsById.size + 1);
		settlementsById.set(id, code);
		return id;
	};
	const request = Effect.fnUntraced(function* (operation: DatabaseRequest) {
		calls.push(operation);
		if (state.unreachable > 0) {
			state.unreachable--;
			return yield* new FacilityFailure({ kind: 'upstream', message: 'Kingdee is unreachable' });
		}
		if (
			operation.op !== 'call' ||
			operation.procedure.schema !== 'sys' ||
			operation.procedure.name !== 'sp_executesql'
		)
			return yield* new FacilityFailure({
				kind: 'invalid',
				message: 'A native parameterized SQL call is required'
			});
		const args = operation.arguments;
		const statement = string(args.stmt, 'static SQL');
		return yield* Effect.try({
			try: (): DatabaseResult | null => {
				if (statement.includes('kingdee-credit-control')) {
					const empty =
						'{"credit_enabled":"1","options":[{"mask":"83271","control_range":"3","control":2,"credit_object":1}],"fields":[]}';
					const fingerprint = '1'.repeat(64);
					return {
						rows: [
							{
								fingerprint,
								oversized: false,
								entries: args.prior === fingerprint ? null : empty,
								observed_at: '2026-10-10T00:00:00.000Z'
							}
						]
					};
				}
				// a DO approved for release is audited as asked
				if (statement.includes('/* kingdee-credit-write */'))
					return { rows: [{ outcome: 'audited' }] };
				if (statement.includes('kingdee-credit-release')) {
					const empty =
						'{"credit_enabled":"0","options":[],"fields":[],"unaudited":[],"customers":[],"watched":[]}';
					const fingerprint = '0'.repeat(64);
					return {
						rows: [
							{
								fingerprint,
								oversized: false,
								entries: args.prior === fingerprint ? null : empty,
								observed_at: '2026-10-10T00:00:00.000Z'
							}
						]
					};
				}
				if (statement.includes('MIN_ACTIVE_ROWVERSION') && statement.includes('AS upper'))
					return {
						rows: [
							{
								database_guid: identity,
								recovery_fork_guid: identity,
								observed_at: '2026-10-10T00:00:00.000Z',
								upper: hex(stamp())
							}
						]
					};
				// this Kingdee holds no delivery, invoice or payment
				if (/kingdee-(?:documents|payments)-checkpoint/.test(statement))
					return { rows: [{ __key: 'none', months: '[]' }] };
				// and its change log is not read: what an amendment wrote is counted on `ICOrderAlter`
				if (statement.includes('kingdee-order-amendments-checkpoint'))
					return {
						rows: [
							{
								__key: 'alter',
								database_guid: identity,
								recovery_fork_guid: identity,
								max_fid: '0',
								total_rows: '0',
								observed_at: '2026-10-10T00:00:00.000Z'
							}
						]
					};
				if (statement.includes('kingdee-order-window')) {
					const from = string(args.from, 'window start'),
						to = string(args.to, 'window end'),
						after = string(args.after, 'window continuation'),
						openOnly = statement.includes(
							'head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3'
						),
						liveOnly = statement.includes('head.FChangeMark=0');
					// each direction's headers, keyed as the window keys them: `s` or `p` and the padded FInterID
					const sides = [
						['SEOrder', 'sales'],
						...(statement.includes("'purchasing' AS direction") ? [['POOrder', 'purchasing']] : [])
					] as const;
					return {
						rows: sides
							.flatMap(([order, direction]) =>
								(tables[order] ?? []).flatMap((row): SqlRow[] => {
									const version = hex(stamps.get(`${order}:${String(row.fid)}`)?.version ?? 0);
									const key = `${direction[0]}${String(row.__key)}`;
									if (liveOnly && Number(row.archive ?? 0) !== 0) return [];
									if (openOnly && (Boolean(row.cancelled) || Boolean(row.closed))) return [];
									return row.branch === args.branch &&
										version >= from &&
										version < to &&
										key > after
										? [{ ...row, __key: key, direction, rowversion: version }]
										: [];
								})
							)
							.sort((a, b) => String(a.__key).localeCompare(String(b.__key)))
							.slice(0, Number(/TOP (\d+)/.exec(statement)?.[1] ?? 1000))
					};
				}
				if (statement.includes('kingdee-order-notes')) {
					const orders = statement.includes('dbo.SEOrderEntry') ? 'SEOrder' : 'POOrder';
					if (typeof args.party_order === 'string')
						tables[orders] = (tables[orders] ?? []).map((row) =>
							row.fid === args.remote ? { ...row, party_order_no: args.party_order ?? null } : row
						);
					const table = statement.includes('dbo.SEOrderEntry') ? 'SEOrderEntry' : 'POOrderEntry';
					const notes = [
						...string(args.document, 'line notes').matchAll(/<line\s+([^>]*)\/>/g)
					].map((match) => attributes(match[1] ?? ''));
					tables[table] = (tables[table] ?? []).map((row) => {
						const note = notes.find((note) => note.entry === row.entry_id);
						return row.fid === args.remote && note
							? {
									...row,
									packaging: note.packaging ?? null,
									purchase_order_no: note.purchase_order ?? null
								}
							: row;
					});
					return { rows: [{ outcome: 'noted' }] };
				}
				if (statement === purchaseOrderSql || statement === directApprovedPurchaseOrderSql) {
					const correlation = string(args.correlation, 'FUUID');
					const hash = string(args.fingerprint, 'fingerprint');
					const document = string(args.document, 'source document');
					const header = attributes(/<header\s+([^>]*)\/>/.exec(document)?.[1] ?? '');
					const lines = [...document.matchAll(/<item\s+([^>]*)\/>/g)].map((match) =>
						attributes(match[1] ?? '')
					);
					const entry = (remote: string, line: Record<string, string>, index: number) => {
						const detail = String(Number(remote) * 1000 + Number(line.FEntryID ?? index + 1));
						return {
							__key: padded(detail),
							fid: remote,
							detail_id: detail,
							entry_id: line.FEntryID ?? '',
							item_id: line.FItemID ?? '',
							unit: 'kg',
							delivery_on: line.FDate?.slice(0, 10) ?? null,
							quantity: line.FQty ?? '',
							unit_price: line.FPrice ?? '',
							unit_price_inclusive: line.FAuxTaxPrice ?? '',
							tax_rate: line.FTaxRate ?? '0',
							net_amount: line.FAmount ?? '0',
							tax_amount: line.FTaxAmount ?? '0',
							gross_amount: line.FAllAmount ?? '0'
						};
					};
					const existing = submissions.get(correlation);
					if (!existing) {
						const remote = String(16002 + submissions.size);
						submissions.set(correlation, { remote, hash, header, lines });
						tables.POOrder?.push({
							__key: padded(remote),
							fid: remote,
							branch: header.FBrNo ?? '0',
							uuid: correlation,
							reference: header.FBillNo ?? '',
							currency: 'CNY',
							version: '000',
							cancelled: false,
							archive: 0,
							checker: header.FCheckerID ?? '0',
							checked_on: header.FCheckDate?.slice(0, 10) ?? null,
							closed: 0,
							employee_id: header.FEmpID ?? null,
							department_id: header.FDeptID ?? null,
							party_id: header.FSupplyID ?? '201',
							party_name: 'Kingdee supplier',
							ordered_on: (header.FDate ?? '2026-10-10').slice(0, 10),
							exchange_rate: header.FExchangeRate ?? '1',
							tax_inclusive: 0,
							settlement: 'PROBE-NET30',
							rowversion: '0x0000000000000001'
						});
						tables.POOrderEntry?.push(...lines.map((line, index) => entry(remote, line, index)));
						return receipt(remote, hash);
					}
					if (existing.hash === hash) return receipt(existing.remote, hash);
					const head = tables.POOrder?.find((row) => row.fid === existing.remote);
					if (!head) throw new Error('Owned source order is unavailable');
					const current = (tables.POOrderEntry ?? []).filter((row) => row.fid === existing.remote);
					// the entries last read must still be there: another Kingdee writer changed the PO in between
					const basis = [
						...string(args.previous_document, 'previous PO lines').matchAll(/<item\s+([^>]*)\/>/g)
					].map((match) => attributes(match[1] ?? ''));
					if (
						basis.length !== current.length ||
						basis.some(
							(line) =>
								!current.some(
									(row) =>
										row.entry_id === line.FEntryID &&
										row.item_id === line.FItemID &&
										Number(row.quantity) === Number(line.FQty) &&
										Number(row.net_amount) === Number(line.FAmount)
								)
						)
					)
						return { rows: [{ remote: 'moved', hash }] };
					if (head.checker !== '0' || head.cancelled || head.closed)
						throw refusal(
							'[locked] Kingdee changes order lines in place only while the order is unaudited and open'
						);
					tables.POOrder = (tables.POOrder ?? []).map((row) =>
						row === head
							? {
									...row,
									party_id: header.FSupplyID ?? row.party_id ?? null,
									ordered_on: header.FDate ? header.FDate.slice(0, 10) : (row.ordered_on ?? null),
									exchange_rate: header.FExchangeRate ?? row.exchange_rate ?? null,
									employee_id: header.FEmpID ?? null,
									department_id: header.FDeptID ?? null
								}
							: row
					);
					tables.POOrderEntry = [
						...(tables.POOrderEntry ?? []).filter((row) => row.fid !== existing.remote),
						...lines.map((line, index) => entry(existing.remote, line, index))
					];
					submissions.set(correlation, { ...existing, hash, header, lines });
					return receipt(existing.remote, hash);
				}
				if (statement === sourceAmendmentSql || statement === purchaseAmendmentSql) {
					const isSales = statement === sourceAmendmentSql;
					const orderTable = isSales ? 'SEOrder' : 'POOrder';
					const entryTable = isSales ? 'SEOrderEntry' : 'POOrderEntry';
					const race = state.beforeAmendment;
					state.beforeAmendment = undefined;
					race?.();
					const correlation = string(args.correlation, 'owned UUID');
					const existing = submissions.get(correlation);
					const hash = string(args.fingerprint, 'fingerprint');
					if (!existing) throw new Error('Owned source order is unavailable');
					if (existing.hash === hash) return { rows: [{ remote: existing.remote, hash }] };
					const source = tables[orderTable]?.find(
						(row) => row.fid === existing.remote && !row.archive
					);
					if (!source) throw new Error('Owned source order is unavailable');
					// another Kingdee writer amended the order after the writer read it
					if (source.version !== args.source_version) return { rows: [{ remote: 'moved', hash }] };
					// SET XACT_ABORT: a RAISERROR anywhere rolls the whole amendment back
					// the connection drops mid-batch: SET XACT_ABORT rolls the whole amendment back
					if (state.abortAmendments > 0) {
						state.abortAmendments--;
						throw new Error('The connection dropped during the amendment');
					}
					const version = String(Number(source.version) + 1).padStart(3, '0');
					const document = string(args.document, 'target source document');
					const header = attributes(/<header\s+([^>]*)\/>/.exec(document)?.[1] ?? '');
					const lines = [...document.matchAll(/<item\s+([^>]*)\/>/g)].map((match) =>
						attributes(match[1] ?? '')
					);
					const archiveId = String(50000 + (tables[orderTable]?.length ?? 0));
					tables[orderTable]?.push({
						...source,
						__key: padded(archiveId),
						fid: archiveId,
						uuid: isSales ? crypto.randomUUID() : '',
						cancelled: true,
						archive: 1
					});
					const currentLines =
						tables[entryTable]?.filter((line) => line.fid === existing.remote) ?? [];
					for (const [index, line] of currentLines.entries()) {
						const detail = String(Number(archiveId) * 1000 + index + 1);
						tables[entryTable]?.push({
							...line,
							fid: archiveId,
							__key: padded(detail),
							detail_id: detail
						});
					}
					tables[orderTable] = (tables[orderTable] ?? []).map((row) =>
						row === source
							? {
									...row,
									party_id: (isSales ? header.FCustID : header.FSupplyID) ?? row.party_id ?? null,
									ordered_on: header.FDate ? header.FDate.slice(0, 10) : (row.ordered_on ?? null),
									settlement:
										(header.FSettleID ? settlementsById.get(header.FSettleID) : undefined) ??
										row.settlement ??
										null,
									exchange_rate: header.FExchangeRate ?? row.exchange_rate ?? null,
									employee_id: header.FEmpID ?? row.employee_id ?? null,
									department_id: header.FDeptID ?? row.department_id ?? null,
									version,
									changed_at: '2026-10-10T00:00:00',
									changed_by: '1'
								}
							: row
					);
					tables[entryTable] = (tables[entryTable] ?? []).filter(
						(line) => line.fid !== existing.remote
					);
					for (const [index, line] of lines.entries()) {
						const old = currentLines.find((old) => old.entry_id === line.FEntryID);
						const detail =
							old?.detail_id ??
							String(Number(existing.remote) * 1000 + 100 + Number(line.FEntryID ?? index));
						tables[entryTable].push({
							packaging: old?.packaging ?? null,
							purchase_order_no: old?.purchase_order_no ?? null,
							__key: padded(String(detail)),
							fid: existing.remote,
							detail_id: detail,
							entry_id: line.FEntryID ?? '',
							item_id: line.FItemID ?? '',
							unit: 'kg',
							delivery_on: line.FDate?.slice(0, 10) ?? null,
							quantity: line.FQty ?? '',
							unit_price: (isSales ? line.Fauxprice : line.FPrice) ?? '',
							unit_price_inclusive: (isSales ? line.FTaxPrice : line.FAuxTaxPrice) ?? '',
							tax_rate: (isSales ? line.FCESS : line.FCess) ?? '0',
							net_amount: line.FAmount ?? '0',
							tax_amount: (isSales ? line.FTaxAmt : line.FTaxAmount) ?? '0',
							gross_amount: line.FAllAmount ?? '0'
						});
					}
					submissions.set(correlation, { ...existing, hash, header, lines });
					tables.ICOrderAlter?.push({
						fid: existing.remote,
						version,
						cause: string(args.change_cause, 'amendment cause')
					});
					return receipt(existing.remote, hash);
				}
				if (statement === sourceOrderSql || statement === directApprovedSalesOrderSql) {
					const correlation = string(args.correlation, 'FUUID');
					const hash = string(args.fingerprint, 'fingerprint');
					let existing = submissions.get(correlation);
					if (existing && existing.hash !== hash) {
						// an unaudited SO takes its new lines in place, against the entries last read, as KIS's 修改 does
						const remote = existing.remote;
						const head = tables.SEOrder?.find((row) => row.fid === remote && !row.archive);
						if (!head) throw new Error('Owned source order is unavailable');
						const current = (tables.SEOrderEntry ?? []).filter((row) => row.fid === remote);
						const basis = [
							...string(args.previous_document, 'previous SO lines').matchAll(/<item\s+([^>]*)\/>/g)
						].map((match) => attributes(match[1] ?? ''));
						if (
							basis.length !== current.length ||
							basis.some(
								(line) =>
									!current.some(
										(row) =>
											row.entry_id === line.FEntryID &&
											row.item_id === line.FItemID &&
											Number(row.quantity) === Number(line.FQty) &&
											Number(row.net_amount) === Number(line.FAmount)
									)
							)
						)
							return { rows: [{ remote: 'moved', hash }] };
						if (head.checker !== '0' || head.cancelled || head.closed)
							throw refusal(
								'[locked] Kingdee changes order lines in place only while the order is unaudited and open'
							);
						const document = string(args.document, 'source document');
						const header = attributes(/<header\s+([^>]*)\/>/.exec(document)?.[1] ?? '');
						tables.SEOrder = (tables.SEOrder ?? []).map((row) =>
							row === head
								? {
										...row,
										employee_id: header.FEmpID ?? null,
										department_id: header.FDeptID ?? null
									}
								: row
						);
						const lines = [...document.matchAll(/<item\s+([^>]*)\/>/g)].map((match) =>
							attributes(match[1] ?? '')
						);
						tables.SEOrderEntry = (tables.SEOrderEntry ?? []).filter((row) => row.fid !== remote);
						for (const line of lines) {
							// KIS reinserts the lines with new FDetailIDs
							const detail = String(70000000 + ++reinserted);
							tables.SEOrderEntry.push({
								__key: padded(detail),
								fid: remote,
								detail_id: detail,
								entry_id: line.FEntryID ?? '',
								item_id: line.FItemID ?? '',
								unit: 'kg',
								delivery_on: line.FDate?.slice(0, 10) ?? null,
								quantity: line.FQty ?? '',
								unit_price: line.Fauxprice ?? '',
								unit_price_inclusive: line.FTaxPrice ?? '',
								tax_rate: line.FCESS ?? '0',
								net_amount: line.FAmount ?? '0',
								tax_amount: line.FTaxAmt ?? '0',
								gross_amount: line.FAllAmount ?? '0'
							});
						}
						submissions.set(correlation, { ...existing, hash, lines });
						return receipt(remote, hash);
					}
					if (!existing) {
						const document = string(args.document, 'source document');
						const header = attributes(/<header\s+([^>]*)\/>/.exec(document)?.[1] ?? '');
						const lines = [...document.matchAll(/<item\s+([^>]*)\/>/g)].map((match) =>
							attributes(match[1] ?? '')
						);
						const remote = String(9002 + submissions.size);
						existing = { remote, hash, header, lines };
						submissions.set(correlation, existing);
						tables.SEOrder?.push({
							__key: padded(remote),
							fid: remote,
							branch: header.FBrNo ?? '0',
							uuid: correlation,
							reference: header.FBillNo ?? '',
							currency: 'CNY',
							version: '000',
							cancelled: false,
							archive: 0,
							checker: header.FCheckerID ?? '0',
							checked_on: header.FCheckDate?.slice(0, 10) ?? null,
							closed: 0,
							employee_id: header.FEmpID ?? null,
							department_id: header.FDeptID ?? null,
							party_id: header.FCustID ?? '101',
							party_name: 'Kingdee customer',
							ordered_on: (header.FDate ?? '2026-10-10').slice(0, 10),
							exchange_rate: header.FExchangeRate ?? '1',
							tax_inclusive: 0,
							settlement: 'PROBE-NET30',
							changed_at: null,
							changed_by: null,
							rowversion: '0x0000000000000001'
						});
						for (const [index, line] of lines.entries()) {
							const detail = String(Number(remote) * 1000 + index + 1);
							tables.SEOrderEntry?.push({
								__key: padded(detail),
								fid: remote,
								detail_id: detail,
								entry_id: line.FEntryID ?? '',
								item_id: line.FItemID ?? '',
								unit: 'kg',
								delivery_on: line.FDate?.slice(0, 10) ?? null,
								quantity: line.FQty ?? '',
								unit_price: line.Fauxprice ?? '',
								unit_price_inclusive: line.FTaxPrice ?? '',
								tax_rate: line.FCESS ?? '0',
								net_amount: line.FAmount ?? '0',
								tax_amount: line.FTaxAmt ?? '0',
								gross_amount: line.FAllAmount ?? '0'
							});
						}
					}
					return receipt(existing.remote, hash);
				}
				if (statement.includes('DECLARE @lines xml=CONVERT(xml,@items)')) {
					const requested = string(args.items, 'item lookups');
					return {
						rows: [
							{
								kind: 'party',
								local: '',
								id: string(args.party, 'party'),
								unit_id: '',
								unit_name: '',
								rate: ''
							},
							{
								kind: 'settlement',
								local: '',
								id: settlementIdFor(string(args.settlement, 'settlement')),
								unit_id: '',
								unit_name: '',
								rate: ''
							},
							{
								kind: 'employee',
								local: '',
								id: string(args.employee, 'employee'),
								unit_id: '',
								unit_name: '',
								rate: ''
							},
							{
								kind: 'department',
								local: '',
								id: string(args.department, 'department'),
								unit_id: '',
								unit_name: '',
								rate: ''
							},
							{
								kind: 'currency',
								local: '',
								id: string(args.currency, 'currency'),
								unit_id: '',
								unit_name: '',
								rate: '1'
							},
							...[...requested.matchAll(/<item\s+([^>]*)\/>/g)].map((match) => {
								const line = attributes(match[1] ?? '');
								return {
									kind: 'item',
									local: line.id ?? '',
									id: line.item ?? '',
									unit_id: '401',
									unit_name: 'kg',
									rate: ''
								};
							})
						]
					};
				}
				// the table the rows come from, not the one a header's price basis, delivery date or closing is judged by
				const table = /FROM dbo\.([A-Za-z0-9_]+)\s(?!priced|due|waiting)/.exec(statement)?.[1];
				if (table && tables[table]) {
					const ids = new Set(
						[...string(args.ids, 'native IDs').matchAll(/<id>(.*?)<\/id>/g)].map(
							(match) => match[1] ?? ''
						)
					);
					for (const [key, value] of Object.entries(args))
						if (/^k\d+$/.test(key)) ids.add(string(value, 'order key'));
					const after = string(args.after, 'native continuation');
					return {
						rows: tables[table]
							.filter((row) => {
								if (typeof row.__key !== 'string' || row.__key <= after) return false;
								if (table === 'SEOrder' || table === 'POOrder') {
									if (statement.includes('head.FChangeMark=0'))
										return row.branch === args.branch && !row.archive;
									if (
										statement.includes(
											`kingdee-${table === 'SEOrder' ? 'sales' : 'purchase'}-orders`
										)
									) {
										const refs = new Set(
											(tables[table] ?? [])
												.filter(
													(anchor) =>
														(ids.has(String(anchor.uuid)) || ids.has(String(anchor.fid))) &&
														anchor.branch === args.branch
												)
												.map((anchor) => anchor.reference)
										);
										return refs.has(row.reference) && row.branch === args.branch;
									}
									return ids.has(String(row.uuid)) && row.branch === args.branch;
								}
								return ids.has(String(row.fid));
							})
							.sort((a, b) => String(a.__key).localeCompare(String(b.__key)))
							.slice(0, 1000)
					};
				}
				return null;
			},
			catch: (cause) =>
				cause instanceof FacilityFailure
					? cause
					: new FacilityFailure({ kind: 'upstream', message: String(cause) })
		}).pipe(
			Effect.flatMap((answer) => (answer === null ? read(operation) : Effect.succeed(answer)))
		);
	});
	return { request, calls, submissions, tables, state, configuration };
}

/** A draft over the source-bound party `101` and product `301` the test pack seeds (no master pull). */
export const kingdeeDraft = Effect.fnUntraced(function* (
	t: T,
	fixture: ReturnType<typeof kingdeeFixture>,
	instance: Id<'sys_integration'> = fixtureId('sys_integration', 'kingdee')
) {
	const as = yield* t.as(t.admin);
	const masters = yield* Effect.all(
		{
			parties: as.query.parties({
				name: 'default',
				where: { source: { eq: instance }, external_code: { eq: '101' } },
				limit: 1
			}),
			products: as.query.products({
				name: 'row',
				where: { source: { eq: instance }, external_code: { eq: '301' } },
				limit: 1
			})
		},
		{ concurrency: 'unbounded' }
	);
	const party = masters.parties.rows[0];
	const product = masters.products.rows[0];
	if (!party || !product)
		throw new Error('seed/test must hold the source-bound party 101 and product 301');
	const order = committed(
		yield* as.create.orders([
			{
				direction: 'sales',
				party: party.id,
				currency: 'CNY',
				payment_terms: PROBE_NET30,
				ordered_on: PlainDate.make('2026-10-10'),
				tax_inclusive: false
			}
		])
	).of('orders').id;
	const line = committed(
		yield* as.create.order_lines([
			{
				order,
				product: product.id,
				quantity: '10',
				unit_price: '2',
				discount_pct: '0',
				tax_rate: '13'
			}
		])
	).of('order_lines').id;
	const header = (yield* as.query.orders({ name: 'row', where: { id: { eq: order } }, limit: 1 }))
		.rows[0];
	if (!header) throw new Error('The draft was not committed');
	yield* bindKingdeeOwner(t, header.owner);
	yield* as.update.sys_integration([
		{ target: { id: instance }, set: { configuration: fixture.configuration() } }
	]);
	// the draft's own writes reach no ledger
	yield* t.deliver();
	return { order, line, party: party.id, product: product.id };
});
/** A confirmed PO to the source-bound supplier `201`, on a ledger whose purchase documents are verified. */
export const kingdeePurchase = Effect.fnUntraced(function* (
	t: T,
	fixture: ReturnType<typeof kingdeeFixture>,
	instance: Id<'sys_integration'> = fixtureId('sys_integration', 'kingdee')
) {
	const as = yield* t.as(t.admin);
	yield* t.pull('parties');
	const masters = yield* Effect.all(
		{
			parties: as.query.parties({
				name: 'default',
				where: { source: { eq: instance }, external_code: { eq: '201' } },
				limit: 1
			}),
			products: as.query.products({
				name: 'row',
				where: { source: { eq: instance }, external_code: { eq: '301' } },
				limit: 1
			})
		},
		{ concurrency: 'unbounded' }
	);
	const party = masters.parties.rows[0];
	const product = masters.products.rows[0];
	if (!party || !product)
		throw new Error('The catalogue supplier 201 and product 301 are required');
	const order = committed(
		yield* as.create.orders([
			{
				direction: 'purchasing',
				party: party.id,
				currency: 'CNY',
				payment_terms: PROBE_NET30,
				ordered_on: PlainDate.make('2026-10-10'),
				tax_inclusive: false
			}
		])
	).of('orders').id;
	const line = committed(
		yield* as.create.order_lines([
			{
				order,
				product: product.id,
				quantity: '10',
				unit_price: '2',
				discount_pct: '0',
				tax_rate: '13'
			}
		])
	).of('order_lines').id;
	const header = (yield* as.query.orders({ name: 'row', where: { id: { eq: order } }, limit: 1 }))
		.rows[0];
	if (!header) throw new Error('The draft was not committed');
	yield* bindKingdeeOwner(t, header.owner);
	yield* as.update.sys_integration([
		{
			target: { id: instance },
			set: { configuration: fixture.configuration(true) }
		}
	]);
	yield* t.deliver();
	yield* confirm(t, order);
	return { order, line, party: party.id, product: product.id };
});
export const kingdeeSale = Effect.fnUntraced(function* (
	t: T,
	fixture: ReturnType<typeof kingdeeFixture>,
	instance: Id<'sys_integration'> = fixtureId('sys_integration', 'kingdee')
) {
	const created = yield* kingdeeDraft(t, fixture, instance);
	yield* confirm(t, created.order);
	return created;
});

/**
 * The workspace and scripted Kingdee a file's tests share: `layer(ledger(), { excludeTestServices: true })`, then
 * `yield* Ledger`. Each test makes its own order, so the bill, entries and change log it reads are its own; what the
 * ledger counts across tests (its calls, lost receipts) a test reads from where it started.
 */
export class Ledger extends Context.Service<
	Ledger,
	{ readonly t: T; readonly fixture: ReturnType<typeof kingdeeFixture> }
>()('trade-operations/Ledger') {}
export const ledger = (
	options: {
		/** The scripted Kingdee, where the file's tests need another catalogue or configuration than `kingdeeFixture()`. */
		readonly fixture?: () => ReturnType<typeof kingdeeFixture>;
		/** What the link answers, where the file's tests answer some statements themselves: the Kingdee's own by default. */
		readonly source?: (
			fixture: ReturnType<typeof kingdeeFixture>
		) => (op: DatabaseRequest) => Effect.Effect<DatabaseResult, FacilityFailure>;
		/** The workspace's clock at the start, where it is not the kit's. */
		readonly now?: string;
	} = {}
) =>
	Layer.effect(
		Ledger,
		Effect.gen(function* () {
			const fixture = options.fixture?.() ?? kingdeeFixture();
			return {
				t: yield* workspace({
					source: options.source?.(fixture) ?? fixture.request,
					...(options.now === undefined ? {} : { now: options.now })
				}),
				fixture
			};
		})
	);
/** A confirmed sale written to its SO, audited in Kingdee and read back on the order and its lines. */
export const syncedSale = Effect.fnUntraced(function* () {
	const { t, fixture } = yield* Ledger;
	const as = yield* t.as(t.admin);
	const sale = yield* kingdeeSale(t, fixture);
	const known = new Set(fixture.submissions.keys());
	yield* t.deliver();
	const fid = [...fixture.submissions].find(([correlation]) => !known.has(correlation))?.[1].remote;
	if (!fid) throw new Error('The writer must create the SO');
	fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
		row.fid === fid ? { ...row, checker: '701', checked_on: '2026-10-10' } : row
	);
	const pull = Effect.gen(function* () {
		yield* t.pull('orders');
		yield* t.pull('order_groups');
		yield* t.pull('order_lines');
	});
	yield* pull;
	const read = () =>
		Effect.all(
			{
				orders: as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 }),
				order_lines: as.query.order_lines({ name: 'row', where: { order: { eq: sale.order } } })
			},
			{ concurrency: 'unbounded' }
		);
	const entries = () => (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === fid);
	const setEntries = (rows: readonly SqlRow[]) => {
		fixture.tables.SEOrderEntry = [
			...(fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid !== fid),
			...rows
		];
	};
	/** Kingdee's change log of this SO. */
	const alters = () => (fixture.tables.ICOrderAlter ?? []).filter((row) => row.fid === fid);
	return { t, as, sale, fixture, fid, pull, read, entries, setEntries, alters };
});
export type SyncedSale = Effect.Success<ReturnType<typeof syncedSale>>;
export const setQuantity = Effect.fnUntraced(function* (
	t: T,
	line: Id<'order_lines'>,
	value: string
) {
	const as = yield* t.as(t.admin);
	committed(
		yield* as.update.order_lines([
			{ target: yield* t.target('order_lines', line), set: { quantity: value } }
		])
	).of('order_lines');
});
/** Kingdee's own quantity on every entry of the sale's SO. */
export const kingdeeQuantity = (s: SyncedSale, value: string) =>
	s.setEntries(s.entries().map((row) => ({ ...row, quantity: `${value}.0000000000` })));
