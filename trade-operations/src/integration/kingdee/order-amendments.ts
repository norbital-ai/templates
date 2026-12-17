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
	selectByIds,
	sourceDate,
	text,
	type NativeProjection
} from './order-source.js';
import { Instant, SourceRowInvalid, type SqlRow } from './polling.js';

const idsSql = "(SELECT n.value('.', 'nvarchar(100)') FROM @ids.nodes('/ids/id') AS keys(n))";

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

const amendmentsProjection = (bill: Bill, afterFid: string | null): NativeProjection => ({
	sql: `/* kingdee-order-amendments-${bill.name} */
SELECT RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),a.FID),20) AS __key,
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
WHERE a.FBillType=${bill.type} AND a.FInterID IN ${idsSql}${afterFid ? ` AND a.FID>${afterFid}` : ''}`
});

const Cursor = Schema.Struct({
	protocol: Schema.Literal('kingdee-order-amendments-v2'),
	source: Schema.String,
	directions: Schema.String,
	max_fid: Schema.String,
	total_rows: Schema.String,
	order_count: Schema.Int,
	order_fid_bounds: Schema.String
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
	ctx: Pick<SyncCtx<'kingdee'>, 'query' | 'configuration' | 'request'>,
	unchanged: boolean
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

	if (
		unchanged &&
		prior &&
		prior.directions === directionsKey &&
		prior.max_fid === maxFid &&
		prior.total_rows === totalRows &&
		prior.order_count === orderCount &&
		prior.order_fid_bounds === orderFidBounds
	) {
		return quietOwnedPage(cursor);
	}

	const nextCursor = {
		protocol: 'kingdee-order-amendments-v2' as const,
		source: sourceIdentity,
		directions: directionsKey,
		max_fid: maxFid,
		total_rows: totalRows,
		order_count: orderCount,
		order_fid_bounds: orderFidBounds
	};

	if (orderCount === 0 || totalRows === '0') {
		return { rows: [], cursor: nextCursor, more: false };
	}

	// If no linked orders were added or removed and ICOrderAlter only appended new FIDs, read strictly FID > prior.max_fid.
	const priorMax = prior ? integerString(prior.max_fid) : null;
	const currentMax = integerString(maxFid);
	const priorTotal = prior ? integerString(prior.total_rows) : null;
	const currentTotal = integerString(totalRows);
	const afterFid =
		prior &&
		prior.directions === directionsKey &&
		prior.order_count === orderCount &&
		prior.order_fid_bounds === orderFidBounds &&
		priorMax !== null &&
		currentMax !== null &&
		priorTotal !== null &&
		currentTotal !== null &&
		currentTotal >= priorTotal &&
		currentMax > priorMax
			? prior.max_fid
			: null;

	// Read owned orders on this ledger carrying a Kingdee FInterID using Fuselage's batched reader.
	const ownedByDirection = new Map<'sales' | 'purchasing', Map<string, Id<'orders'>>>();
	yield* ctx.query(
		{
			orders: {
				where: {
					ledger: { eq: instance },
					direction: { in: [...directions] },
					kingdee_fid: { is_null: false }
				},
				fields: ['direction', 'kingdee_fid'],
				order_by: { id: 'asc' },
				limit: 1000
			}
		},
		function* (batch) {
			for (const row of batch) {
				if (!row.kingdee_fid) continue;
				const bucket = ownedByDirection.get(row.direction) ?? new Map<string, Id<'orders'>>();
				if (!bucket.has(row.kingdee_fid)) bucket.set(row.kingdee_fid, row.id);
				ownedByDirection.set(row.direction, bucket);
			}
		}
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

	for (const direction of directions) {
		const byFid = ownedByDirection.get(direction);
		if (!byFid || byFid.size === 0) continue;
		const rows: readonly SqlRow[] = yield* selectByIds(
			ctx,
			amendmentsProjection(bills[direction], afterFid),
			[...byFid.keys()]
		);
		yield* checked(() => {
			for (const row of rows) {
				const alterId = exactId(row, 'alter_id');
				const orderFid = exactId(row, 'order_fid');
				const orderId = byFid.get(orderFid);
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
	}

	return { rows: out, cursor: nextCursor, more: false };
});
