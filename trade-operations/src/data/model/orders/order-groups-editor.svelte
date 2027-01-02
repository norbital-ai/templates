<script lang="ts" module>
	import type { Id, PlainDate } from '@norbital-ai/fuselage';
	import type { Value } from '@norbital-ai/ui';
	import type { ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import type { ReservationKind } from '../../../lib/cover.js';
	import type { Delivery } from '../../../service/projection/+service.js';
	import type { ProjectedStock } from '../../../service/stock_availability/+service.js';

	/** Reservation status, live fulfillment projection, and actions for one saved sales order line. */
	export type LineReservationInfo = {
		readonly product: ProjectedStock;
		readonly delivery: Delivery;
		readonly actions: readonly ReservationKind[];
		readonly reservable: ScaledDecimal;
		readonly stockFresh: boolean;
		readonly warehouseName: string;
	};

	/** Live available & reserved inventory for the currently selected warehouse during Sales Order creation. */
	export type CreateWarehouseStock = {
		readonly warehouseSelected: boolean;
		readonly fresh: boolean;
		readonly products: ReadonlyMap<
			Id<'products'>,
			{
				readonly available: ScaledDecimal;
				readonly reserved: ScaledDecimal;
				readonly unit: string | null;
			}
		>;
	};

	type DraftGroup = {
		readonly id: Id<'order_groups'>;
		sequence: number;
		estimated_delivery_date: PlainDate;
	};

	type DraftLine = {
		readonly key: string;
		groupId: Id<'order_groups'>;
		product: Id<'products'> | null;
		quantity: string;
		reserved: string;
		reservedManual: boolean;
		unit_price: string;
		discount_pct: string;
		tax_rate: string;
		packaging: Id<'packagings'> | null;
		purchase_order: Id<'orders'> | null;
		purchase_order_line: Id<'order_lines'> | null;
		purchase_order_no: string;
		purchase_links: readonly PurchaseOrderLinkDraft[];
	};

	/** What the order's form works out for a line: its pricing floor, distance from it, total, and stock posted or open. */
	export type LineFigure = 'floor' | 'delta' | 'total' | 'posted' | 'open';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ModelPageContext } from '@norbital-ai/fuselage/page';
	import { id_of, new_id, PlainDate as PlainDateCodec } from '@norbital-ai/fuselage';
	import {
		DECIMAL_ZERO,
		addDecimal,
		cmpDecimal,
		minDecimal,
		parseDecimal,
		subDecimal
	} from '@norbital-ai/fuselage/pure';
	import { BigDecimal, Effect, Result, Schema } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Changed,
		Checkbox,
		Combobox,
		Editor,
		EmptyState,
		Icon,
		Input,
		Label,
		NestedTable,
		Picker,
		Show,
		Tooltip,
		format,
		use_held_changes,
		type FormState,
		type NestedTableColumn,
		type Row
	} from '@norbital-ai/ui';
	import { disclosure_slide, watch } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { shownText, shownUnit } from '../../../lib/cover.js';
	import CoverAnswer from '../../../lib/ui/cover-answer.svelte';
	import { openOf, type OrderNow } from '../../../service/order_impact/+service.js';
	import {
		listedProducts,
		productRulesOf,
		type ListedProduct,
		type ProductMark
	} from '../../../service/product_rules/+service.js';
	import {
		productList,
		productListReads,
		productMarks
	} from '../../../service/product_rules/io.js';
	import { purchaseOrderOf, purchaseOrdersNamed } from '../../../lib/purchase-orders.js';
	import {
		formatKingdeePurchaseLinks,
		purchaseOrderRef,
		resolvePurchaseLinkInfo,
		splitKingdeePurchaseRefs
	} from '../../../service/purchase_link/+service.js';
	import PurchaseOrderLinkPicker, {
		type PurchaseOrderLinkDraft
	} from './purchase-order-link-picker.svelte';
	import { tonnesOf } from '../../../service/reservation/+service.js';
	import {
		displayUnit,
		formatQty,
		isKgUnit,
		plainDecimal,
		priceToDisplay,
		qtyToDisplay,
		toBaseQty
	} from '../../../service/quantities/+service.js';
	import LineLink from '../../../lib/ui/line-link.svelte';
	import ProductPicker from '../products/product-picker.svelte';
	import UnitPriceInput from '../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../lib/ui/unit-quantity-input.svelte';
	import { batchMovedTo } from '../../../service/order_fulfillment/+service.js';

	let {
		ctx,
		form,
		mode,
		order_id,
		commercial,
		changeable,
		can_delete_line,
		figure,
		floors,
		stock,
		line_count,
		reservation_of,
		create_stock,
		on_reserve,
		on_written,
		on_sells,
		on_latest_date
	}: {
		ctx: ModelPageContext<'orders'>;
		form: FormState;
		mode: 'create' | 'edit' | 'view';
		order_id: Id<'orders'> | null;
		commercial: boolean;
		/** Not archived, and not ended in Kingdee. */
		changeable: boolean;
		can_delete_line: (line: Row) => boolean;
		figure: Snippet<[Row, LineFigure]>;
		/** The reader sees the pricing floors. */
		floors: boolean;
		/** The order is with Kingdee, which posts stock against its lines. */
		stock: boolean;
		/** How many lines the order says it has, for the place they take while they are read. */
		line_count: number;
		/** Reservation state and actions for a saved sales line, when viewing/editing an active sales order. */
		reservation_of?: ((lineId: Id<'order_lines'>) => LineReservationInfo | null) | undefined;
		/** Warehouse stock availability for Reserve-on-Create mode. */
		create_stock?: CreateWarehouseStock | null | undefined;
		on_reserve?:
			((product: ProjectedStock, kind: ReservationKind, delivery: Delivery) => void) | undefined;
		/** The sales order as this form would leave it; `null` while nothing is being written. */
		on_written: (written: OrderNow['written']) => void;
		/** What that order sells in all, in tonnes, shipped or not; `null` while nothing is being written. */
		on_sells: (tonnes: ScaledDecimal | null) => void;
		on_latest_date: (date: PlainDate | null) => void;
	} = $props();

	const day = ctx.clock('day');
	const held = use_held_changes();
	const access = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders',
				'$approval'
			],
			logistics: ['logistics']
		})
	);
	const isSales = $derived(form.get('direction') !== 'purchasing');
	const currency = $derived(
		typeof form.get('currency') === 'string' && form.get('currency') !== ''
			? String(form.get('currency'))
			: undefined
	);
	// ── Saved order reads (Edit / View modes) ──
	const storedGroupsRead = $derived(
		order_id
			? ctx.query.order_groups({
					name: 'logistics',
					omit: ['order'],
					where: { order: { eq: order_id } },
					order_by: [{ estimated_delivery_date: 'asc' }, { sequence: 'asc' }],
					limit: 200
				})
			: null
	);
	const linesOf = { order_by: { created_at: 'asc' }, limit: 1000 } as const;
	const pricedLinesRead = $derived(
		order_id && commercial && access.kind === 'commercial'
			? access.ctx.query.order_lines({
					name: 'default',
					omit: ['order'],
					where: { order: { eq: order_id } },
					...linesOf
				})
			: null
	);
	const plainLinesRead = $derived(
		order_id && !commercial
			? ctx.query.order_lines({ name: 'unpriced', where: { order: { eq: order_id } }, ...linesOf })
			: null
	);
	const storedLinesRead = $derived(pricedLinesRead ?? plainLinesRead);

	const reading = $derived(
		[storedGroupsRead, storedLinesRead].some(
			(read) => read !== null && read.current === undefined && read.error === undefined
		)
	);
	const savedGroups = $derived(storedGroupsRead?.current?.rows ?? []);
	const plainExtras: {
		readonly total: string | null;
		readonly currency: string | null;
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
	} = {
		total: null,
		currency: null,
		purchase_order: null,
		purchase_order_line: null
	};
	const linkedPoByLineId = $derived(
		new Map(
			(pricedLinesRead?.current?.rows ?? []).map((line) => [
				line.id,
				{
					po: line.purchase_order,
					poLine: line.purchase_order_line,
					links: line.purchase_links
				}
			])
		)
	);
	const savedLines = $derived(
		pricedLinesRead?.current
			? pricedLinesRead.current.rows.flatMap((line) => {
					if (!line.product) return [];
					const {
						product,
						group,
						purchase_order,
						purchase_order_line,
						purchase_links: _,
						...rest
					} = line;
					return [
						{
							...rest,
							product: product.id,
							group: group?.id ?? null,
							purchase_order: purchase_order?.id ?? null,
							purchase_order_line: purchase_order_line?.id ?? null
						}
					];
				})
			: (plainLinesRead?.current?.rows ?? []).map((line) => ({
					...line,
					...plainExtras
				}))
	);
	const canReadPurchaseOrders = $derived(
		commercial && isSales && ctx.with({ query: { source_purchase_orders: 'row' } }) !== null
	);
	const purchaseLinkOf = (line: SavedLine) => {
		const linked = linkedPoByLineId.get(line.id);
		return resolvePurchaseLinkInfo({
			product: line.product,
			purchase_order_no: line.purchase_order_no,
			purchase_order: linked?.po ?? null,
			purchase_order_line: linked?.poLine ?? null,
			purchase_links: linked?.links ?? null
		});
	};
	const savedLinksOf = (line: SavedLine): readonly PurchaseOrderLinkDraft[] => {
		const linked = linkedPoByLineId.get(line.id);
		if (linked?.links && linked.links.length > 0) {
			return linked.links.map((entry) => ({
				id: entry.id,
				purchase_order: entry.purchase_order?.id ?? null,
				purchase_order_line: entry.purchase_order_line?.id ?? null,
				external_po_no: entry.external_po_no ?? null,
				allocated_qty: entry.allocated_qty ?? '',
				label: entry.purchase_order
					? purchaseOrderRef(entry.purchase_order)
					: (entry.external_po_no ?? '')
			}));
		}
		if (line.purchase_order !== null && linked?.po) {
			return [
				{
					purchase_order: line.purchase_order,
					purchase_order_line: line.purchase_order_line,
					external_po_no: null,
					allocated_qty: '',
					label: purchaseOrderRef(linked.po)
				}
			];
		}
		return splitKingdeePurchaseRefs(line.purchase_order_no).map((token) => ({
			purchase_order: null,
			purchase_order_line: null,
			external_po_no: token,
			allocated_qty: '',
			label: token
		}));
	};
	const purchases = $derived(
		purchaseOrdersNamed(
			ctx,
			savedLines.map((line) => line.purchase_order_no)
		)
	);

	// ── Batches and lines being typed: a new order's, or the ones an edit adds. Nothing is written before the form's Save ──
	const firstBatch = (): DraftGroup => ({
		id: new_id('order_groups'),
		sequence: 1,
		estimated_delivery_date: day.today
	});
	const blankLine = (groupId: Id<'order_groups'>): DraftLine => ({
		key: crypto.randomUUID(),
		groupId,
		product: null,
		quantity: '',
		reserved: '',
		reservedManual: false,
		unit_price: '',
		discount_pct: '0',
		tax_rate: '',
		packaging: null,
		purchase_order: null,
		purchase_order_line: null,
		purchase_order_no: '',
		purchase_links: []
	});
	let draftGroups = $state<DraftGroup[]>(mode === 'create' ? [firstBatch()] : []);
	let draftLines = $state<DraftLine[]>([]);
	let reserveOnCreate = $state(false);
	let expandedIds = $state<Record<string, boolean>>({});
	let draftUnits = $state<Record<string, string | null>>({});
	let duplicateDateError = $state<string | null>(null);
	/** Save was refused for a batch with nothing in it: each such batch says so. */
	let emptyShown = $state(false);

	const canReserveOnCreate = $derived(
		mode === 'create' && isSales && Boolean(create_stock?.warehouseSelected && create_stock?.fresh)
	);
	const reserveCreateActive = $derived(canReserveOnCreate && reserveOnCreate);
	const availableLabelsByProduct = $derived.by((): ReadonlyMap<Id<'products'>, string> | null => {
		if (mode !== 'create' || !isSales || !create_stock?.warehouseSelected) return null;
		const map = new Map<Id<'products'>, string>();
		for (const [productId, entry] of create_stock.products) {
			const hasAvail = cmpDecimal(entry.available, DECIMAL_ZERO) > 0;
			const hasRes = cmpDecimal(entry.reserved, DECIMAL_ZERO) > 0;
			if (reserveCreateActive && !hasAvail) continue;
			if (!hasAvail && !hasRes) continue;
			const availText = shownText(ctx, hasAvail ? entry.available : DECIMAL_ZERO, entry.unit);
			const resText = shownText(ctx, entry.reserved, entry.unit);
			const unitLabel = shownUnit(ctx, entry.unit);
			if (availText === null) continue;
			map.set(
				productId,
				hasRes && resText !== null
					? ctx.t('orders.create.warehouse_stock_hint', {
							available: availText,
							reserved: resText,
							unit: unitLabel
						})
					: ctx.t('orders.create.reserve_available_hint', {
							available: availText,
							unit: unitLabel
						})
			);
		}
		return map;
	});
	const reservableProductCount = $derived.by(() => {
		if (!create_stock?.warehouseSelected) return 0;
		let count = 0;
		for (const entry of create_stock.products.values()) {
			if (cmpDecimal(entry.available, DECIMAL_ZERO) > 0) count += 1;
		}
		return count;
	});
	const maxReserveForDraft = (line: DraftLine): ScaledDecimal => {
		if (!reserveCreateActive || !create_stock || !line.product) return DECIMAL_ZERO;
		const entry = create_stock.products.get(line.product);
		if (!entry) return DECIMAL_ZERO;
		const lineUnit = draftUnit(line) ?? entry.unit;
		let siblingClaimed: ScaledDecimal = DECIMAL_ZERO;
		for (const other of draftLines) {
			if (other.key === line.key || other.product !== line.product) continue;
			const otherReserved = parseDecimal(other.reserved.trim());
			if (!otherReserved || cmpDecimal(otherReserved, DECIMAL_ZERO) <= 0) continue;
			const otherUnit = draftUnit(other) ?? entry.unit;
			const inEntryUnit =
				otherUnit && entry.unit ? toBaseQty(otherReserved, otherUnit, entry.unit) : otherReserved;
			if (inEntryUnit) siblingClaimed = addDecimal(siblingClaimed, inEntryUnit);
		}
		const remainingInEntryUnit = subDecimal(entry.available, siblingClaimed);
		if (cmpDecimal(remainingInEntryUnit, DECIMAL_ZERO) <= 0) return DECIMAL_ZERO;
		const availInLineUnit =
			lineUnit && entry.unit
				? toBaseQty(remainingInEntryUnit, entry.unit, lineUnit)
				: remainingInEntryUnit;
		if (!availInLineUnit || cmpDecimal(availInLineUnit, DECIMAL_ZERO) <= 0) return DECIMAL_ZERO;
		const qty = parseDecimal(line.quantity.trim());
		if (!qty || cmpDecimal(qty, DECIMAL_ZERO) <= 0) return availInLineUnit;
		return minDecimal(qty, availInLineUnit);
	};
	const syncAutoReserved = (line: DraftLine) => {
		if (!reserveCreateActive || line.reservedManual) return;
		if (!line.product || line.quantity.trim() === '') {
			line.reserved = '';
			return;
		}
		const max = maxReserveForDraft(line);
		line.reserved = cmpDecimal(max, DECIMAL_ZERO) > 0 ? formatQty(max, 3) : '0';
	};
	watch(
		() => form.id<'warehouses'>('warehouse'),
		(next, prev) => {
			if (next === prev) return;
			if (!next) reserveOnCreate = false;
			for (const line of draftLines) {
				line.reservedManual = false;
				line.reserved = '';
			}
			if (next) {
				for (const line of draftLines) syncAutoReserved(line);
			}
		},
		{ lazy: true }
	);

	// Entering a new order starts with one batch; a created order's batches and lines are stored, not typed, from then on.
	watch(
		() => mode,
		(next, was) => {
			if (next === was || (next !== 'create' && was !== 'create')) return;
			draftGroups = next === 'create' ? [firstBatch()] : [];
			draftLines = [];
			reserveOnCreate = false;
			expandedIds = {};
			duplicateDateError = null;
			emptyShown = false;
		},
		{ lazy: true }
	);

	// ── Edit mode: what the form's own Save will change on the stored batches and lines ──
	type SavedLine = (typeof savedLines)[number];
	type LineField =
		| 'group'
		| 'quantity'
		| 'unit_price'
		| 'discount_pct'
		| 'tax_rate'
		| 'packaging'
		| 'purchase_order'
		| 'purchase_order_line'
		| 'purchase_order_no';
	type LineDraft = {
		/** The line as it stood when it was first changed here. */
		readonly from: Row;
		readonly set: { readonly [F in LineField]?: Value };
		readonly removed: boolean;
	};
	const isProduct = Schema.is(id_of('products'));
	const isPackaging = Schema.is(id_of('packagings'));
	const isOrderId = Schema.is(id_of('orders'));
	const isOrderLineId = Schema.is(id_of('order_lines'));
	const required: readonly LineField[] = ['quantity', 'unit_price'];
	let lineDrafts = $state.raw<Readonly<Record<string, LineDraft>>>({});
	let purchaseLinksDrafts = $state.raw<Readonly<Record<string, readonly PurchaseOrderLinkDraft[]>>>(
		{}
	);
	let dateDrafts = $state.raw<
		Readonly<Record<string, { readonly from: Row; readonly date: PlainDate }>>
	>({});
	let arrivedDrafts = $state.raw<
		Readonly<Record<string, { readonly from: Row; readonly arrived: PlainDate | null }>>
	>({});
	let removedGroups = $state.raw<readonly string[]>([]);
	const editing = $derived(mode === 'edit');
	const lineInput = $derived(editing ? form.spec.children?.['lines'] : undefined);
	const groupInput = $derived(editing ? form.spec.children?.['groups'] : undefined);
	const canEditLine = (field: LineField) =>
		changeable && lineInput?.update?.columns.includes(field) === true;
	/** A cell as typed text: blank for none. */
	const text = (value: Value | undefined) =>
		value === null || value === undefined ? '' : String(value);
	const same = (a: Value | undefined, b: Value | undefined) => text(a) === text(b);
	/** A stored line as the save will leave it; what its save prices is unknown until then. */
	const shownLine = (line: SavedLine): Row => {
		const draft = lineDrafts[line.id];
		return draft && Object.keys(draft.set).length > 0
			? { ...line, ...draft.set, total: null }
			: { ...line };
	};
	const groupOf = (line: SavedLine) => shownLine(line)['group'] ?? null;
	const dateOf = (group: (typeof savedGroups)[number]) =>
		dateDrafts[group.id]?.date ?? group.estimated_delivery_date;
	const arrivedOf = (group: (typeof savedGroups)[number]): PlainDate | null =>
		group.id in arrivedDrafts
			? (arrivedDrafts[group.id]?.arrived ?? null)
			: (group.arrived_on ?? null);
	const incomplete = (line: SavedLine, field: LineField) => {
		const set = lineDrafts[line.id]?.set;
		return (
			set !== undefined &&
			required.includes(field) &&
			field in set &&
			same(set[field] ?? null, null)
		);
	};
	function editLine(line: SavedLine, field: LineField, next: Value) {
		const draft: LineDraft = lineDrafts[line.id] ?? {
			from: { ...line },
			set: {},
			removed: false
		};
		const set = { ...draft.set, [field]: next === '' ? null : next };
		if (same(next, draft.from[field])) delete set[field];
		lineDrafts = {
			...lineDrafts,
			[line.id]: { ...draft, set }
		};
	}
	const removeLine = (line: SavedLine) => {
		lineDrafts = { ...lineDrafts, [line.id]: { from: { ...line }, set: {}, removed: true } };
	};
	/**
	 * The revision a changed record is saved against: the newest one while nobody else touched what is changed here, else
	 * the one first changed, which the save then refuses as out of date.
	 */
	const revisionFor = (
		live: Row & { readonly revision: number },
		from: Row,
		fields: readonly string[]
	) =>
		fields.every((field) => same(live[field], from[field])) || typeof from['revision'] !== 'number'
			? live.revision
			: from['revision'];
	type LineOperation = Parameters<FormState['queue_children']>[1][number];
	/** Where a line goes: a stored batch by its id, one this save adds by its number. */
	const placed = (groupId: Value) => {
		const added = draftGroups.find((g) => g.id === groupId);
		return added ? { batch_sequence: added.sequence } : { group: groupId };
	};
	const linkPayload = (entry: PurchaseOrderLinkDraft) => ({
		...(entry.purchase_order ? { purchase_order: entry.purchase_order } : {}),
		...(entry.purchase_order_line ? { purchase_order_line: entry.purchase_order_line } : {}),
		...(entry.purchase_order === null
			? { external_po_no: entry.external_po_no?.trim() || entry.label.trim() }
			: {}),
		...(entry.allocated_qty.trim() !== '' ? { allocated_qty: entry.allocated_qty.trim() } : {})
	});
	const editLinePurchaseLinks = (line: SavedLine, next: readonly PurchaseOrderLinkDraft[]) => {
		purchaseLinksDrafts = { ...purchaseLinksDrafts, [line.id]: next };
		const primary = next.find((entry) => entry.purchase_order !== null) ?? null;
		const formattedNo =
			formatKingdeePurchaseLinks(next.map((entry) => ({ external_po_no: entry.label }))) ?? '';
		if (canEditLine('purchase_order')) {
			editLine(line, 'purchase_order', primary?.purchase_order ?? null);
		}
		if (canEditLine('purchase_order_line')) {
			editLine(line, 'purchase_order_line', primary?.purchase_order_line ?? null);
		}
		editLine(line, 'purchase_order_no', formattedNo);
	};
	const buildPurchaseLinksUpdate = (
		line: SavedLine,
		next: readonly PurchaseOrderLinkDraft[]
	): { readonly [action: string]: Value } | null => {
		const existing = linkedPoByLineId.get(line.id)?.links ?? [];
		const keptIds = new Set(next.flatMap((entry) => (entry.id ? [entry.id] : [])));
		const deletes = existing
			.filter((entry) => !keptIds.has(entry.id))
			.map((entry) => ({ id: entry.id, revision: entry.revision }));
		const creates = next.filter((entry) => entry.id === undefined).map(linkPayload);
		const updates = next.flatMap((entry) => {
			if (entry.id === undefined) return [];
			const prev = existing.find((row) => row.id === entry.id);
			if (!prev) return [];
			const nextQty = entry.allocated_qty.trim() || null;
			if ((prev.allocated_qty ?? null) === nextQty) return [];
			return [{ id: prev.id, revision: prev.revision, set: { allocated_qty: nextQty } }];
		});
		if (deletes.length === 0 && creates.length === 0 && updates.length === 0) return null;
		return {
			...(creates.length > 0 ? { create: creates } : {}),
			...(updates.length > 0 ? { update: updates } : {}),
			...(deletes.length > 0 ? { delete: deletes } : {})
		};
	};
	const lineOperations = $derived<readonly LineOperation[]>([
		...savedLines.flatMap((line): LineOperation[] => {
			const draft = lineDrafts[line.id];
			const linksDraft = purchaseLinksDrafts[line.id];
			if (!draft && linksDraft === undefined) return [];
			if (draft?.removed) return [{ action: 'delete', id: line.id, revision: line.revision }];
			const rawSet = draft?.set ?? {};
			const fields = Object.keys(rawSet);
			const { group, ...set } = rawSet;
			const nestedLinks =
				isSales && linksDraft !== undefined ? buildPurchaseLinksUpdate(line, linksDraft) : null;
			return fields.length === 0 && nestedLinks === null
				? []
				: [
						{
							action: 'update',
							id: line.id,
							revision: draft ? revisionFor({ ...line }, draft.from, fields) : line.revision,
							set: {
								...set,
								...('group' in rawSet ? placed(group ?? null) : {}),
								...(nestedLinks !== null ? { purchase_links: nestedLinks } : {})
							}
						}
					];
		}),
		...draftLines.map((line) => ({
			action: 'create' as const,
			values: { ...placed(line.groupId), ...lineValues(line) }
		}))
	]);
	const groupOperations = $derived<readonly LineOperation[]>([
		...savedGroups.flatMap((group): LineOperation[] => {
			if (removedGroups.includes(group.id))
				return [{ action: 'delete', id: group.id, revision: group.revision }];
			const dateDraft = dateDrafts[group.id];
			const arrivedDraft = arrivedDrafts[group.id];
			const dateChanged = Boolean(dateDraft && dateDraft.date !== group.estimated_delivery_date);
			const arrivedChanged = Boolean(
				arrivedDraft && arrivedDraft.arrived !== (group.arrived_on ?? null)
			);
			if (!dateChanged && !arrivedChanged) return [];
			const changedFields: string[] = [
				...(dateChanged ? ['estimated_delivery_date'] : []),
				...(arrivedChanged ? ['arrived_on'] : [])
			];
			const from = dateDraft?.from ?? arrivedDraft?.from ?? { ...group };
			return [
				{
					action: 'update',
					id: group.id,
					revision: revisionFor({ ...group }, from, changedFields),
					set: {
						...(dateChanged && dateDraft ? { estimated_delivery_date: dateDraft.date } : {}),
						...(arrivedChanged && arrivedDraft ? { arrived_on: arrivedDraft.arrived } : {})
					}
				}
			];
		}),
		...draftGroups.map((group) => ({
			action: 'create' as const,
			values: {
				sequence: group.sequence,
				estimated_delivery_date: group.estimated_delivery_date
			}
		}))
	]);
	const batchOf = (values: { readonly [field: string]: Value }): Id<'order_groups'> | null =>
		savedGroups.find((g) => g.id === values['group'])?.id ??
		draftGroups.find((g) => g.sequence === values['batch_sequence'])?.id ??
		null;
	/** A draft the form restored brings back what it had queued for the batches and lines. */
	function restoreDrafts() {
		for (const operation of form.children['groups'] ?? []) {
			if (operation.action === 'delete') {
				removedGroups = [...removedGroups, operation.id];
				continue;
			}
			if (operation.action === 'create') {
				const { values } = operation;
				const date = PlainDateCodec.parse(text(values['estimated_delivery_date']));
				if (date && typeof values['sequence'] === 'number')
					draftGroups.push({
						id: new_id('order_groups'),
						sequence: values['sequence'],
						estimated_delivery_date: date
					});
				continue;
			}
			if (operation.action !== 'update') continue;
			const group = savedGroups.find((g) => g.id === operation.id);
			const date = PlainDateCodec.parse(text(operation.set['estimated_delivery_date']));
			if (group && date)
				dateDrafts = {
					...dateDrafts,
					[group.id]: { from: { ...group, revision: operation.revision }, date }
				};
			if (group && 'arrived_on' in operation.set) {
				const rawArr = operation.set['arrived_on'];
				const arrived =
					rawArr === null || rawArr === '' ? null : (PlainDateCodec.parse(text(rawArr)) ?? null);
				arrivedDrafts = {
					...arrivedDrafts,
					[group.id]: { from: { ...group, revision: operation.revision }, arrived }
				};
			}
		}
		// a new order always has a batch: lines that name none of those given go in the first
		if (mode === 'create' && draftGroups.length === 0) draftGroups.push(firstBatch());
		for (const operation of form.children['lines'] ?? []) {
			if (operation.action === 'create') {
				const { values } = operation;
				const groupId = batchOf(values) ?? (mode === 'create' ? draftGroups[0]?.id : undefined);
				if (!groupId) continue;
				const reservedText = text(values['reserved']);
				if (mode === 'create' && reservedText !== '') reserveOnCreate = true;
				const restoredPo = isOrderId(values['purchase_order']) ? values['purchase_order'] : null;
				const restoredPoLine = isOrderLineId(values['purchase_order_line'])
					? values['purchase_order_line']
					: null;
				const restoredPoNo = text(values['purchase_order_no']);
				const restoredLinks: PurchaseOrderLinkDraft[] =
					restoredPo !== null
						? [
								{
									purchase_order: restoredPo,
									purchase_order_line: restoredPoLine,
									external_po_no: null,
									allocated_qty: '',
									label: restoredPoNo || restoredPo
								}
							]
						: splitKingdeePurchaseRefs(restoredPoNo).map((token) => ({
								purchase_order: null,
								purchase_order_line: null,
								external_po_no: token,
								allocated_qty: '',
								label: token
							}));
				draftLines.push({
					...blankLine(groupId),
					product: isProduct(values['product']) ? values['product'] : null,
					quantity: text(values['quantity']),
					reserved: reservedText,
					reservedManual: reservedText !== '',
					unit_price: text(values['unit_price']),
					discount_pct: text(values['discount_pct']),
					tax_rate: text(values['tax_rate']),
					packaging: isPackaging(values['packaging']) ? values['packaging'] : null,
					purchase_order: restoredPo,
					purchase_order_line: restoredPoLine,
					purchase_order_no: restoredPoNo,
					purchase_links: restoredLinks
				});
				continue;
			}
			const line = savedLines.find((l) => l.id === operation.id);
			if (!line) continue;
			const set = operation.action === 'update' ? operation.set : {};
			const { batch_sequence: _, ...kept } = set;
			const moved = 'batch_sequence' in set || 'group' in set ? { group: batchOf(set) } : {};
			lineDrafts = {
				...lineDrafts,
				[line.id]: {
					from: { ...line, revision: operation.revision },
					set: { ...kept, ...moved },
					removed: operation.action === 'delete'
				}
			};
		}
	}
	/**
	 * What the batches and lines write as the form opened them. Writing that again is no edit of the person's: a write
	 * Norbius proposes stays as proposed until someone changes a batch or a line.
	 */
	let asOpened = '';
	type Operations = Parameters<FormState['queue_children']>[1];
	const queue = (relation: 'groups' | 'lines', operations: Operations, written: string) =>
		written === asOpened
			? form.open_children(relation, operations)
			: form.queue_children(relation, operations);
	/** Starts the batches and lines on what the form holds for them: a draft it restored, or a proposed write. */
	function reopen() {
		if (mode === 'create') {
			draftGroups = [];
			draftLines = [];
		}
		restoreDrafts();
		asOpened = JSON.stringify(
			mode === 'create' ? draftWrites : { lines: lineOperations, groups: groupOperations }
		);
	}
	const draftReserveInvalid = (line: DraftLine): boolean => {
		if (!reserveCreateActive || !line.product) return false;
		const trimmed = line.reserved.trim();
		if (trimmed === '') return false;
		const parsed = parseDecimal(trimmed);
		if (!parsed) return true;
		if (cmpDecimal(parsed, DECIMAL_ZERO) < 0) return true;
		return cmpDecimal(parsed, maxReserveForDraft(line)) > 0;
	};

	let restored = false;
	watch(
		() =>
			editing && storedGroupsRead?.current && storedLinesRead?.current
				? { lines: lineOperations, groups: groupOperations }
				: null,
		(queued) => {
			if (!queued) {
				if (!editing) restored = false;
				return;
			}
			if (!restored) {
				restored = true;
				reopen();
				return;
			}
			const written = JSON.stringify(queued);
			if (lineInput) queue('lines', queued.lines, written);
			if (groupInput) queue('groups', queued.groups, written);
		}
	);
	watch(
		() => form,
		(owner) => {
			const clear = () => {
				lineDrafts = {};
				purchaseLinksDrafts = {};
				dateDrafts = {};
				removedGroups = [];
				duplicateDateError = null;
				emptyShown = false;
				if (mode === 'create') return;
				draftGroups = [];
				draftLines = [];
			};
			const stops = [
				// the form is back on what it opened with, and so are its batches and lines
				owner.on_reset(() => {
					clear();
					if (mode === 'create' || restored) reopen();
				}),
				owner.before_outcome((outcome) => {
					if (outcome.kind === 'committed' || outcome.kind === 'pending_approval') clear();
				}),
				owner.before_submit(() =>
					Effect.sync(() => {
						const blank = emptied();
						emptyShown = blank.length > 0;
						for (const id of blank) expandedIds = { ...expandedIds, [id]: true };
						return (
							blank.length === 0 &&
							!draftLines.some(draftReserveInvalid) &&
							!draftLines.some((line) => line.product === null || line.quantity.trim() === '') &&
							(mode === 'create' ||
								!savedLines.some((line) => required.some((field) => incomplete(line, field))))
						);
					})
				)
			];
			return () => {
				for (const stop of stops) stop();
			};
		}
	);

	// The products a new line may name, and how the workspace's rules list each: read once for all the lines, and only
	// while a line is being added.
	const productReads = $derived(
		draftLines.length > 0 && access.kind === 'commercial' ? productListReads(access.ctx) : null
	);
	type Catalogue = {
		readonly products: readonly ListedProduct[];
		readonly marks: ReadonlyMap<Id<'products'>, ProductMark>;
		readonly status: 'idle' | 'loading' | 'failed';
	};
	const catalogue = $derived.by((): Catalogue => {
		const answer = productReads && productList(productReads);
		if (!answer)
			return {
				products: [],
				marks: new Map(),
				status: Object.values(productReads ?? {}).some(({ error }) => error) ? 'failed' : 'loading'
			};
		const products = listedProducts(answer, day.today);
		const marks = productMarks(products, productRulesOf(answer));
		// a rule that cannot be read folds nothing away and marks nothing: every product stays in the list
		return { products, marks: Result.isSuccess(marks) ? marks.success : new Map(), status: 'idle' };
	});

	// Resolve product units and tax rates for unsaved draft lines in Create mode.
	const draftProductIds = $derived([
		...new Set(draftLines.flatMap((l) => (l.product ? [l.product] : [])))
	]);
	const draftProductsRead = $derived(
		draftProductIds.length > 0 && access.kind === 'commercial'
			? access.ctx.query.products({
					name: 'row',
					where: { id: { in: draftProductIds } },
					limit: draftProductIds.length
				})
			: null
	);
	watch(
		[
			() => draftProductsRead?.current?.rows,
			() => draftLines.map((line) => [line.product, line.tax_rate])
		],
		([rows]) => {
			if (!rows) return;
			draftUnits = Object.fromEntries(rows.map((p) => [p.id, p.unit]));
			// Default tax rate on newly selected products without overwriting user-entered values.
			for (const line of draftLines) {
				if (line.product && line.tax_rate === '') {
					const found = rows.find((p) => p.id === line.product);
					if (found?.tax_rate != null) {
						line.tax_rate = plainDecimal(BigDecimal.fromStringUnsafe(String(found.tax_rate)));
					}
				}
				syncAutoReserved(line);
			}
		}
	);

	const shownGroups = $derived(savedGroups.filter((g) => !removedGroups.includes(g.id)));
	/** Every batch on screen, stored ones first, as a line may be moved between them. */
	const noArrival: PlainDate | null = null;
	const batches = $derived([
		...shownGroups.map((g) => ({ id: g.id, date: dateOf(g), arrived: arrivedOf(g) })),
		...draftGroups.map((g) => ({
			id: g.id,
			date: g.estimated_delivery_date,
			arrived: noArrival
		}))
	]);
	// the head's date follows the latest batch's
	const latestBatchDate = $derived(
		batches
			.map(({ date }) => date)
			.toSorted()
			.at(-1) ?? null
	);
	watch(
		() => latestBatchDate,
		(date) => on_latest_date(date)
	);
	const headDate = $derived(
		PlainDateCodec.parse(text(form.get('estimated_delivery_date'))) ?? null
	);
	// a date typed at the head moves the only batch on screen, so what is shown before Save is what Save will do
	watch(
		() => headDate,
		(date, before) => {
			if (
				date === null ||
				form.derive_state('estimated_delivery_date').status !== 'overridden' ||
				// a stored order may open with a head that never followed its batch: only typing moves it
				(mode !== 'create' && before === undefined)
			)
				return;
			const moved = batchMovedTo(date, batches);
			if (moved === null) return;
			setBatchDate(moved.id, date);
			// the head and the only batch are one date again, so the head goes on following it
			on_latest_date(date);
			form.reattach_derive('estimated_delivery_date');
		}
	);

	const written = $derived.by((): OrderNow['written'] => {
		if ((mode !== 'create' && !editing) || reading) return null;
		const onBatch = (groupId: Value) =>
			batches.find(({ id }) => id === groupId)?.date ??
			PlainDateCodec.parse(String(form.get('estimated_delivery_date') ?? '')) ??
			null;
		return {
			warehouse: form.id<'warehouses'>('warehouse'),
			ordered_on: PlainDateCodec.parse(String(form.get('ordered_on') ?? '')) ?? null,
			lines: [
				...savedLines.flatMap((line) => {
					const now = shownLine(line);
					const open = isRemoved(line)
						? null
						: openOf({
								quantity: String(now['quantity'] ?? ''),
								shipped: line.shipped_quantity,
								closed: line.line_closed
							});
					return open === null
						? []
						: [{ id: line.id, product: line.product, open, date: onBatch(groupOf(line)) }];
				}),
				...draftLines.flatMap(({ product, quantity, reserved, groupId }) => {
					const open = openOf({ quantity });
					const resVal =
						reserveCreateActive && reserved.trim() !== ''
							? parseDecimal(reserved.trim())
							: undefined;
					return product === null || open === null
						? []
						: [
								{
									id: null,
									product,
									open,
									date: onBatch(groupId),
									...(resVal && cmpDecimal(resVal, DECIMAL_ZERO) > 0
										? { reserved: formatQty(resVal, 3) }
										: {})
								}
							];
				})
			]
		};
	});
	watch(
		() => written,
		(next) => on_written(next)
	);
	const sells = $derived(
		!isSales || written === null
			? null
			: tonnesOf([
					...savedLines.flatMap((line) =>
						isRemoved(line)
							? []
							: [{ quantity: text(shownLine(line)['quantity']), unit: line.unit }]
					),
					...draftLines.map((line) => ({ quantity: line.quantity, unit: draftUnit(line) }))
				])
	);
	watch(
		() => sells,
		(next) => on_sells(next)
	);

	/** What a line being typed writes: blanks are left out. */
	function lineValues(line: DraftLine) {
		const resVal =
			reserveCreateActive && line.reserved.trim() !== ''
				? parseDecimal(line.reserved.trim())
				: undefined;
		return {
			...(line.product ? { product: line.product } : {}),
			...(line.quantity.trim() !== '' ? { quantity: line.quantity } : {}),
			...(resVal && cmpDecimal(resVal, DECIMAL_ZERO) > 0 ? { reserved: formatQty(resVal, 3) } : {}),
			...(line.unit_price.trim() !== '' ? { unit_price: line.unit_price } : {}),
			...(line.discount_pct.trim() !== '' ? { discount_pct: line.discount_pct } : {}),
			...(line.tax_rate.trim() !== '' ? { tax_rate: line.tax_rate } : {}),
			...(line.packaging ? { packaging: line.packaging } : {}),
			...(isSales && line.purchase_order ? { purchase_order: line.purchase_order } : {}),
			...(isSales && line.purchase_order_line
				? { purchase_order_line: line.purchase_order_line }
				: {}),
			...(isSales && line.purchase_order_no.trim() !== ''
				? { purchase_order_no: line.purchase_order_no.trim() }
				: {}),
			...(isSales && line.purchase_links.length > 0
				? { purchase_links: line.purchase_links.map(linkPayload) }
				: {})
		};
	}

	const isRemoved = (line: SavedLine) => lineDrafts[line.id]?.removed === true;
	const linesIn = (groupId: string) =>
		savedLines.filter((line) => groupOf(line) === groupId && !isRemoved(line));
	const typedIn = (groupId: string) => draftLines.filter((line) => line.groupId === groupId);
	/** The batches this save would leave with nothing in them: added here, or emptied here. */
	const emptied = () => {
		const bare = (id: string) => linesIn(id).length === 0 && typedIn(id).length === 0;
		return [
			...(mode === 'create' && draftGroups.length < 2 ? [] : draftGroups).filter((g) => bare(g.id)),
			...savedGroups.filter(
				(g) =>
					!removedGroups.includes(g.id) && bare(g.id) && savedLines.some((l) => l.group === g.id)
			)
		].map((g) => g.id);
	};

	// Write sibling nested `groups` + `lines` (linked via transient `batch_sequence`) into `orders.create`
	// so one atomic `orders.create` commits (or routes to a single Manager approval request for Sales Reps).
	const draftWrites = $derived.by(() => {
		const seqByGroupId = new Map<string, number>();
		const groupCreates = draftGroups.map((g, idx) => {
			const seq = idx + 1;
			seqByGroupId.set(g.id, seq);
			return {
				sequence: seq,
				estimated_delivery_date: g.estimated_delivery_date
			};
		});
		// Keep partial draft lines (blank product or quantity) queued so auto-saved create drafts
		// never lose half-typed rows on close/reload; completeness is enforced in `before_submit`.
		const lineCreates = draftLines.map((l) => {
			const seq = seqByGroupId.get(l.groupId);
			return {
				...(seq !== undefined ? { batch_sequence: seq } : {}),
				...lineValues(l)
			};
		});
		return { groups: groupCreates, lines: lineCreates };
	});
	// a new order may open with batches and lines of its own: a draft the form restored, or a write Norbius proposes
	if (mode === 'create') reopen();
	watch(
		() => (mode === 'create' ? draftWrites : null),
		(writes) => {
			if (!writes) return;
			const written = JSON.stringify(writes);
			queue(
				'groups',
				writes.groups.map((values) => ({ action: 'create' as const, values })),
				written
			);
			queue(
				'lines',
				writes.lines.map((values) => ({ action: 'create' as const, values })),
				written
			);
		}
	);

	// ── What the batch controls change: only what is typed here ──
	const nextFreeDate = (): PlainDate => {
		const taken = new Set<string>(batches.map((entry) => entry.date));
		const last = [...batches.map((entry) => entry.date)].sort().at(-1);
		let candidate = last && last >= day.today ? PlainDateCodec.addDays(last, 7) : day.today;
		while (taken.has(candidate)) candidate = PlainDateCodec.addDays(candidate, 1);
		return candidate;
	};

	function addBatch() {
		duplicateDateError = null;
		const added: DraftGroup = {
			id: new_id('order_groups'),
			sequence:
				Math.max(0, ...savedGroups.map((g) => g.sequence), ...draftGroups.map((g) => g.sequence)) +
				1,
			estimated_delivery_date: nextFreeDate()
		};
		draftGroups = [...draftGroups, added];
		expandedIds = { ...expandedIds, [added.id]: true };
	}

	/** An added batch goes with the lines typed into it; a stored line moved there stays where it was. */
	function removeDraftBatch(groupId: Id<'order_groups'>) {
		draftLines = draftLines.filter((l) => l.groupId !== groupId);
		for (const line of savedLines)
			if (groupOf(line) === groupId) editLine(line, 'group', line.group);
		draftGroups = draftGroups.filter((g) => g.id !== groupId);
	}

	function setBatchDate(groupId: Id<'order_groups'>, nextRaw: Value) {
		const next = typeof nextRaw === 'string' ? PlainDateCodec.parse(nextRaw) : undefined;
		if (!next) return;
		if (batches.some((entry) => entry.id !== groupId && entry.date === next)) {
			duplicateDateError = ctx.t('orders.groups.duplicate_date');
			return;
		}
		duplicateDateError = null;
		const saved = savedGroups.find((g) => g.id === groupId);
		if (saved) {
			dateDrafts = {
				...dateDrafts,
				[groupId]: { from: dateDrafts[groupId]?.from ?? { ...saved }, date: next }
			};
			return;
		}
		draftGroups = draftGroups.map((g) =>
			g.id === groupId ? { ...g, estimated_delivery_date: next } : g
		);
	}

	function setBatchArrived(groupId: Id<'order_groups'>, nextRaw: Value) {
		const saved = savedGroups.find((g) => g.id === groupId);
		if (!saved) return;
		const next =
			nextRaw === null || nextRaw === ''
				? null
				: typeof nextRaw === 'string'
					? (PlainDateCodec.parse(nextRaw) ?? null)
					: null;
		arrivedDrafts = {
			...arrivedDrafts,
			[groupId]: { from: arrivedDrafts[groupId]?.from ?? { ...saved }, arrived: next }
		};
	}

	const addDraftLine = (groupId: Id<'order_groups'>) => {
		draftLines = [...draftLines, blankLine(groupId)];
	};

	const firstNonEmpty = $derived(
		batches.findIndex((g) => linesIn(g.id).length + typedIn(g.id).length > 0)
	);
	const isExpanded = (groupId: string, index: number) =>
		expandedIds[groupId] ?? (firstNonEmpty >= 0 ? index === firstNonEmpty : index === 0);
	const toggleExpanded = (groupId: string, index: number) => {
		expandedIds = { ...expandedIds, [groupId]: !isExpanded(groupId, index) };
	};

	const dateFieldLabel = $derived(
		ctx.t(
			isSales ? 'orders.groups.estimated_delivery_date' : 'orders.groups.estimated_arrival_date'
		)
	);

	/** A line with goods left to ship: a delivered or closed one holds no stock. */
	const isOpen = (line: (typeof savedLines)[number]) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(line.open_qty ?? '0'));
	const ungroupedSavedLines = $derived(
		mode === 'create' ? [] : savedLines.filter((l) => groupOf(l) === null && !isRemoved(l))
	);
	const typing = $derived(editing || mode === 'create');
	/** Lines may be typed into a batch: every column of such a line is an editor. */
	const adding = $derived(
		mode === 'create' || (editing && changeable && Boolean(lineInput?.create))
	);
	const batchTitle = (index: number) => ctx.t('orders.groups.batch_default', { index: index + 1 });

	// Container-width responsive breakpoint (`@md` = 28rem = 448px): compact stacked cards below, NestedTable at/above.
	let editorWidth = $state(0);
	const compactLines = $derived(editorWidth > 0 && editorWidth < 448);
	let expandedLineCards = $state<Record<string, boolean>>({});
	const isLineCardExpanded = (row: LineRow) =>
		expandedLineCards[row.id] ?? (row.kind === 'drafted' && draftReserveInvalid(row.line));
	const toggleLineCard = (id: string, currentlyOpen: boolean) => {
		expandedLineCards = { ...expandedLineCards, [id]: !currentlyOpen };
	};

	/** A row of a batch's table: a stored line, or one being typed. */
	type LineRow =
		| { readonly kind: 'stored'; readonly id: string; readonly line: SavedLine }
		| { readonly kind: 'drafted'; readonly id: string; readonly line: DraftLine };
	type LineCell = { readonly row: LineRow; readonly index: number };
	const rowsOf = (stored: readonly SavedLine[], drafted: readonly DraftLine[]): LineRow[] => [
		...stored.map((line) => ({ kind: 'stored' as const, id: line.id, line })),
		...drafted.map((line) => ({ kind: 'drafted' as const, id: line.key, line }))
	];
	const draftUnit = (line: DraftLine) => (line.product ? (draftUnits[line.product] ?? null) : null);
	/** A line as the form's figures read it: a stored one as the save leaves it, a typed one as typed. */
	const nowOf = (row: LineRow): Row =>
		row.kind === 'stored'
			? shownLine(row.line)
			: {
					id: row.line.key,
					product: row.line.product,
					unit: draftUnit(row.line),
					currency: currency ?? null,
					quantity: row.line.quantity || null,
					unit_price: row.line.unit_price || null,
					discount_pct: row.line.discount_pct || null,
					tax_rate: row.line.tax_rate || null
				};
	/**
	 * A batch's columns, each a fixed width (px), an editor's wider than its value: the table never measures itself, so
	 * nothing moves while lines are typed, and a sheet narrower than the table scrolls it sideways.
	 */
	const lineColumns = (shown: {
		readonly moving: boolean;
		readonly posted: boolean;
		readonly reserved: boolean;
		readonly fulfillment: boolean;
		readonly floored: boolean;
		readonly discounted: boolean;
		readonly packed: boolean;
		readonly ordered: boolean;
	}): NestedTableColumn<LineRow>[] => {
		const wide = (field: LineField) => adding || canEditLine(field);
		const head = (field: LineField | 'product' | 'total') =>
			ctx.t(`models.order_lines.fields.${field}`);
		return [
			{ key: 'product', label: head('product'), width: adding ? 228 : 172, cell: productCell },
			{
				key: 'quantity',
				label: head('quantity'),
				width: wide('quantity') ? 148 : 96,
				align: 'end' as const,
				cell: quantityCell
			},
			...(shown.packed
				? [
						{
							key: 'packaging',
							label: head('packaging'),
							width: wide('packaging') ? 160 : 116,
							cell: packagingCell
						}
					]
				: []),
			...(shown.posted
				? [
						{
							key: 'posted',
							label: ctx.t('component.order_fulfilled'),
							width: 88,
							align: 'end' as const,
							cell: postedCell
						},
						{
							key: 'open',
							label: ctx.t('component.order_line_balance'),
							width: 88,
							align: 'end' as const,
							cell: openCell
						}
					]
				: []),
			...(shown.reserved
				? [
						{
							key: 'reserved',
							label: ctx.t('models.order_lines.fields.reserved'),
							width: mode === 'create' ? 156 : 180,
							cell: reservedCell
						}
					]
				: []),
			...(shown.fulfillment
				? [
						{
							key: 'fulfillment',
							label: ctx.t('orders.fulfillment.column'),
							width: 196,
							cell: fulfillmentCell
						}
					]
				: []),
			...(commercial
				? [
						{
							key: 'unit_price',
							label: head('unit_price'),
							width: wide('unit_price') ? 188 : 124,
							align: 'end' as const,
							cell: unitPriceCell
						},
						{
							key: 'total',
							label: head('total'),
							width: 138,
							align: 'end' as const,
							cell: totalCell
						},
						...(shown.floored
							? [
									{
										key: 'floor',
										label: ctx.t('component.pricing_floor_check'),
										width: 192,
										cell: floorCell
									},
									{
										key: 'delta',
										label: ctx.t('component.floor_delta'),
										width: 120,
										align: 'end' as const,
										cell: deltaCell
									}
								]
							: []),
						...(shown.discounted
							? [
									{
										key: 'discount_pct',
										label: head('discount_pct'),
										width: wide('discount_pct') ? 92 : 72,
										align: 'end' as const,
										cell: discountCell
									}
								]
							: []),
						{
							key: 'tax_rate',
							label: head('tax_rate'),
							width: wide('tax_rate') ? 92 : 64,
							align: 'end' as const,
							cell: taxRateCell
						}
					]
				: []),
			...(commercial && shown.ordered
				? [
						{
							key: 'purchase_order_no',
							label: head('purchase_order_no'),
							width: wide('purchase_order_no') ? 236 : 164,
							cell: purchaseOrderCell
						},
						...(canReadPurchaseOrders
							? [
									{
										key: 'purchase_unit_price',
										label: ctx.t('orders.po_link.unit_price'),
										width: 132,
										align: 'end' as const,
										cell: purchasePriceCell
									},
									{
										key: 'purchase_date',
										label: ctx.t('orders.po_link.date'),
										width: 112,
										cell: purchaseDateCell
									}
								]
							: [])
					]
				: []),
			...(shown.moving
				? [{ key: 'group', label: head('group'), width: 184, cell: groupCell }]
				: []),
			...(adding || (editing && Boolean(lineInput?.delete))
				? [{ key: 'remove', label: '', width: 52, cell: removeCell }]
				: [])
		];
	};
</script>

<div class="@container min-w-0" bind:clientWidth={editorWidth}>
	<Stack gap="md">
		{#if duplicateDateError}
			<Alert.Root variant="destructive" size="sm">
				<Alert.Description>{duplicateDateError}</Alert.Description>
			</Alert.Root>
		{/if}

		{#if mode === 'create' && isSales && create_stock !== undefined}
			<Cluster align="center" gap="sm">
				<Inline align="center" gap="xs">
					<Checkbox
						id="order-reserve-stock"
						checked={reserveCreateActive}
						disabled={!canReserveOnCreate || form.pending}
						on_checked_change={(checked) => {
							const next = checked === true;
							reserveOnCreate = next;
							for (const line of draftLines) {
								line.reserved = '';
								line.reservedManual = false;
							}
							if (next) {
								for (const line of draftLines) syncAutoReserved(line);
							}
						}}
					/>
					<Label
						for="order-reserve-stock"
						class={canReserveOnCreate
							? 'cursor-pointer'
							: 'cursor-not-allowed text-muted-foreground'}
					>
						{ctx.t('orders.create.reserve_from_stock')}
					</Label>
				</Inline>
				{#if create_stock && !create_stock.warehouseSelected}
					<span class="text-xs text-muted-foreground">
						{ctx.t('orders.create.reserve_pick_warehouse')}
					</span>
				{:else if create_stock && !create_stock.fresh}
					<span class="text-xs text-warning">
						{ctx.t('orders.create.reserve_stale')}
					</span>
				{:else if reserveCreateActive && create_stock && reservableProductCount === 0}
					<span class="text-xs text-warning">
						{ctx.t('orders.create.reserve_none_in_warehouse')}
					</span>
				{/if}
			</Cluster>
		{/if}

		{#if reading}
			<!-- one batch's own shape: its row, the heads and a row a line -->
			<div
				class="animate-pulse divide-y divide-border rounded-control border border-border bg-surface-card motion-reduce:animate-none"
				role="status"
				aria-busy="true"
				aria-label={ctx.t('component.reports_loading')}
			>
				<div class="h-10"></div>
				<div class="h-6"></div>
				{#each { length: Math.min(Math.max(line_count, 1), 8) } as _, index (index)}
					<div class="flex h-7.5 items-center px-3">
						<div class="h-3 w-1/3 rounded bg-muted"></div>
					</div>
				{/each}
			</div>
		{:else if mode !== 'create' && savedGroups.length === 0 && savedLines.length === 0 && batches.length === 0}
			<EmptyState title={ctx.t('orders.groups.empty_lines')} />
		{/if}
		{#each batches as shown, index (shown.id)}
			{@const stored = mode === 'create' ? [] : linesIn(shown.id)}
			{@const drafted = typedIn(shown.id)}
			{@const added = draftGroups.some((g) => g.id === shown.id)}
			{@const bare = stored.length + drafted.length === 0}
			{#if !(bare && !typing && firstNonEmpty >= 0)}
				{@render batch({
					...shown,
					index,
					stored,
					drafted,
					bare,
					on_date:
						mode === 'create' ||
						(added && editing) ||
						(changeable && groupInput?.update?.columns.includes('estimated_delivery_date'))
							? (next) => setBatchDate(shown.id, next)
							: null,
					on_arrived:
						editing && !added && stock && groupInput?.update?.columns.includes('arrived_on')
							? (next) => setBatchArrived(shown.id, next)
							: null,
					on_remove:
						typing && batches.length > 1 && added
							? () => removeDraftBatch(shown.id)
							: editing && batches.length > 1 && bare && groupInput?.delete
								? () => (removedGroups = [...removedGroups, shown.id])
								: null,
					on_add: adding ? () => addDraftLine(shown.id) : null
				})}
			{/if}
		{/each}

		{#if ungroupedSavedLines.length > 0}
			<Surface tone="subtle" padding="none" radius="control" class="overflow-hidden">
				<div class="px-3 py-1.5 text-sm font-medium">
					{ctx.t('orders.groups.unassigned_batch')}
				</div>
				{@render lineTable(ungroupedSavedLines, [], true)}
			</Surface>
		{/if}

		{#if mode === 'create' || (editing && changeable && groupInput?.create)}
			<Inline align="center" gap="sm">
				<Button type="button" variant="outline" disabled={form.pending} onclick={addBatch}>
					<Icon name="lucide:calendar-plus" class="size-3.5" />
					{ctx.t('orders.groups.add_batch')}
				</Button>
			</Inline>
		{/if}
	</Stack>
</div>

<!-- One batch: a single row naming it and its date, over its lines. -->
{#snippet batch(shown: {
	id: Id<'order_groups'>;
	index: number;
	date: PlainDate;
	arrived: PlainDate | null;
	bare: boolean;
	stored: readonly SavedLine[];
	drafted: readonly DraftLine[];
	on_date: ((next: Value) => void) | null;
	on_arrived: ((next: Value) => void) | null;
	on_remove: (() => void) | null;
	on_add: (() => void) | null;
})}
	{@const open = isExpanded(shown.id, shown.index)}
	<Surface tone="card" padding="none" radius="control" class="@container overflow-hidden">
		<div class="px-3 py-1.5">
			<Cluster gap="sm" align="center" justify="between">
				<Cluster gap="xs" align="center">
					<button
						type="button"
						class="inline-flex h-8 items-center gap-1.5 rounded-sm px-1 text-sm font-medium transition-colors hover:text-foreground active:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
						aria-expanded={open}
						onclick={() => toggleExpanded(shown.id, shown.index)}
					>
						<Icon
							name="lucide:chevron-right"
							class={open
								? 'size-4 rotate-90 transition-transform duration-[180ms] ease-[cubic-bezier(0.45,0,0.55,1)] motion-reduce:transition-none'
								: 'size-4 transition-transform duration-[180ms] ease-[cubic-bezier(0.45,0,0.55,1)] motion-reduce:transition-none'}
						/>
						{batchTitle(shown.index)}
					</button>
					{#if shown.date < day.today && shown.stored.some(isOpen)}
						<Tooltip
							text={ctx.t('orders.groups.late_tooltip')}
							side="bottom"
							content_class="max-w-80 whitespace-normal"
						>
							{#snippet trigger({ props })}
								<Badge {...props} tabindex={0} variant="destructive" class="cursor-help gap-1">
									{ctx.t('orders.groups.late')}
									<Icon name="lucide:info" class="size-3 shrink-0" />
								</Badge>
							{/snippet}
						</Tooltip>
					{:else if stock && shown.stored.length > 0 && !shown.stored.some(isOpen)}
						<Badge variant="success">{ctx.t('component.order_balance_complete')}</Badge>
					{/if}
				</Cluster>
				<div class="min-w-0 flex-1">
					<Cluster gap="sm" align="center" justify="end" class="text-sm">
						<div
							class={shown.on_date
								? 'flex min-w-36 flex-1 items-center gap-2 @sm:flex-none'
								: 'flex items-center gap-2'}
						>
							<span class="shrink-0 text-xs text-muted-foreground">{dateFieldLabel}</span>
							{#if shown.on_date}
								<div class="min-w-36 flex-1 @sm:w-40 @sm:flex-none">
									<Editor
										{ctx}
										kind={{ kind: 'date' }}
										name={`batch_date_${shown.id}`}
										id={`batch-date-${shown.id}`}
										value={shown.date}
										on_change={shown.on_date}
										disabled={form.pending}
									/>
								</div>
							{:else}
								{@const dateWas = held?.was('order_groups', shown.id, 'estimated_delivery_date', {
									estimated_delivery_date: shown.date
								})}
								{#if dateWas && dateWas.value !== shown.date}
									<span
										class="tabular-nums"
										{@attach held?.draws('order_groups', shown.id, 'estimated_delivery_date')}
									>
										<Changed>
											{#snippet was()}
												{format({ kind: 'date' }, String(dateWas.value ?? ''), {
													locale: ctx.locale
												})}
											{/snippet}
											{#snippet now()}
												{format({ kind: 'date' }, shown.date, { locale: ctx.locale })}
											{/snippet}
										</Changed>
									</span>
								{:else}
									<span class="tabular-nums">
										{format({ kind: 'date' }, shown.date, { locale: ctx.locale })}
									</span>
								{/if}
							{/if}
						</div>
						{#if stock && (shown.on_arrived !== null || shown.arrived !== null)}
							<div
								class={shown.on_arrived
									? 'flex min-w-36 flex-1 items-center gap-2 @sm:flex-none'
									: 'flex items-center gap-2'}
							>
								<span class="shrink-0 text-xs text-muted-foreground">
									{ctx.t('models.order_groups.fields.arrived_on')}
								</span>
								{#if shown.on_arrived}
									<div class="min-w-36 flex-1 @sm:w-40 @sm:flex-none">
										<Editor
											{ctx}
											kind={{ kind: 'date', optional: true }}
											name={`batch_arrived_${shown.id}`}
											id={`batch-arrived-${shown.id}`}
											value={shown.arrived}
											on_change={shown.on_arrived}
											disabled={form.pending}
										/>
									</div>
								{:else if shown.arrived}
									<span class="tabular-nums">
										{format({ kind: 'date' }, shown.arrived, { locale: ctx.locale })}
									</span>
								{/if}
							</div>
						{/if}
						{#if shown.on_remove}
							<Button
								type="button"
								variant="ghost"
								size="icon"
								disabled={form.pending}
								onclick={shown.on_remove}
								aria-label={ctx.t('orders.groups.remove_batch')}
							>
								<Icon name="lucide:trash-2" class="size-4" />
							</Button>
						{/if}
					</Cluster>
				</div>
			</Cluster>
		</div>
		{#if open}
			<div transition:disclosure_slide class="min-w-0">
				{#if shown.bare}
					<p
						class={emptyShown
							? 'border-t border-border px-3 py-2 text-sm text-destructive'
							: 'border-t border-border px-3 py-2 text-sm text-muted-foreground'}
					>
						{ctx.t(
							emptyShown && shown.on_remove
								? 'orders.groups.empty_batch'
								: 'orders.groups.empty_lines'
						)}
					</p>
				{:else}
					{@render lineTable(shown.stored, shown.drafted, false)}
				{/if}
				{#if shown.on_add}
					<div class="border-t border-border px-1.5 py-1">
						<Button type="button" variant="ghost" disabled={form.pending} onclick={shown.on_add}>
							<Icon name="lucide:plus" class="size-3.5" />
							{ctx.t('orders.groups.add_line')}
						</Button>
					</div>
				{/if}
			</div>
		{/if}
	</Surface>
{/snippet}

<!-- The only list of an order's items: stored lines, then the ones being typed, one row each under the columns' heads. -->
{#snippet lineTable(stored: readonly SavedLine[], drafted: readonly DraftLine[], unplaced: boolean)}
	{@const rows = rowsOf(stored, drafted)}
	{@const shownOpts = {
		moving: editing && canEditLine('group') && (batches.length > 1 || unplaced),
		posted: stock && mode !== 'create',
		reserved: isSales && (mode !== 'create' || reserveCreateActive),
		fulfillment: isSales && mode !== 'create' && reservation_of !== undefined,
		floored: commercial && isSales && floors,
		discounted: true,
		packed: true,
		ordered: isSales
	}}
	<div class="@container border-t border-border" data-order-lines>
		{#if compactLines}
			<div class="divide-y divide-border" data-order-lines-cards>
				{#each rows as row, index (row.id)}
					{@const detailsOpen = isLineCardExpanded(row)}
					{@const canRemove =
						row.kind === 'drafted' || (editing && lineInput?.delete && can_delete_line(nowOf(row)))}
					<div class="flex flex-col gap-2 px-3 py-2.5" data-order-line-card={row.id}>
						<!-- Row 1: ProductPicker / Product link + Remove -->
						<div class="flex items-start gap-2">
							<div class="min-w-0 flex-1">
								<span class="block text-xs text-muted-foreground">
									{ctx.t('models.order_lines.fields.product')}
								</span>
								{@render productCell({ row, index })}
							</div>
							{#if canRemove}
								<div class="shrink-0 pt-3">
									{@render removeCell({ row, index })}
								</div>
							{/if}
						</div>

						<!-- Row 2: Qty + Unit Price -->
						<div class="grid grid-cols-1 gap-2 @xs:grid-cols-2">
							<div class="min-w-0">
								<span class="block text-xs text-muted-foreground">
									{ctx.t('models.order_lines.fields.quantity')}
								</span>
								{@render quantityCell({ row, index })}
							</div>
							{#if commercial}
								<div class="min-w-0">
									<span class="block text-xs text-muted-foreground">
										{ctx.t('models.order_lines.fields.unit_price')}
									</span>
									{@render unitPriceCell({ row, index })}
								</div>
							{/if}
						</div>

						<!-- Inline live summary: Total + Floor delta when visible -->
						{#if commercial || shownOpts.posted}
							<Cluster gap="sm" align="center" justify="between" class="text-xs">
								{#if commercial}
									<Cluster gap="xs" align="center">
										<span class="text-muted-foreground">
											{ctx.t('models.order_lines.fields.total')}
										</span>
										<span class="font-medium tabular-nums">
											{@render totalCell({ row, index })}
										</span>
									</Cluster>
									{#if shownOpts.floored}
										<Cluster gap="xs" align="center">
											<span class="text-muted-foreground">
												{ctx.t('component.floor_delta')}
											</span>
											{@render deltaCell({ row, index })}
										</Cluster>
									{/if}
								{/if}
								{#if shownOpts.posted}
									<Cluster gap="xs" align="center">
										<span class="text-muted-foreground">
											{ctx.t('component.order_line_balance')}
										</span>
										{@render openCell({ row, index })}
									</Cluster>
								{/if}
							</Cluster>
						{/if}

						<!-- Row 3: Collapsible Pricing/Discount/Tax/Packaging/Reserved/Fulfillment/PO links -->
						<div class="flex flex-col gap-1.5">
							<button
								type="button"
								class="inline-flex min-h-8 items-center gap-1.5 self-start rounded-sm px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground active:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
								aria-expanded={detailsOpen}
								onclick={() => toggleLineCard(row.id, detailsOpen)}
							>
								<Icon
									name="lucide:chevron-right"
									class={detailsOpen
										? 'size-3.5 rotate-90 transition-transform duration-[180ms] ease-[cubic-bezier(0.45,0,0.55,1)] motion-reduce:transition-none'
										: 'size-3.5 transition-transform duration-[180ms] ease-[cubic-bezier(0.45,0,0.55,1)] motion-reduce:transition-none'}
								/>
								{ctx.t(
									detailsOpen ? 'orders.groups.less_line_fields' : 'orders.groups.more_line_fields'
								)}
							</button>
							{#if detailsOpen}
								<div
									transition:disclosure_slide
									class="grid grid-cols-1 gap-2 rounded-control border border-border/70 bg-surface-subtle p-2.5 @xs:grid-cols-2"
								>
									{#if commercial && shownOpts.discounted}
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.discount_pct')}
											</span>
											{@render discountCell({ row, index })}
										</div>
									{/if}
									{#if commercial}
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.tax_rate')}
											</span>
											{@render taxRateCell({ row, index })}
										</div>
									{/if}
									{#if commercial && shownOpts.floored}
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('component.pricing_floor_check')}
											</span>
											<div class="py-1 text-xs">{@render floorCell({ row, index })}</div>
										</div>
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('component.floor_delta')}
											</span>
											<div class="py-1 text-xs">{@render deltaCell({ row, index })}</div>
										</div>
									{/if}
									{#if shownOpts.packed}
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.packaging')}
											</span>
											{@render packagingCell({ row, index })}
										</div>
									{/if}
									{#if shownOpts.posted}
										<div class="min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('component.order_fulfilled')}
											</span>
											<div class="py-1 text-xs">{@render postedCell({ row, index })}</div>
										</div>
									{/if}
									{#if shownOpts.reserved}
										<div class="col-span-full min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.reserved')}
											</span>
											{@render reservedCell({ row, index })}
										</div>
									{/if}
									{#if shownOpts.fulfillment}
										<div class="col-span-full min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('orders.fulfillment.column')}
											</span>
											{@render fulfillmentCell({ row, index })}
										</div>
									{/if}
									{#if commercial && shownOpts.ordered}
										<div class="col-span-full min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.purchase_order_no')}
											</span>
											{@render purchaseOrderCell({ row, index })}
										</div>
										{#if canReadPurchaseOrders}
											<div class="min-w-0">
												<span class="block text-xs text-muted-foreground">
													{ctx.t('orders.po_link.unit_price')}
												</span>
												<div class="py-1 text-xs">{@render purchasePriceCell({ row, index })}</div>
											</div>
											<div class="min-w-0">
												<span class="block text-xs text-muted-foreground">
													{ctx.t('orders.po_link.date')}
												</span>
												<div class="py-1 text-xs">{@render purchaseDateCell({ row, index })}</div>
											</div>
										{/if}
									{/if}
									{#if shownOpts.moving}
										<div class="col-span-full min-w-0">
											<span class="block text-xs text-muted-foreground">
												{ctx.t('models.order_lines.fields.group')}
											</span>
											{@render groupCell({ row, index })}
										</div>
									{/if}
								</div>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{:else}
			<NestedTable columns={lineColumns(shownOpts)} {rows} max_rows={rows.length} indent={0} />
		{/if}
	</div>
{/snippet}

{#snippet productCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		<LineLink {ctx} to={{ model: 'products', id: row.line.product }} name={row.line.product_name} />
	{:else}
		{@const line = row.line}
		{@const lineStock =
			mode === 'create' && isSales && create_stock?.warehouseSelected && line.product
				? create_stock.products.get(line.product)
				: undefined}
		{@const hasLineReserved =
			lineStock !== undefined && cmpDecimal(lineStock.reserved, DECIMAL_ZERO) > 0}
		<div class="flex flex-col gap-1 px-0.5 py-1.5">
			<ProductPicker
				{ctx}
				products={catalogue.products}
				marks={catalogue.marks}
				status={catalogue.status}
				value={line.product}
				available_by_product={availableLabelsByProduct}
				in_stock_only={reserveCreateActive}
				disabled={form.pending}
				on_change={(next) => {
					line.product = next;
					line.tax_rate = '';
					line.reservedManual = false;
					syncAutoReserved(line);
				}}
			/>
			{#if hasLineReserved && lineStock}
				{@const availVal =
					cmpDecimal(lineStock.available, DECIMAL_ZERO) > 0 ? lineStock.available : DECIMAL_ZERO}
				<span class="text-xs leading-tight text-muted-foreground tabular-nums">
					{ctx.t('orders.create.reserved_transfer_hint', {
						available: shownText(ctx, availVal, lineStock.unit) ?? '0',
						reserved: shownText(ctx, lineStock.reserved, lineStock.unit) ?? '0',
						unit: shownUnit(ctx, lineStock.unit)
					})}
				</span>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet groupCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<Combobox
				options={batches.map((g, i) => ({
					value: g.id,
					label: `${batchTitle(i)} · ${g.date}`
				}))}
				value={groupOf(line) === null ? null : String(groupOf(line))}
				on_change={(next) => {
					if (next) editLine(line, 'group', next);
				}}
			/>
		</div>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet quantityCell({ row }: LineCell)}
	{@const words = ctx.t('models.order_lines.fields.quantity')}
	{#if row.kind === 'drafted'}
		{@const line = row.line}
		{@const unit = draftUnit(line)}
		<div class="flex items-center gap-1.5 px-0.5 py-1.5">
			<UnitQuantityInput
				{ctx}
				value={line.quantity}
				{unit}
				dense
				disabled={form.pending}
				aria_label={words}
				on_change={(next) => {
					line.quantity = text(next);
					syncAutoReserved(line);
				}}
			/>
			<span class="text-xs text-muted-foreground">{displayUnit(unit, ctx.locale) || '—'}</span>
		</div>
	{:else if canEditLine('quantity')}
		{@const line = row.line}
		<div class="flex items-center gap-1.5 px-0.5 py-1.5">
			<UnitQuantityInput
				{ctx}
				value={shownLine(line)['quantity'] ?? null}
				unit={line.unit}
				dense
				disabled={form.pending}
				invalid={incomplete(line, 'quantity')}
				aria_label={words}
				on_change={(next) => editLine(line, 'quantity', next)}
			/>
			<span class="text-xs text-muted-foreground">
				{displayUnit(line.unit, ctx.locale) || line.unit}
			</span>
		</div>
	{:else}
		{@const qtyVal = shownLine(row.line)['quantity'] ?? null}
		{@const qtyWas = held?.was('order_lines', row.line.id, 'quantity', row.line)}
		{#if qtyWas && !same(qtyWas.value, qtyVal)}
			<span {@attach held?.draws('order_lines', row.line.id, 'quantity')}>
				<Changed dense>
					{#snippet was()}{@render amount(qtyWas.value, row.line.unit)}{/snippet}
					{#snippet now()}{@render amount(qtyVal, row.line.unit)}{/snippet}
				</Changed>
			</span>
		{:else}
			{@render amount(qtyVal, row.line.unit)}
		{/if}
	{/if}
{/snippet}

{#snippet postedCell({ row }: LineCell)}
	{#if row.kind === 'stored'}{@render figure(nowOf(row), 'posted')}{:else}<span
			class="text-muted-foreground"
		>
			—
		</span>{/if}
{/snippet}

{#snippet openCell({ row }: LineCell)}
	{#if row.kind === 'stored'}{@render figure(nowOf(row), 'open')}{:else}<span
			class="text-muted-foreground"
		>
			—
		</span>{/if}
{/snippet}

{#snippet reservedCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		{@const line = row.line}
		{@const reservedBd = BigDecimal.fromStringUnsafe(line.reserved ?? '0')}
		{@const openBd = BigDecimal.fromStringUnsafe(line.open_qty ?? line.quantity ?? '0')}
		{@const hasReserved = BigDecimal.isPositive(reservedBd)}
		{@const full = hasReserved && BigDecimal.isGreaterThanOrEqualTo(reservedBd, openBd)}
		{@const unitText = displayUnit(line.unit, ctx.locale) || line.unit}
		{@const shownRes = qtyToDisplay(line.reserved ?? '0', line.unit) ?? '0'}
		{@const shownOpen = qtyToDisplay(line.open_qty ?? line.quantity ?? '0', line.unit) ?? '0'}
		{@const info = reservation_of?.(line.id) ?? null}
		<Cluster align="center" gap="xs">
			{#if hasReserved}
				<Badge variant={full ? 'success' : 'info'} class="tabular-nums">
					{format(
						{ kind: 'decimal', scale: Math.min(6, shownRes.split('.')[1]?.length ?? 0) },
						shownRes,
						{
							locale: ctx.locale
						}
					)} / {format(
						{ kind: 'decimal', scale: Math.min(6, shownOpen.split('.')[1]?.length ?? 0) },
						shownOpen,
						{ locale: ctx.locale }
					)}
					{unitText}
				</Badge>
			{:else}
				<span class="text-xs tabular-nums text-muted-foreground">
					0 / {format(
						{ kind: 'decimal', scale: Math.min(6, shownOpen.split('.')[1]?.length ?? 0) },
						shownOpen,
						{ locale: ctx.locale }
					)}
					{unitText}
				</span>
			{/if}
			{#if info && info.actions.length > 0 && !form.dirty && on_reserve}
				{#each info.actions as kind (kind)}
					{@const blockedReason =
						kind === 'reserve'
							? !info.stockFresh
								? ctx.t('orders.create.reserve_stale')
								: cmpDecimal(info.reservable, DECIMAL_ZERO) <= 0
									? ctx.t('orders.fulfillment.reserve_unavailable_hint', {
											unit: unitText,
											warehouse: info.warehouseName
										})
									: null
							: null}
					{#if blockedReason}
						<Tooltip text={blockedReason} side="top" content_class="max-w-72 whitespace-normal">
							{#snippet trigger({ props })}
								<span {...props} class="inline-flex">
									<Button type="button" variant="outline" disabled>
										{ctx.t(`cover.action.${kind}`)}
									</Button>
								</span>
							{/snippet}
						</Tooltip>
					{:else}
						<Button
							type="button"
							variant="outline"
							disabled={form.pending}
							onclick={() => on_reserve(info.product, kind, info.delivery)}
						>
							{ctx.t(`cover.action.${kind}`)}
						</Button>
					{/if}
				{/each}
			{:else if line.$approval}
				<button
					type="button"
					class="focus-visible:ring-ring/40 inline-flex cursor-pointer items-center rounded-badge outline-none focus-visible:ring-2"
					onclick={() => ctx.open('order_lines', line.id)}
				>
					<Badge
						variant="outline"
						class="gap-1 border-tone-warning-border bg-tone-warning-bg text-tone-warning-text hover:opacity-85 active:opacity-75"
					>
						{ctx.t('cover.flag.held')}
						<Icon name="lucide:arrow-up-right" class="size-3 shrink-0" />
					</Badge>
				</button>
			{/if}
		</Cluster>
	{:else if reserveCreateActive}
		{@const line = row.line}
		{@const unit = draftUnit(line)}
		<div class="flex items-center gap-1.5 px-0.5 py-1.5">
			<UnitQuantityInput
				{ctx}
				value={line.reserved}
				{unit}
				dense
				disabled={form.pending || !line.product}
				invalid={draftReserveInvalid(line)}
				aria_label={ctx.t('models.order_lines.fields.reserved')}
				on_change={(next) => {
					line.reserved = text(next);
					line.reservedManual = true;
				}}
			/>
			<span class="text-xs text-muted-foreground">{displayUnit(unit, ctx.locale) || '—'}</span>
		</div>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet fulfillmentCell({ row }: LineCell)}
	{#if row.kind !== 'stored'}
		<span class="text-muted-foreground">—</span>
	{:else}
		{@const line = row.line}
		{@const openBd = BigDecimal.fromStringUnsafe(line.open_qty ?? line.quantity ?? '0')}
		{#if !BigDecimal.isPositive(openBd)}
			<span class="text-xs text-muted-foreground">{ctx.t('orders.fulfillment.fulfilled')}</span>
		{:else}
			{@const info = reservation_of?.(line.id) ?? null}
			{#if info}
				{@const unit = info.product.parts.unit}
				{@const leftText = shownText(ctx, info.delivery.left, unit)}
				<div class="flex flex-col items-start gap-0.5 py-0.5">
					<CoverAnswer {ctx} answer={info.delivery.answer} {unit} />
					{#if leftText !== null}
						<span
							class={info.delivery.answer.kind === 'short'
								? 'text-xs font-medium tabular-nums text-destructive'
								: 'text-xs tabular-nums text-muted-foreground'}
						>
							{ctx.t('orders.fulfillment.balance', {
								left: leftText,
								unit: shownUnit(ctx, unit)
							})}
						</span>
					{/if}
				</div>
			{:else}
				{@const orderDate = PlainDateCodec.parse(text(form.get('estimated_delivery_date'))) ?? null}
				{@const batchDate = batches.find((b) => b.id === groupOf(line))?.date ?? orderDate}
				{@const wh = form.id<'warehouses'>('warehouse')}
				{#if batchDate === null}
					<Badge variant="warning">{ctx.t('orders.fulfillment.no_date')}</Badge>
				{:else if batchDate < day.today}
					<Badge variant="destructive">{ctx.t('orders.fulfillment.overdue')}</Badge>
				{:else if wh === null}
					<Badge variant="destructive">{ctx.t('orders.fulfillment.no_warehouse')}</Badge>
				{:else}
					<span class="text-muted-foreground">—</span>
				{/if}
			{/if}
		{/if}
	{/if}
{/snippet}

{#snippet unitPriceCell({ row }: LineCell)}
	{#if row.kind === 'drafted'}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<UnitPriceInput
				{ctx}
				value={line.unit_price}
				unit={draftUnit(line)}
				{...currency ? { currency } : {}}
				dense
				disabled={form.pending}
				on_change={(next) => (line.unit_price = text(next))}
			/>
		</div>
	{:else if canEditLine('unit_price')}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<UnitPriceInput
				{ctx}
				value={shownLine(line)['unit_price'] ?? null}
				unit={line.unit}
				{...currency ? { currency } : {}}
				dense
				disabled={form.pending}
				invalid={incomplete(line, 'unit_price')}
				on_change={(next) => editLine(line, 'unit_price', next)}
			/>
		</div>
	{:else}
		{@const priceVal = shownLine(row.line)['unit_price'] ?? null}
		{@const priceWas = held?.was('order_lines', row.line.id, 'unit_price', row.line)}
		{#if priceWas && !same(priceWas.value, priceVal)}
			<span {@attach held?.draws('order_lines', row.line.id, 'unit_price')}>
				<Changed dense>
					{#snippet was()}
						<UnitPriceInput
							{ctx}
							value={priceWas.value}
							unit={row.line.unit}
							{...currency ? { currency } : {}}
							readonly
							dense
						/>
					{/snippet}
					{#snippet now()}
						<UnitPriceInput
							{ctx}
							value={priceVal}
							unit={row.line.unit}
							{...currency ? { currency } : {}}
							readonly
							dense
						/>
					{/snippet}
				</Changed>
			</span>
		{:else}
			<UnitPriceInput
				{ctx}
				value={priceVal}
				unit={row.line.unit}
				{...currency ? { currency } : {}}
				readonly
				dense
			/>
		{/if}
	{/if}
{/snippet}

{#snippet floorCell({ row }: LineCell)}{@render figure(nowOf(row), 'floor')}{/snippet}

{#snippet deltaCell({ row }: LineCell)}{@render figure(nowOf(row), 'delta')}{/snippet}

{#snippet discountCell({ row }: LineCell)}{@render percent(row, 'discount_pct')}{/snippet}

{#snippet taxRateCell({ row }: LineCell)}{@render percent(row, 'tax_rate')}{/snippet}

{#snippet totalCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		{@const lineTotalVal = row.line.total}
		{@const lineCurrency = currency ?? row.line.currency ?? undefined}
		{@const totalWas = held?.was('order_lines', row.line.id, 'total', row.line)}
		{#if totalWas && !same(totalWas.value, lineTotalVal)}
			<span {@attach held?.draws('order_lines', row.line.id, 'total')}>
				<Changed dense>
					{#snippet was()}
						{format({ kind: 'money' }, totalWas.value, {
							locale: ctx.locale,
							...(lineCurrency ? { currency: lineCurrency } : {})
						})}
					{/snippet}
					{#snippet now()}{@render figure(nowOf(row), 'total')}{/snippet}
				</Changed>
			</span>
		{:else}
			{@render figure(nowOf(row), 'total')}
		{/if}
	{:else}
		{@render figure(nowOf(row), 'total')}
	{/if}
{/snippet}

{#snippet packagingCell({ row }: LineCell)}
	{#if row.kind === 'drafted'}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<Picker
				{ctx}
				of="packagings"
				value={line.packaging}
				disabled={form.pending}
				on_change={(next) => (line.packaging = next)}
			/>
		</div>
	{:else if canEditLine('packaging')}
		{@const line = row.line}
		{@const now = shownLine(line)}
		<div class="px-0.5 py-1.5">
			<Picker
				{ctx}
				of="packagings"
				value={typeof now['packaging'] === 'string' ? now['packaging'] : null}
				disabled={form.pending}
				on_change={(next) => editLine(line, 'packaging', next)}
			/>
		</div>
	{:else}
		<Show {ctx} kind={{ kind: 'ref', to: 'packagings' }} value={row.line.packaging} readonly />
	{/if}
{/snippet}

{#snippet purchaseOrderCell({ row }: LineCell)}
	{@const words = ctx.t('models.order_lines.fields.purchase_order_no')}
	{#if row.kind === 'drafted'}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<PurchaseOrderLinkPicker
				{ctx}
				product={line.product}
				links={line.purchase_links}
				disabled={form.pending}
				aria_label={words}
				on_change={(next) => {
					line.purchase_links = next;
					const primary = next.find((entry) => entry.purchase_order !== null) ?? null;
					line.purchase_order = primary?.purchase_order ?? null;
					line.purchase_order_line = primary?.purchase_order_line ?? null;
					line.purchase_order_no =
						formatKingdeePurchaseLinks(next.map((entry) => ({ external_po_no: entry.label }))) ??
						'';
				}}
			/>
		</div>
	{:else if canEditLine('purchase_order_no')}
		{@const line = row.line}
		{@const curLinks = purchaseLinksDrafts[line.id] ?? savedLinksOf(line)}
		<div class="px-0.5 py-1.5">
			<PurchaseOrderLinkPicker
				{ctx}
				product={line.product}
				links={curLinks}
				disabled={form.pending}
				aria_label={words}
				on_change={(next) => editLinePurchaseLinks(line, next)}
			/>
		</div>
	{:else}
		{@const info = purchaseLinkOf(row.line)}
		{#if info.links.length > 1}
			<span class="inline-flex flex-wrap items-center gap-1">
				{#each info.links as link, idx (`${link.poNumber}:${idx}`)}
					{@const purchase = link.poId ?? purchaseOrderOf(purchases, link.poNumber)}
					{#if idx > 0}<span class="text-muted-foreground">&amp;</span>{/if}
					{#if purchase}
						<LineLink {ctx} to={{ model: 'orders', id: purchase }} name={link.poNumber} />
					{:else}
						<span class="font-mono text-xs">{link.poNumber}</span>
					{/if}
				{/each}
			</span>
		{:else}
			{@const purchase = info.poId ?? purchaseOrderOf(purchases, info.poNumber)}
			{#if purchase && info.poNumber}
				<LineLink {ctx} to={{ model: 'orders', id: purchase }} name={info.poNumber} />
			{:else}
				{info.poNumber ?? '—'}
			{/if}
		{/if}
	{/if}
{/snippet}

{#snippet purchasePriceCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		{@const info = purchaseLinkOf(row.line)}
		{#if info.multiplePrices}
			{@const distinct = [
				...new Set(
					info.links
						.filter((l) => l.poUnitPrice !== null)
						.map((l) => {
							const unit = l.poUnit ?? row.line.unit;
							const shown = priceToDisplay(l.poUnitPrice, unit) ?? l.poUnitPrice ?? '';
							const scale = isKgUnit(unit) ? 2 : 4;
							return `${l.poCurrency ? `${l.poCurrency} ` : ''}${format({ kind: 'decimal', scale }, shown, { locale: ctx.locale })}`;
						})
				)
			]}
			<span class="tabular-nums">{distinct.join(' / ')}</span>
		{:else if info.poUnitPrice !== null}
			{@const unit = info.poUnit ?? row.line.unit}
			{@const shown = priceToDisplay(info.poUnitPrice, unit) ?? info.poUnitPrice}
			{@const scale = isKgUnit(unit) ? 2 : 4}
			<span class="tabular-nums">
				{info.poCurrency ? `${info.poCurrency} ` : ''}{format({ kind: 'decimal', scale }, shown, {
					locale: ctx.locale
				})}
			</span>
		{:else}
			<span class="text-muted-foreground">—</span>
		{/if}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet purchaseDateCell({ row }: LineCell)}
	{#if row.kind === 'stored'}
		{@const info = purchaseLinkOf(row.line)}
		{@const dates = [...new Set(info.links.flatMap((l) => (l.poDate ? [l.poDate] : [])))]}
		{#if dates.length > 1}
			<span class="tabular-nums">
				{dates.map((d) => format({ kind: 'date' }, d, { locale: ctx.locale })).join(', ')}
			</span>
		{:else if info.poDate}
			<span class="tabular-nums">
				{format({ kind: 'date' }, info.poDate, { locale: ctx.locale })}
			</span>
		{:else}
			<span class="text-muted-foreground">—</span>
		{/if}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet removeCell({ row }: LineCell)}
	{#if row.kind === 'drafted' || (editing && lineInput?.delete && can_delete_line(nowOf(row)))}
		<div class="py-1.5">
			<Button
				type="button"
				variant="ghost"
				size="icon"
				aria-label={ctx.t('orders.groups.remove_line')}
				disabled={form.pending}
				onclick={() => {
					if (row.kind === 'drafted') draftLines = draftLines.filter((l) => l.key !== row.line.key);
					else removeLine(row.line);
				}}
			>
				<Icon name="lucide:trash-2" class="size-3.5" />
			</Button>
		</div>
	{/if}
{/snippet}

{#snippet amount(value: Value, unit: string)}
	{@const shown = qtyToDisplay(value === null ? null : String(value), unit)}
	{shown === null
		? '—'
		: `${format({ kind: 'decimal', scale: Math.min(6, shown.split('.')[1]?.length ?? 0) }, shown, { locale: ctx.locale })} ${displayUnit(unit, ctx.locale) || unit}`}
{/snippet}

{#snippet percent(row: LineRow, field: 'discount_pct' | 'tax_rate')}
	{@const words = ctx.t(`models.order_lines.fields.${field}`)}
	{#if row.kind === 'drafted'}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<Input
				class="text-right tabular-nums"
				inputmode="decimal"
				autocomplete="off"
				enterkeyhint="next"
				aria-label={words}
				disabled={form.pending}
				value={line[field]}
				oninput={(event) => (line[field] = event.currentTarget.value)}
			/>
		</div>
	{:else if canEditLine(field)}
		{@const line = row.line}
		<div class="px-0.5 py-1.5">
			<Input
				class="text-right tabular-nums"
				inputmode="decimal"
				autocomplete="off"
				enterkeyhint="next"
				aria-label={words}
				disabled={form.pending}
				value={String(shownLine(line)[field] ?? '')}
				oninput={(event) => editLine(line, field, event.currentTarget.value)}
			/>
		</div>
	{:else}
		<Show
			{ctx}
			kind={{ kind: 'decimal', scale: 2 }}
			value={shownLine(row.line)[field] ?? null}
			dense
		/>
	{/if}
{/snippet}
