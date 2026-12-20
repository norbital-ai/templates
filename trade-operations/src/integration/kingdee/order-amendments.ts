import { Effect, Schema } from 'effect';
import type { Id, InstanceId, Json, PlainDate, SyncCtx } from '@norbital-ai/fuselage';
import { hash } from '../../lib/commercial.js';
import { isCommercialAmendmentField } from '../../data/model/orders/order-history.js';
import { bills, directionsOf, type Bill } from './bills.js';
import {
	checked,
	exactId,
	nullableText,
	quietOwnedPage,
	readNativeRows,
	sourceDate,
	text,
	type NativeProjection
} from './order-source.js';
import { Instant, SourceRowInvalid, type SqlRow } from './polling.js';

/** How many entries of the log one page takes. */
const PAGE = 500;

const checkpointProjection = (billTypes: readonly number[]): NativeProjection => ({
	sql: `/* kingdee-order-amendments-checkpoint */
SELECT 'alter' AS __key,
 LOWER(CONVERT(varchar(36),r.database_guid)) AS database_guid,
 LOWER(CONVERT(varchar(36),r.recovery_fork_guid)) AS recovery_fork_guid,
 CONVERT(varchar(30),COALESCE((SELECT MAX(FID) FROM dbo.ICOrderAlter WHERE FBillType IN (${billTypes.join(',')})),0)) AS max_fid,
 CONVERT(varchar(30),(SELECT COUNT_BIG(*) FROM dbo.ICOrderAlter WHERE FBillType IN (${billTypes.join(',')}))) AS total_rows,
 CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at
FROM sys.database_recovery_status r
WHERE r.database_id=DB_ID()`
});

const amendmentsProjection = (billTypes: readonly number[], after: string): NativeProjection => ({
	sql: `/* kingdee-order-amendments */
SELECT TOP ${PAGE} RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),a.FID),20) AS __key,
 CONVERT(varchar(30),a.FID) AS alter_id,
 CONVERT(varchar(30),a.FInterID) AS order_fid,
 CONVERT(varchar(10),a.FBillType) AS bill_type,
 a.FTableName AS table_name,
 a.FVersionNo AS version,
 CONVERT(varchar(10),a.FChangeDate,23) AS changed_on,
 a.FChangeUser AS changed_by,
 a.FChangeType AS change_type,
 a.FChangeField AS field_name,
 a.FNumbers AS item_code,
 a.FitemName AS item_name,
 a.FoldNo AS line_no,
 CAST(a.FBChangeValue AS nvarchar(400)) AS before_value,
 CAST(a.FEChangeValue AS nvarchar(400)) AS after_value,
 CAST(a.FChangeCauses AS nvarchar(400)) AS reason
FROM dbo.ICOrderAlter a
WHERE a.FBillType IN (${billTypes.join(',')}) AND a.FID>${after} ORDER BY a.FID`
});

const Cursor = Schema.Struct({
	protocol: Schema.Literal('kingdee-order-amendments-v2'),
	source: Schema.String,
	directions: Schema.String,
	max_fid: Schema.String,
	total_rows: Schema.String,
	order_count: Schema.Int,
	order_fid_bounds: Schema.String,
	/** The last entry a read still under way has taken. */
	after: Schema.optionalKey(Schema.String)
});

const classifyChangeType = (raw: string | null): 'add' | 'edit' | 'delete' => {
	const value = (raw ?? '').trim();
	if (value === '新增' || value.toLowerCase() === 'add') return 'add';
	if (value === '删除' || value.toLowerCase() === 'delete') return 'delete';
	return 'edit';
};

const classifyScope = (tableName: string | null): 'header' | 'line' => {
	const value = (tableName ?? '').trim().toLowerCase();
	return value === 'seorder' || value === 'poorder' ? 'header' : 'line';
};

const cleanValue = (value: string | null): string | null => {
	if (value === null) return null;
	const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
	return trimmed || null;
};

const integerString = (value: string): bigint | null =>
	/^\d+$/.test(value) ? BigInt(value) : null;

/**
 * Mirrors Kingdee `dbo.ICOrderAlter` amendment audit entries for every owned synced order.
 * Only fields explicitly allowlisted as logistics-safe are marked `commercial: false`;
 * all monetary, tax, term, and unrecognized fields are tagged `commercial: true` so
 * logistics policies filter them out at the database boundary.
 */
export const readOrderAmendments = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: Pick<SyncCtx<'kingdee'>, 'query' | 'configuration' | 'request'>
) {
	const directions = directionsOf(ctx.configuration);
	const directionsKey = directions.join('+');
	const billTypes = directions.map((direction) => bills[direction].type);
	// Reset silently if upgrading from an older cursor protocol (v1 had no DB identity guard).
	const prior =
		cursor === null
			? null
			: Schema.is(Cursor)(cursor)
				? cursor
				: typeof cursor === 'object' &&
					  cursor !== null &&
					  'protocol' in cursor &&
					  cursor.protocol === 'kingdee-order-amendments-v1'
					? null
					: yield* new SourceRowInvalid({
							column: '$cursor',
							reason: 'The order amendments checkpoint is invalid'
						});

	const [checkpointRow] = yield* readNativeRows(ctx, checkpointProjection(billTypes));
	if (!checkpointRow) {
		return yield* new SourceRowInvalid({
			column: 'ICOrderAlter',
			reason: 'The order amendments checkpoint returned no source state'
		});
	}
	const { sourceIdentity, maxFid, totalRows, observedAt } = yield* checked(() => ({
		sourceIdentity: `${text(checkpointRow, 'database_guid')}:${text(checkpointRow, 'recovery_fork_guid')}:${ctx.configuration.branchNo}`,
		maxFid: exactId(checkpointRow, 'max_fid'),
		totalRows: exactId(checkpointRow, 'total_rows'),
		observedAt: text(checkpointRow, 'observed_at')
	}));

	if (prior && prior.source !== sourceIdentity) {
		return yield* new SourceRowInvalid({
			column: '$cursor',
			reason:
				'The source database, recovery fork or branch changed; review the source before resetting its cursor'
		});
	}

	const { orders: orderStats } = yield* ctx.query({
		orders: {
			where: {
				ledger: { eq: instance },
				direction: { in: [...directions] },
				kingdee_fid: { is_null: false }
			},
			aggregate: { count: true, min: ['kingdee_fid'], max: ['kingdee_fid'] }
		}
	});
	const orderCount = orderStats.count ?? 0;
	const orderFidBounds = `${orderStats.min?.kingdee_fid ?? ''}|${orderStats.max?.kingdee_fid ?? ''}`;

	const now: typeof Cursor.Type = {
		protocol: 'kingdee-order-amendments-v2',
		source: sourceIdentity,
		directions: directionsKey,
		max_fid: maxFid,
		total_rows: totalRows,
		order_count: orderCount,
		order_fid_bounds: orderFidBounds
	};
	// what it reads by is Kingdee's log and the orders linked here: where both stand, so does what it read
	const sameOrders =
		prior !== null &&
		prior.directions === directionsKey &&
		prior.order_count === orderCount &&
		prior.order_fid_bounds === orderFidBounds;
	if (
		sameOrders &&
		prior.after === undefined &&
		prior.max_fid === maxFid &&
		prior.total_rows === totalRows
	)
		return quietOwnedPage(cursor);

	// a read under way goes on from its last entry, and ends on what stood when it began; with the same orders only the
	// entries added since are read; anything else reads the log from its start
	const { after: taken, ...began } = prior?.after === undefined ? now : prior;
	const added = sameOrders && BigInt(totalRows) >= BigInt(prior.total_rows);
	const after = taken ?? (added ? prior.max_fid : '0');
	const entries: readonly SqlRow[] = yield* readNativeRows(
		ctx,
		amendmentsProjection(billTypes, after)
	);
	const read = yield* checked(() =>
		entries.flatMap((row) => {
			const direction = directions.find(
				(name) => String(bills[name].type) === exactId(row, 'bill_type')
			);
			return direction ? [{ row, direction, fid: exactId(row, 'order_fid') }] : [];
		})
	);
	const { orders: owned } = yield* ctx.query({
		orders: {
			where: {
				ledger: { eq: instance },
				direction: { in: [...directions] },
				kingdee_fid: { in: [...new Set(read.map(({ fid }) => fid))] }
			},
			fields: ['direction', 'kingdee_fid'],
			// an SO and a PO can carry the same number
			limit: 2 * PAGE
		}
	});
	const byOrder = new Map(
		owned.rows.map(({ id, direction, kingdee_fid }) => [`${direction}:${kingdee_fid}`, id])
	);

	const observed = Instant(observedAt);
	const out: Array<{
		readonly $id: string;
		readonly $version: string;
		readonly external_code: string;
		readonly order: Id<'orders'>;
		readonly version: string;
		readonly changed_on: PlainDate;
		readonly changed_by: string | null;
		readonly change_type: 'add' | 'edit' | 'delete';
		readonly scope: 'header' | 'line';
		readonly field_name: string;
		readonly item_code: string | null;
		readonly item_name: string | null;
		readonly line_no: string | null;
		readonly before_value: string | null;
		readonly after_value: string | null;
		readonly reason: string | null;
		readonly commercial: boolean;
		readonly source_updated_at: typeof observed;
	}> = [];

	yield* checked(() => {
		for (const { row, direction, fid } of read) {
			const alterId = exactId(row, 'alter_id');
			const orderId = byOrder.get(`${direction}:${fid}`);
			if (!orderId) continue;
			const changedOn = sourceDate(row, 'changed_on');
			if (!changedOn) continue;
			const fieldName = cleanValue(nullableText(row, 'field_name'));
			if (!fieldName) {
				throw new SourceRowInvalid({
					column: 'FChangeField',
					reason: 'Order amendment row is missing FChangeField'
				});
			}
			const version = cleanValue(nullableText(row, 'version')) ?? '001';
			const external = `alter:${alterId}`;
			const rawLineNo = cleanValue(nullableText(row, 'line_no'));
			const record = {
				external_code: external,
				order: orderId,
				version,
				changed_on: changedOn,
				changed_by: cleanValue(nullableText(row, 'changed_by')),
				change_type: classifyChangeType(nullableText(row, 'change_type')),
				scope: classifyScope(nullableText(row, 'table_name')),
				field_name: fieldName,
				item_code: cleanValue(nullableText(row, 'item_code')),
				item_name: cleanValue(nullableText(row, 'item_name')),
				// Kingdee uses sentinel 99999 for newly added lines in FoldNo.
				line_no: rawLineNo === '99999' ? null : rawLineNo,
				before_value: cleanValue(nullableText(row, 'before_value')),
				after_value: cleanValue(nullableText(row, 'after_value')),
				reason: cleanValue(nullableText(row, 'reason')),
				commercial: isCommercialAmendmentField(fieldName)
			};
			out.push({
				$id: external,
				$version: hash(record),
				...record,
				source_updated_at: observed
			});
		}
	});

	const last = entries.length === PAGE ? entries.at(-1) : undefined;
	return {
		rows: out,
		cursor: last ? { ...began, after: yield* checked(() => exactId(last, 'alter_id')) } : began,
		more: last !== undefined
	};
});
