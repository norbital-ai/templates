import { Effect } from 'effect';
import type { InstanceId, Json, SyncCtx } from '@norbital-ai/fuselage';
import { columns, SourceRowInvalid, type DatabaseContext, type SourcePage } from './polling.js';
import { sourceKeys, type SourceProjection } from './sql.js';

const PAGE = 999;
type PreservedModel =
	| 'parties'
	| 'products'
	| 'warehouses'
	| 'settlements'
	| 'packagings'
	| 'source_sales_lines'
	| 'purchase receipts'
	| 'purchase invoices';
type Context = DatabaseContext & Pick<SyncCtx<'kingdee'>, 'query'>;
/** A source key of several columns, as the projection composes it (`keyParts` in `sql.ts`). */
const composedKey = (parts: readonly string[]) =>
	parts
		.map((part) =>
			`V${[...new TextEncoder().encode(part)].map((byte) => `${byte.toString(16).padStart(2, '0')}00`).join('')}`.toUpperCase()
		)
		.join(':');
/** The Kingdee key of a line kept here: the invoice line's own, or a purchase line's document and entry. */
export const lineKey = (external_code: string) =>
	external_code.startsWith('invoice-only:')
		? external_code.slice('invoice-only:'.length)
		: composedKey(external_code.split(':').slice(1));
/** Which of `keys` Kingdee still holds. */
const presentKeys = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	projection: SourceProjection,
	keys: readonly string[],
	account?: string
) {
	const found = keys.length === 0 ? [] : yield* sourceKeys(ctx, projection, keys, account);
	return yield* Effect.try({
		try: () => {
			const requested = new Set(keys);
			const present = new Set<string>();
			for (const row of found) {
				const key = columns(row).text('__key');
				if (!requested.has(key) || present.has(key))
					throw new SourceRowInvalid({
						column: '__key',
						reason: 'The source existence check returned an unexpected or duplicate key'
					});
				present.add(key);
			}
			return present;
		},
		catch: (cause) =>
			cause instanceof SourceRowInvalid
				? cause
				: new SourceRowInvalid({ column: '$row', reason: String(cause) })
	});
});
/**
 * The lines kept here of the documents a page read, `lines`, that Kingdee no longer holds. It stamps a document and not
 * the line taken off it, so no window shows one leave.
 */
export const removedLines = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	projection: SourceProjection,
	account: string,
	lines: readonly string[]
) {
	const gone: string[] = [];
	for (let at = 0; at < lines.length; at += PAGE) {
		const codes = lines.slice(at, at + PAGE);
		const present = yield* presentKeys(ctx, projection, codes.map(lineKey), account);
		gone.push(...codes.filter((code) => !present.has(lineKey(code))));
	}
	return gone.map((external_code) => ({
		$id: lineKey(external_code),
		external_code,
		active: false as const
	}));
});
/** `page` without the rows an approval holds here (`held`): nobody writes those, so it is read again until it decides. */
export const withoutHeld = <R extends object>(
	page: SourcePage<R>,
	cursor: Json | null,
	held: ReadonlySet<string>
): SourcePage<R> => {
	const rows = page.rows.filter((row) => !held.has(row.$id));
	return cursor === null || rows.length === page.rows.length
		? page
		: { ...page, rows, cursor, more: false };
};

/** A completed source listing verifies absence again before retaining a local master as inactive. */
export const preserveSource = ({
	model,
	instance,
	projection,
	ctx,
	account
}: {
	readonly model: PreservedModel;
	readonly instance: InstanceId<'kingdee'>;
	readonly projection: SourceProjection;
	readonly ctx: Context;
	readonly account?: string;
}) =>
	Effect.fnUntraced(function* (after: string) {
		const page = {
			where: { source: { eq: instance }, external_code: { gt: after } },
			fields: ['external_code', 'active'],
			order_by: 'external_code',
			limit: PAGE
		} as const;
		const local =
			model === 'parties'
				? (yield* ctx.query({ parties: page })).parties
				: model === 'products'
					? (yield* ctx.query({ products: page })).products
					: model === 'warehouses'
						? (yield* ctx.query({ warehouses: page })).warehouses
						: model === 'settlements'
							? (yield* ctx.query({ settlements: page })).settlements
							: model === 'packagings'
								? (yield* ctx.query({ packagings: page })).packagings
								: model !== 'source_sales_lines'
									? (yield* ctx.query({
											source_purchase_lines: {
												...page,
												where: {
													...page.where,
													kind: { eq: model === 'purchase receipts' ? 'receipt' : 'invoice' },
													active: { eq: true }
												}
											}
										})).source_purchase_lines
									: (yield* ctx.query({
											source_sales_lines: {
												...page,
												where: {
													...page.where,
													kind: { eq: 'invoice_only' },
													order: { is_null: true },
													active: { eq: true }
												}
											}
										})).source_sales_lines;
		const remoteKey = (external: string) =>
			model === 'source_sales_lines' ||
			model === 'purchase receipts' ||
			model === 'purchase invoices'
				? lineKey(external)
				: external;
		const keys = local.rows.map((row) => remoteKey(row.external_code));
		const present = yield* presentKeys(ctx, projection, keys, account);
		return {
			// The key also lets the engine adopt a retained local row whose id map was not populated yet.
			rows: local.rows
				.filter((row) => row.active && !present.has(remoteKey(row.external_code)))
				.map((row) => ({
					$id: remoteKey(row.external_code),
					external_code: row.external_code,
					active: false as const
				})),
			after: local.rows.at(-1)?.external_code ?? after,
			more: local.rows.length === PAGE
		};
	});
