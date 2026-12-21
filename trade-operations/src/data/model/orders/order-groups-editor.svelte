<script lang="ts" module>
	import type { Id, PlainDate } from '@norbital-ai/fuselage';
	import type { Value } from '@norbital-ai/ui';

	type DraftGroup = {
		readonly id: Id<'order_groups'>;
		sequence: number;
		label: string | null;
		estimated_delivery_date: PlainDate;
	};

	type DraftLine = {
		readonly key: string;
		groupId: Id<'order_groups'>;
		product: Id<'products'> | null;
		quantity: string;
		unit_price: string;
		discount_pct: string;
		tax_rate: string;
		packaging: Id<'packagings'> | null;
		purchase_order_no: string;
	};

	/** What the order's form works out for a line: its pricing floor, distance from it, total, and stock posted or open. */
	export type LineFigure = 'floor' | 'delta' | 'total' | 'posted' | 'open';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of, new_id, PlainDate as PlainDateCodec } from '@norbital-ai/fuselage';
	import { BigDecimal, Effect, Schema } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
		Editor,
		EmptyState,
		Icon,
		Input,
		Picker,
		Show,
		format,
		type FormState,
		type Row
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { openOf, type OrderNow } from '../../../lib/order-impact.js';
	import { addDays } from '../../../lib/quantities.js';
	import { displayUnit, plainDecimal, qtyToDisplay } from '../../../lib/unit-display.js';
	import ProductLink from '../../../lib/ui/product-link.svelte';
	import UnitPriceInput from '../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../lib/ui/unit-quantity-input.svelte';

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
		on_read,
		on_written,
		on_latest_date
	}: {
		ctx: PageContext;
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
		/** The stored batches and lines are on screen: nothing below them moves any more. */
		on_read: () => void;
		/** The sales order as this form would leave it; `null` while nothing is being written. */
		on_written: (written: OrderNow['written']) => void;
		on_latest_date: (date: PlainDate | null) => void;
	} = $props();

	const day = ctx.clock('day');
	const isSales = $derived(form.get('direction') !== 'purchasing');
	const currency = $derived(
		typeof form.get('currency') === 'string' && form.get('currency') !== ''
			? String(form.get('currency'))
			: undefined
	);
	// ── Saved order reads (Edit / View modes) ──
	const storedGroupsRead = $derived(
		order_id
			? ctx.query({
					order_groups: {
						...(ctx.catalog?.order_groups?.output === 'logistics'
							? { output: 'logistics' as const }
							: {}),
						where: { order: { eq: order_id } },
						fields: ['sequence', 'label', 'estimated_delivery_date', 'revision'],
						order_by: [{ estimated_delivery_date: 'asc' }, { sequence: 'asc' }],
						limit: 200
					}
				})
			: null
	);
	const storedLinesRead = $derived(
		order_id
			? ctx.query(
					commercial
						? {
								order_lines: {
									where: { order: { eq: order_id } },
									fields: [
										'group',
										'product',
										'product_name',
										'unit',
										'quantity',
										'shipped_quantity',
										'open_qty',
										'line_closed',
										'unit_price',
										'currency',
										'discount_pct',
										'tax_rate',
										'total',
										'packaging',
										'purchase_order_no',
										'revision'
									],
									order_by: { created_at: 'asc' },
									limit: 1000
								}
							}
						: {
								order_lines: {
									output: 'logistics' as const,
									where: { order: { eq: order_id } },
									fields: [
										'group',
										'product',
										'product_name',
										'unit',
										'quantity',
										'shipped_quantity',
										'open_qty',
										'line_closed',
										'packaging',
										'revision'
									],
									order_by: { created_at: 'asc' },
									limit: 1000
								}
							}
				)
			: null
	);

	const reading = $derived(
		[storedGroupsRead, storedLinesRead].some(
			(read) => read !== null && read.current === undefined && read.error === undefined
		)
	);
	watch(
		() => reading,
		(busy) => {
			if (!busy) on_read();
		}
	);
	const savedGroups = $derived(storedGroupsRead?.current?.order_groups.rows ?? []);
	const savedLines = $derived(storedLinesRead?.current?.order_lines.rows ?? []);

	// ── Batches and lines being typed: a new order's, or the ones an edit adds. Nothing is written before the form's Save ──
	const firstBatch = (): DraftGroup => ({
		id: new_id('order_groups'),
		sequence: 1,
		label: null,
		estimated_delivery_date: day.today
	});
	let draftGroups = $state<DraftGroup[]>(mode === 'create' ? [firstBatch()] : []);
	let draftLines = $state<DraftLine[]>([]);
	let expandedIds = $state<Record<string, boolean>>({});
	let draftUnits = $state<Record<string, string | null>>({});
	let duplicateDateError = $state<string | null>(null);
	/** Save was refused for a batch with nothing in it: each such batch says so. */
	let emptyShown = $state(false);

	// Entering a new order starts with one batch; a created order's batches and lines are stored, not typed, from then on.
	watch(
		() => mode,
		(next, was) => {
			if (next === was || (next !== 'create' && was !== 'create')) return;
			draftGroups = next === 'create' ? [firstBatch()] : [];
			draftLines = [];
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
		| 'purchase_order_no';
	type LineDraft = {
		/** The line as it stood when it was first changed here. */
		readonly from: Row;
		readonly set: { readonly [F in LineField]?: Value };
		readonly removed: boolean;
	};
	const isProduct = Schema.is(id_of('products'));
	const isPackaging = Schema.is(id_of('packagings'));
	const required: readonly LineField[] = ['quantity', 'unit_price'];
	let lineDrafts = $state.raw<Readonly<Record<string, LineDraft>>>({});
	let dateDrafts = $state.raw<
		Readonly<Record<string, { readonly from: Row; readonly date: PlainDate }>>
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
	const lineOperations = $derived<readonly LineOperation[]>([
		...savedLines.flatMap((line): LineOperation[] => {
			const draft = lineDrafts[line.id];
			if (!draft) return [];
			if (draft.removed) return [{ action: 'delete', id: line.id, revision: line.revision }];
			const fields = Object.keys(draft.set);
			const { group, ...set } = draft.set;
			return fields.length === 0
				? []
				: [
						{
							action: 'update',
							id: line.id,
							revision: revisionFor({ ...line }, draft.from, fields),
							set: { ...set, ...('group' in draft.set ? placed(group ?? null) : {}) }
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
			const draft = dateDrafts[group.id];
			return !draft || draft.date === group.estimated_delivery_date
				? []
				: [
						{
							action: 'update',
							id: group.id,
							revision: revisionFor({ ...group }, draft.from, ['estimated_delivery_date']),
							set: { estimated_delivery_date: draft.date }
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
						label: null,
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
		}
		for (const operation of form.children['lines'] ?? []) {
			if (operation.action === 'create') {
				const { values } = operation;
				const groupId = batchOf(values);
				if (!groupId) continue;
				draftLines.push({
					...blankLine(groupId),
					product: isProduct(values['product']) ? values['product'] : null,
					quantity: text(values['quantity']),
					unit_price: text(values['unit_price']),
					discount_pct: text(values['discount_pct']),
					tax_rate: text(values['tax_rate']),
					packaging: isPackaging(values['packaging']) ? values['packaging'] : null,
					purchase_order_no: text(values['purchase_order_no'])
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
				restoreDrafts();
				return;
			}
			if (lineInput) form.queue_children('lines', queued.lines);
			if (groupInput) form.queue_children('groups', queued.groups);
		}
	);
	watch(
		() => form,
		(owner) => {
			const clear = () => {
				lineDrafts = {};
				dateDrafts = {};
				removedGroups = [];
				duplicateDateError = null;
				emptyShown = false;
				if (mode === 'create') return;
				draftGroups = [];
				draftLines = [];
			};
			const stops = [
				owner.on_reset(clear),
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
							(mode === 'create' ||
								(!savedLines.some((line) => required.some((field) => incomplete(line, field))) &&
									!draftLines.some((line) => line.product === null || line.quantity.trim() === '')))
						);
					})
				)
			];
			return () => {
				for (const stop of stops) stop();
			};
		}
	);

	// Resolve product units/tax rates for unsaved draft lines in Create mode.
	const draftProductIds = $derived([
		...new Set(draftLines.flatMap((l) => (l.product ? [l.product] : [])))
	]);
	const draftProductsRead = $derived(
		draftProductIds.length > 0
			? ctx.query({
					products: {
						where: { id: { in: draftProductIds } },
						fields: ['unit', 'tax_rate', 'unit_price'],
						limit: draftProductIds.length
					}
				})
			: null
	);
	watch(
		[
			() => draftProductsRead?.current?.products.rows,
			() => isSales,
			() => draftLines.map((line) => [line.product, line.tax_rate, line.unit_price])
		],
		([rows, sales]) => {
			if (!rows) return;
			draftUnits = Object.fromEntries(rows.map((p) => [p.id, p.unit]));
			// Default tax rate on newly selected products without overwriting user-entered values.
			for (const line of draftLines) {
				if (!line.product || line.tax_rate !== '') continue;
				const found = rows.find((p) => p.id === line.product);
				if (found?.tax_rate != null) {
					line.tax_rate = plainDecimal(BigDecimal.fromStringUnsafe(String(found.tax_rate)));
				}
				if (sales && line.unit_price === '' && found?.unit_price != null) {
					line.unit_price = String(found.unit_price);
				}
			}
		}
	);

	// Keep latest batch date reported upward for `<Form derive={{ estimated_delivery_date }}>` and edit hint.
	const latestBatchDate = $derived.by<PlainDate | null>(() => {
		const dates =
			mode === 'create'
				? draftGroups.map((g) => g.estimated_delivery_date)
				: savedGroups.map(dateOf);
		if (dates.length === 0) return null;
		return [...dates].sort().at(-1) ?? null;
	});
	watch(
		() => latestBatchDate,
		(date) => on_latest_date(date)
	);

	const written = $derived.by((): OrderNow['written'] => {
		if (!isSales || (mode !== 'create' && !editing) || reading) return null;
		const onBatch = (groupId: Value) =>
			batches.find(({ id }) => id === groupId)?.date ??
			PlainDateCodec.parse(String(form.get('estimated_delivery_date') ?? '')) ??
			null;
		return {
			warehouse: form.id<'warehouses'>('warehouse'),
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
				...draftLines.flatMap(({ product, quantity, groupId }) => {
					const open = openOf({ quantity });
					return product === null || open === null
						? []
						: [{ id: null, product, open, date: onBatch(groupId) }];
				})
			]
		};
	});
	watch(
		() => written,
		(next) => on_written(next)
	);

	/** What a line being typed writes: blanks are left out. */
	function lineValues(line: DraftLine) {
		return {
			...(line.product ? { product: line.product } : {}),
			...(line.quantity.trim() !== '' ? { quantity: line.quantity } : {}),
			...(line.unit_price.trim() !== '' ? { unit_price: line.unit_price } : {}),
			...(line.discount_pct.trim() !== '' ? { discount_pct: line.discount_pct } : {}),
			...(line.tax_rate.trim() !== '' ? { tax_rate: line.tax_rate } : {}),
			...(line.packaging ? { packaging: line.packaging } : {}),
			...(isSales && line.purchase_order_no.trim() !== ''
				? { purchase_order_no: line.purchase_order_no.trim() }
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
				...(g.label ? { label: g.label } : {}),
				estimated_delivery_date: g.estimated_delivery_date
			};
		});
		const lineCreates = draftLines.flatMap((l) => {
			if (l.product === null || l.quantity.trim() === '') return [];
			const seq = seqByGroupId.get(l.groupId);
			return [
				{
					...(seq !== undefined ? { batch_sequence: seq } : {}),
					...lineValues(l)
				}
			];
		});
		return { groups: groupCreates, lines: lineCreates };
	});
	watch(
		() => (mode === 'create' ? draftWrites : null),
		(writes) => {
			if (!writes) return;
			form.set('groups', writes.groups);
			form.set('lines', writes.lines);
		}
	);

	// ── What the batch controls change: only what is typed here ──
	const shownGroups = $derived(savedGroups.filter((g) => !removedGroups.includes(g.id)));
	const takenDates = $derived([
		...shownGroups.map((g) => ({ id: g.id, date: dateOf(g) })),
		...draftGroups.map((g) => ({ id: g.id, date: g.estimated_delivery_date }))
	]);
	const nextFreeDate = (): PlainDate => {
		const taken = new Set<string>(takenDates.map((entry) => entry.date));
		const last = [...takenDates.map((entry) => entry.date)].sort().at(-1);
		let candidate = last && last >= day.today ? addDays(last, 7) : day.today;
		while (taken.has(candidate)) candidate = addDays(candidate, 1);
		return candidate;
	};

	function addBatch() {
		duplicateDateError = null;
		const added: DraftGroup = {
			id: new_id('order_groups'),
			sequence:
				Math.max(0, ...savedGroups.map((g) => g.sequence), ...draftGroups.map((g) => g.sequence)) +
				1,
			label: null,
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
		if (takenDates.some((entry) => entry.id !== groupId && entry.date === next)) {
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

	const blankLine = (groupId: Id<'order_groups'>): DraftLine => ({
		key: crypto.randomUUID(),
		groupId,
		product: null,
		quantity: '',
		unit_price: '',
		discount_pct: '0',
		tax_rate: '',
		packaging: null,
		purchase_order_no: ''
	});
	const addDraftLine = (groupId: Id<'order_groups'>) => {
		draftLines = [...draftLines, blankLine(groupId)];
	};

	const isExpanded = (groupId: string, index: number) => expandedIds[groupId] ?? index === 0;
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
	/** Every batch on screen, stored ones first, as a line may be moved between them. */
	const batches = $derived([
		...shownGroups.map((g) => ({ id: g.id, label: g.label, date: dateOf(g) })),
		...draftGroups.map((g) => ({ id: g.id, label: g.label, date: g.estimated_delivery_date }))
	]);
	const typing = $derived(editing || mode === 'create');
	const batchTitle = (label: string | null, index: number) =>
		label || ctx.t('orders.groups.batch_default', { index: index + 1 });

	/** The width of a batch's lines; each table's own, all alike. */
	let room = $state(0);
	const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
	/** A line's cell: its column in the table, or one field of the line's wrapped grid. */
	const cell = (stacked: boolean, table: string) => (stacked ? 'block min-w-0 p-0' : table);
	// the floor and its date on one line: two fields wide wherever a line has two (2 × 9rem, its gap and padding)
	const floorField = 'block min-w-0 p-0 @min-[20.25rem]:col-span-2';
</script>

<Stack gap="md">
	{#if duplicateDateError}
		<Alert.Root variant="destructive" size="sm">
			<Alert.Description>{duplicateDateError}</Alert.Description>
		</Alert.Root>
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
			<div class="h-7"></div>
			{#each { length: Math.min(Math.max(line_count, 1), 8) } as _, index (index)}
				<div class="flex h-8 items-center px-3"><div class="h-3 w-1/3 rounded bg-muted"></div></div>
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
			on_remove:
				typing && batches.length > 1 && added
					? () => removeDraftBatch(shown.id)
					: editing && batches.length > 1 && bare && groupInput?.delete
						? () => (removedGroups = [...removedGroups, shown.id])
						: null,
			on_add:
				mode === 'create' || (editing && changeable && lineInput?.create)
					? () => addDraftLine(shown.id)
					: null
		})}
	{/each}

	{#if ungroupedSavedLines.length > 0}
		<Surface tone="subtle" padding="none" radius="control" class="border border-border">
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

<!-- One batch: a single row naming it and its date, over its lines. -->
{#snippet batch(shown: {
	id: Id<'order_groups'>;
	index: number;
	label: string | null;
	date: PlainDate;
	bare: boolean;
	stored: readonly SavedLine[];
	drafted: readonly DraftLine[];
	on_date: ((next: Value) => void) | null;
	on_remove: (() => void) | null;
	on_add: (() => void) | null;
})}
	{@const open = isExpanded(shown.id, shown.index)}
	<Surface tone="card" padding="none" radius="control" class="border border-border">
		<div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1">
			<button
				type="button"
				class="inline-flex h-8 items-center gap-1.5 text-sm font-medium"
				aria-expanded={open}
				onclick={() => toggleExpanded(shown.id, shown.index)}
			>
				<Icon name={open ? 'lucide:chevron-down' : 'lucide:chevron-right'} class="size-4" />
				{batchTitle(shown.label, shown.index)}
			</button>
			{#if shown.date < day.today && shown.stored.some(isOpen)}
				<Badge variant="destructive">{ctx.t('orders.groups.late')}</Badge>
			{:else if stock && shown.stored.length > 0 && !shown.stored.some(isOpen)}
				<Badge variant="success">{ctx.t('component.order_balance_complete')}</Badge>
			{/if}
			<div class="ms-auto flex items-center gap-2 text-sm">
				<span class="text-xs text-muted-foreground">{dateFieldLabel}</span>
				{#if shown.on_date}
					<div class="w-40">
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
					<span class="tabular-nums">
						{format({ kind: 'date' }, shown.date, { locale: ctx.locale })}
					</span>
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
			</div>
		</div>
		{#if open}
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
		{/if}
	</Surface>
{/snippet}

{#snippet head(text: string, width: number, end = false)}
	<th
		class={end
			? 'px-2 py-1.5 text-right font-medium break-words'
			: 'px-2 py-1.5 font-medium break-words'}
		style:width={`${width}rem`}
	>
		{text}
	</th>
{/snippet}

<!-- A field's name over it, where a line's fields wrap: the table's heading names them otherwise. -->
{#snippet label(stacked: boolean, text: string)}
	{#if stacked}<span class="text-meta mb-1 block">{text}</span>{/if}
{/snippet}

<!-- The only list of an order's items: stored lines, then the ones being typed. -->
{#snippet lineTable(stored: readonly SavedLine[], drafted: readonly DraftLine[], unplaced: boolean)}
	{@const posted = stock && mode !== 'create'}
	{@const moving = editing && canEditLine('group') && (batches.length > 1 || unplaced)}
	{@const filled = (field: string) =>
		typing || stored.some((line) => !same(shownLine(line)[field], null))}
	{@const discounted =
		typing || stored.some((line) => Number(shownLine(line)['discount_pct'] ?? 0) !== 0)}
	{@const packed = filled('packaging')}
	{@const ordered = isSales && filled('purchase_order_no')}
	{@const floored = commercial && isSales && floors}
	{@const typed = drafted.length > 0}
	{@const edited = (field: LineField) => typed || canEditLine(field)}
	<!-- what each column takes as a table (rem; an editor more than its value, the product the rest): in less room than
	 the shown ones add up to, each line's fields wrap under their own labels, so nothing scrolls sideways -->
	{@const width = {
		product: typed ? 15 : 10.5,
		group: 10,
		quantity: edited('quantity') ? 8 : 7,
		posted: 7.5,
		unit_price: edited('unit_price') ? 11 : 8,
		floor: 13.5,
		delta: 8.5,
		discount_pct: edited('discount_pct') ? 5.5 : 4,
		tax_rate: edited('tax_rate') ? 5.5 : 4,
		total: 8.5,
		packaging: edited('packaging') ? 8.5 : 7,
		purchase_order_no: edited('purchase_order_no') ? 8 : 7,
		remove: typed || (editing && lineInput?.delete) ? 2.75 : 0.75
	}}
	{@const need =
		width.product +
		(moving ? width.group : 0) +
		width.quantity +
		(posted ? 2 * width.posted : 0) +
		(commercial
			? width.unit_price +
				(floored ? width.floor + width.delta : 0) +
				(discounted ? width.discount_pct : 0) +
				width.tax_rate +
				width.total
			: 0) +
		(packed ? width.packaging : 0) +
		(commercial && ordered ? width.purchase_order_no : 0) +
		width.remove}
	{@const stacked = room > 0 && room < need * rem}
	{@const row = stacked
		? 'relative grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] items-start gap-x-3 gap-y-2 border-t border-border/60 px-3 py-2.5 first:border-t-0'
		: 'border-t border-border/60'}
	{@const words = {
		group: ctx.t('models.order_lines.fields.group'),
		quantity: ctx.t('models.order_lines.fields.quantity'),
		posted: ctx.t('component.order_fulfilled'),
		open: ctx.t('component.order_line_balance'),
		unit_price: ctx.t('models.order_lines.fields.unit_price'),
		floor: ctx.t('component.pricing_floor_check'),
		delta: ctx.t('component.floor_delta'),
		discount_pct: ctx.t('models.order_lines.fields.discount_pct'),
		tax_rate: ctx.t('models.order_lines.fields.tax_rate'),
		total: ctx.t('models.order_lines.fields.total'),
		packaging: ctx.t('models.order_lines.fields.packaging'),
		purchase_order_no: ctx.t('models.order_lines.fields.purchase_order_no')
	}}
	<div
		class="border-t border-border"
		bind:clientWidth={room}
		data-order-lines={stacked ? 'stacked' : 'table'}
	>
		<table class={stacked ? 'block w-full text-sm' : 'w-full table-fixed text-sm'}>
			<thead class={stacked ? 'hidden' : undefined}>
				<tr class="text-left text-xs text-muted-foreground">
					<th class="py-1.5 ps-3 pe-2 font-medium break-words">
						{ctx.t('models.order_lines.fields.product')}
					</th>
					{#if moving}{@render head(words.group, width.group)}{/if}
					{@render head(words.quantity, width.quantity, true)}
					{#if posted}
						{@render head(words.posted, width.posted, true)}
						{@render head(words.open, width.posted, true)}
					{/if}
					{#if commercial}
						{@render head(words.unit_price, width.unit_price, true)}
						{#if floored}
							{@render head(words.floor, width.floor)}
							{@render head(words.delta, width.delta, true)}
						{/if}
						{#if discounted}
							{@render head(words.discount_pct, width.discount_pct, true)}
						{/if}
						{@render head(words.tax_rate, width.tax_rate, true)}
						{@render head(words.total, width.total, true)}
					{/if}
					{#if packed}{@render head(words.packaging, width.packaging)}{/if}
					{#if commercial && ordered}
						{@render head(words.purchase_order_no, width.purchase_order_no)}
					{/if}
					<th class="py-1.5 pe-3" style:width={`${width.remove}rem`}></th>
				</tr>
			</thead>
			<tbody class={stacked ? '@container block' : undefined}>
				{#each stored as line (line.id)}
					{@const now = shownLine(line)}
					{@const unit = displayUnit(line.unit, ctx.locale) || line.unit}
					<tr class={row}>
						<td class={stacked ? 'col-span-full block min-w-0 p-0 pe-10' : 'py-1.5 ps-3 pe-2'}>
							<ProductLink product={line.product} name={line.product_name} />
						</td>
						{#if moving}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.group)}
								<Combobox
									options={batches.map((g, i) => ({
										value: g.id,
										label: `${batchTitle(g.label, i)} · ${g.date}`
									}))}
									value={groupOf(line) === null ? null : String(groupOf(line))}
									on_change={(next) => {
										if (next) editLine(line, 'group', next);
									}}
								/>
							</td>
						{/if}
						<td class={cell(stacked, 'px-2 py-1.5 text-right tabular-nums')}>
							{@render label(stacked, words.quantity)}
							{#if canEditLine('quantity')}
								<div class="flex items-center gap-1.5">
									<UnitQuantityInput
										{ctx}
										value={now['quantity'] ?? null}
										unit={line.unit}
										dense
										disabled={form.pending}
										invalid={incomplete(line, 'quantity')}
										aria_label={words.quantity}
										on_change={(next) => editLine(line, 'quantity', next)}
									/>
									<span class="text-xs text-muted-foreground">{unit}</span>
								</div>
							{:else}
								{@render amount(now['quantity'] ?? null, line.unit)}
							{/if}
						</td>
						{#if posted}
							<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
								{@render label(stacked, words.posted)}
								{@render figure(now, 'posted')}
							</td>
							<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
								{@render label(stacked, words.open)}
								{@render figure(now, 'open')}
							</td>
						{/if}
						{#if commercial}
							<td class={cell(stacked, 'px-2 py-1.5 text-right tabular-nums')}>
								{@render label(stacked, words.unit_price)}
								{#if canEditLine('unit_price')}
									<UnitPriceInput
										{ctx}
										value={now['unit_price'] ?? null}
										unit={line.unit}
										{...currency ? { currency } : {}}
										dense
										disabled={form.pending}
										invalid={incomplete(line, 'unit_price')}
										on_change={(next) => editLine(line, 'unit_price', next)}
									/>
								{:else}
									<UnitPriceInput
										{ctx}
										value={now['unit_price'] ?? null}
										unit={line.unit}
										{...currency ? { currency } : {}}
										readonly
										dense
									/>
								{/if}
							</td>
							{#if floored}
								<td class={stacked ? floorField : 'px-2 py-1.5'}>
									{@render label(stacked, words.floor)}
									{@render figure(now, 'floor')}
								</td>
								<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
									{@render label(stacked, words.delta)}
									{@render figure(now, 'delta')}
								</td>
							{/if}
							{#if discounted}
								<td class={cell(stacked, 'px-2 py-1.5 text-right tabular-nums')}>
									{@render label(stacked, words.discount_pct)}
									{@render percent(line, now, 'discount_pct')}
								</td>
							{/if}
							<td class={cell(stacked, 'px-2 py-1.5 text-right tabular-nums')}>
								{@render label(stacked, words.tax_rate)}
								{@render percent(line, now, 'tax_rate')}
							</td>
							<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
								{@render label(stacked, words.total)}
								{@render figure(now, 'total')}
							</td>
						{/if}
						{#if packed}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.packaging)}
								{#if canEditLine('packaging')}
									<Picker
										{ctx}
										of="packagings"
										value={typeof now['packaging'] === 'string' ? now['packaging'] : null}
										disabled={form.pending}
										on_change={(next) => editLine(line, 'packaging', next)}
									/>
								{:else}
									<Show
										{ctx}
										kind={{ kind: 'ref', to: 'packagings' }}
										value={line.packaging}
										readonly
									/>
								{/if}
							</td>
						{/if}
						{#if commercial && ordered}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.purchase_order_no)}
								{#if canEditLine('purchase_order_no')}
									<Input
										aria-label={words.purchase_order_no}
										disabled={form.pending}
										value={String(now['purchase_order_no'] ?? '')}
										oninput={(event) =>
											editLine(line, 'purchase_order_no', event.currentTarget.value)}
									/>
								{:else}
									{now['purchase_order_no'] ?? '—'}
								{/if}
							</td>
						{/if}
						<td class={stacked ? 'absolute end-3 top-2.5 block p-0' : 'py-1.5 pe-3 text-right'}>
							{#if editing && lineInput?.delete && can_delete_line(now)}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={ctx.t('orders.groups.remove_line')}
									disabled={form.pending}
									onclick={() => removeLine(line)}
								>
									<Icon name="lucide:trash-2" class="size-3.5" />
								</Button>
							{/if}
						</td>
					</tr>
				{/each}
				{#each drafted as line (line.key)}
					{@const unit = line.product ? (draftUnits[line.product] ?? null) : null}
					{@const now: Row = {
						id: line.key,
						product: line.product,
						unit,
						currency: currency ?? null,
						quantity: line.quantity || null,
						unit_price: line.unit_price || null,
						discount_pct: line.discount_pct || null,
						tax_rate: line.tax_rate || null
					}}
					<tr class={row}>
						<td class={stacked ? 'col-span-full block min-w-0 p-0 pe-10' : 'py-1.5 ps-3 pe-2'}>
							<Picker
								{ctx}
								of="products"
								value={line.product}
								where={{ active: { eq: true } }}
								disabled={form.pending}
								on_change={(next) => {
									line.product = next;
									line.tax_rate = '';
								}}
							/>
						</td>
						{#if moving}<td class={stacked ? 'hidden' : 'px-2 py-1.5 text-muted-foreground'}>
								—
							</td>{/if}
						<td class={cell(stacked, 'px-2 py-1.5')}>
							{@render label(stacked, words.quantity)}
							<div class="flex items-center gap-1.5">
								<UnitQuantityInput
									{ctx}
									value={line.quantity}
									{unit}
									dense
									disabled={form.pending}
									aria_label={words.quantity}
									on_change={(next) => (line.quantity = text(next))}
								/>
								<span class="text-xs text-muted-foreground">
									{displayUnit(unit, ctx.locale) || '—'}
								</span>
							</div>
						</td>
						{#if posted}
							<td class={stacked ? 'hidden' : 'px-2 py-1.5 text-right text-muted-foreground'}>—</td>
							<td class={stacked ? 'hidden' : 'px-2 py-1.5 text-right text-muted-foreground'}>—</td>
						{/if}
						{#if commercial}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.unit_price)}
								<UnitPriceInput
									{ctx}
									value={line.unit_price}
									{unit}
									{...currency ? { currency } : {}}
									dense
									disabled={form.pending}
									on_change={(next) => (line.unit_price = text(next))}
								/>
							</td>
							{#if floored}
								<td class={stacked ? floorField : 'px-2 py-1.5'}>
									{@render label(stacked, words.floor)}
									{@render figure(now, 'floor')}
								</td>
								<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
									{@render label(stacked, words.delta)}
									{@render figure(now, 'delta')}
								</td>
							{/if}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.discount_pct)}
								<Input
									class="text-right tabular-nums"
									inputmode="decimal"
									aria-label={words.discount_pct}
									disabled={form.pending}
									bind:value={line.discount_pct}
								/>
							</td>
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.tax_rate)}
								<Input
									class="text-right tabular-nums"
									inputmode="decimal"
									aria-label={words.tax_rate}
									disabled={form.pending}
									bind:value={line.tax_rate}
								/>
							</td>
							<td class={cell(stacked, 'px-2 py-1.5 text-right')}>
								{@render label(stacked, words.total)}
								{@render figure(now, 'total')}
							</td>
						{/if}
						<td class={cell(stacked, 'px-2 py-1.5')}>
							{@render label(stacked, words.packaging)}
							<Picker
								{ctx}
								of="packagings"
								value={line.packaging}
								disabled={form.pending}
								on_change={(next) => (line.packaging = next)}
							/>
						</td>
						{#if commercial && isSales}
							<td class={cell(stacked, 'px-2 py-1.5')}>
								{@render label(stacked, words.purchase_order_no)}
								<Input
									aria-label={words.purchase_order_no}
									disabled={form.pending}
									bind:value={line.purchase_order_no}
								/>
							</td>
						{/if}
						<td class={stacked ? 'absolute end-3 top-2.5 block p-0' : 'py-1.5 pe-3 text-right'}>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label={ctx.t('orders.groups.remove_line')}
								disabled={form.pending}
								onclick={() => (draftLines = draftLines.filter((l) => l.key !== line.key))}
							>
								<Icon name="lucide:trash-2" class="size-3.5" />
							</Button>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/snippet}

{#snippet amount(value: Value, unit: string)}
	{@const shown = qtyToDisplay(value === null ? null : String(value), unit)}
	{shown === null
		? '—'
		: `${format({ kind: 'decimal', scale: Math.min(6, shown.split('.')[1]?.length ?? 0) }, shown, { locale: ctx.locale })} ${displayUnit(unit, ctx.locale) || unit}`}
{/snippet}

{#snippet percent(line: SavedLine, now: Row, field: 'discount_pct' | 'tax_rate')}
	{#if canEditLine(field)}
		<Input
			class="text-right tabular-nums"
			inputmode="decimal"
			aria-label={ctx.t(`models.order_lines.fields.${field}`)}
			disabled={form.pending}
			value={String(now[field] ?? '')}
			oninput={(event) => editLine(line, field, event.currentTarget.value)}
		/>
	{:else}
		<Show {ctx} kind={{ kind: 'decimal', scale: 2 }} value={now[field] ?? null} readonly />
	{/if}
{/snippet}
