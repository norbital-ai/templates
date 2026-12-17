<script lang="ts" module>
	import type { Id, PlainDate } from '@norbital-ai/fuselage';
	import type { Value } from '@norbital-ai/ui';

	export type DraftGroup = {
		readonly id: Id<'order_groups'>;
		sequence: number;
		label: string | null;
		estimated_delivery_date: PlainDate;
	};

	export type DraftLine = {
		readonly key: string;
		groupId: Id<'order_groups'>;
		product: Id<'products'> | null;
		quantity: string;
		unit_price: string;
		discount_pct: string;
		tax_rate: string;
		packaging: Id<'packagings'> | null;
		purchase_order_no: string;
		reserved: boolean;
		reservedOverridden: boolean;
	};

	/** What the order's form works out for a line: its pricing floor, distance from it, total, and stock posted or open. */
	export type LineFigure = 'floor' | 'delta' | 'total' | 'posted' | 'open';
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of, new_id, PlainDate as PlainDateCodec } from '@norbital-ai/fuselage';
	import { BigDecimal, Effect, Schema } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Checkbox,
		Combobox,
		Dialog,
		Editor,
		EmptyState,
		Icon,
		Input,
		Picker,
		Show,
		format,
		Tooltip,
		use_act,
		type FormState,
		type Row
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		addDays,
		computeOpenQty,
		DEFAULT_RESERVATION_WINDOW_DAYS,
		formatQty,
		isWithinReservationWindow
	} from '../../../lib/stock-reservations.js';
	import { displayUnit, plainDecimal, qtyToDisplay } from '../../../lib/unit-display.js';
	import UnitPriceInput from '../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../lib/ui/unit-quantity-input.svelte';

	let {
		ctx,
		form,
		mode,
		order_id,
		commercial,
		locked,
		shipment_editable,
		pricing_editable,
		can_add_lines,
		can_delete_line,
		figure,
		floors,
		stock,
		on_latest_date
	}: {
		ctx: PageContext;
		form: FormState;
		mode: 'create' | 'edit' | 'view';
		order_id: Id<'orders'> | null;
		commercial: boolean;
		locked: boolean;
		shipment_editable: boolean;
		pricing_editable: boolean;
		can_add_lines: boolean;
		can_delete_line: (line: Row) => boolean;
		figure: Snippet<[Row, LineFigure]>;
		/** The reader sees the pricing floors. */
		floors: boolean;
		/** The order is with Kingdee, which posts stock against its lines. */
		stock: boolean;
		on_latest_date: (date: PlainDate | null) => void;
	} = $props();

	const day = ctx.clock('day');
	const today = $derived(day.today);
	const isSales = $derived(form.get('direction') !== 'purchasing');
	const warehouseId = $derived(form.id<'warehouses'>('warehouse'));
	const currency = $derived(
		typeof form.get('currency') === 'string' && form.get('currency') !== ''
			? String(form.get('currency'))
			: undefined
	);
	const isSalesRepOnly = $derived(
		ctx.actor?.kind === 'member' &&
			!ctx.actor.admin &&
			!ctx.policies.includes('manager') &&
			ctx.policies.includes('sales')
	);

	const settingsRead = $derived(
		ctx.catalog?.commercial_settings
			? ctx.query({
					commercial_settings: {
						...(ctx.catalog.commercial_settings.output === 'logistics'
							? { output: 'logistics' as const }
							: {}),
						where: { code: { eq: 'default' } },
						fields: ['reservation_window_days'],
						limit: 1
					}
				})
			: null
	);
	const windowDays = $derived(
		settingsRead?.current?.commercial_settings.rows[0]?.reservation_window_days ??
			DEFAULT_RESERVATION_WINDOW_DAYS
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
						fields: ['order', 'sequence', 'label', 'estimated_delivery_date', 'notes', 'revision'],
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
										'order',
										'group',
										'product',
										'product_code',
										'product_name',
										'unit',
										'quantity',
										'shipped_quantity',
										'open_qty',
										'line_closed',
										'reserved',
										'reserve_on_approve',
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
										'order',
										'group',
										'product',
										'product_code',
										'product_name',
										'unit',
										'quantity',
										'shipped_quantity',
										'open_qty',
										'line_closed',
										'reserved',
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

	const savedGroups = $derived(storedGroupsRead?.current?.order_groups.rows ?? []);
	const savedLines = $derived(storedLinesRead?.current?.order_lines.rows ?? []);

	// ── Create-mode draft batches & lines (submitted atomically via Form `acts` + `create_id`) ──
	let draftGroups = $state<DraftGroup[]>([
		{
			id: new_id('order_groups'),
			sequence: 1,
			label: null,
			estimated_delivery_date: day.today
		}
	]);
	let draftLines = $state<DraftLine[]>([]);
	let expandedIds = $state<Record<string, boolean>>({});
	let draftProductsMap = $state<Record<string, { unit: string | null; tax_rate: string | null }>>(
		{}
	);
	let duplicateDateError = $state<string | null>(null);

	// Reset local create state whenever entering Create mode.
	let lastMode = mode;
	$effect(() => {
		if (mode === 'create' && lastMode !== 'create') {
			const gId = new_id('order_groups');
			draftGroups = [{ id: gId, sequence: 1, label: null, estimated_delivery_date: day.today }];
			draftLines = [];
			expandedIds = { [gId]: true };
			duplicateDateError = null;
		}
		// a created order's lines are stored now: kept here, Edit would add them again
		if (mode !== 'create' && lastMode === 'create') draftLines = [];
		lastMode = mode;
	});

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
	const editing = $derived(mode === 'edit' && !locked);
	const lineInput = $derived(editing ? form.spec.children?.['lines'] : undefined);
	const groupInput = $derived(editing ? form.spec.children?.['groups'] : undefined);
	const canEditLine = (field: LineField) =>
		pricing_editable && lineInput?.update?.columns.includes(field) === true;
	const same = (a: Value | undefined, b: Value | undefined) =>
		(a === null || a === undefined ? '' : String(a)) ===
		(b === null || b === undefined ? '' : String(b));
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
	const lineOperations = $derived<readonly LineOperation[]>([
		...savedLines.flatMap((line): LineOperation[] => {
			const draft = lineDrafts[line.id];
			if (!draft) return [];
			if (draft.removed)
				return [{ action: 'delete' as const, id: line.id, revision: line.revision }];
			const fields = Object.keys(draft.set);
			return fields.length === 0
				? []
				: [
						{
							action: 'update' as const,
							id: line.id,
							revision: revisionFor({ ...line }, draft.from, fields),
							set: draft.set
						}
					];
		}),
		...draftLines.map((line) => ({
			action: 'create' as const,
			values: {
				group: line.groupId,
				...lineValues(
					line,
					savedGroups.find((g) => g.id === line.groupId)
				)
			}
		}))
	]);
	const groupOperations = $derived(
		savedGroups.flatMap((group) => {
			const draft = dateDrafts[group.id];
			return !draft || draft.date === group.estimated_delivery_date
				? []
				: [
						{
							action: 'update' as const,
							id: group.id,
							revision: revisionFor({ ...group }, draft.from, ['estimated_delivery_date']),
							set: { estimated_delivery_date: draft.date }
						}
					];
		})
	);
	/** A draft the form restored brings back what it had queued for the batches and lines. */
	function restoreDrafts() {
		const text = (value: Value | undefined) =>
			value === null || value === undefined ? '' : String(value);
		for (const operation of form.children['groups'] ?? []) {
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
				const group = savedGroups.find((g) => g.id === values['group']);
				if (!group) continue;
				draftLines.push({
					...blankLine(group.id, group.estimated_delivery_date),
					product: isProduct(values['product']) ? values['product'] : null,
					quantity: text(values['quantity']),
					unit_price: text(values['unit_price']),
					discount_pct: text(values['discount_pct']),
					tax_rate: text(values['tax_rate']),
					packaging: isPackaging(values['packaging']) ? values['packaging'] : null,
					purchase_order_no: text(values['purchase_order_no']),
					reserved: values['reserved'] === true,
					reservedOverridden: true
				});
				continue;
			}
			const line = savedLines.find((l) => l.id === operation.id);
			if (!line) continue;
			lineDrafts = {
				...lineDrafts,
				[line.id]: {
					from: { ...line, revision: operation.revision },
					set: operation.action === 'update' ? operation.set : {},
					removed: operation.action === 'delete'
				}
			};
		}
	}
	let restored = false;
	$effect(() => {
		if (!editing) restored = false;
		if (!editing || !storedGroupsRead?.current || !storedLinesRead?.current) return;
		const lines = lineOperations;
		const groups = groupOperations;
		untrack(() => {
			if (!restored) {
				restored = true;
				restoreDrafts();
				return;
			}
			if (lineInput) form.queue_children('lines', lines);
			if (groupInput) form.queue_children('groups', groups);
		});
	});
	$effect(() => {
		const owner = form;
		const clear = () => {
			lineDrafts = {};
			dateDrafts = {};
			if (mode !== 'create') draftLines = [];
		};
		const stops = [
			owner.on_reset(clear),
			owner.before_outcome((outcome) => {
				if (outcome.kind === 'committed' || outcome.kind === 'pending_approval') clear();
			}),
			owner.before_submit(() =>
				Effect.sync(
					() =>
						mode === 'create' ||
						(!savedLines.some((line) => required.some((field) => incomplete(line, field))) &&
							!draftLines.some((line) => line.product === null || line.quantity.trim() === ''))
				)
			)
		];
		return () => {
			for (const stop of stops) stop();
		};
	});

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
	$effect(() => {
		const rows = draftProductsRead?.current?.products.rows;
		if (!rows) return;
		const next: Record<string, { unit: string | null; tax_rate: string | null }> = {};
		for (const p of rows) next[p.id] = { unit: p.unit, tax_rate: p.tax_rate };
		draftProductsMap = next;
		// Default tax rate on newly selected products without overwriting user-entered values.
		for (const line of draftLines) {
			if (!line.product || line.tax_rate !== '') continue;
			const found = rows.find((p) => p.id === line.product);
			if (found?.tax_rate != null) {
				line.tax_rate = plainDecimal(BigDecimal.fromStringUnsafe(String(found.tax_rate)));
			}
			if (isSales && line.unit_price === '' && found?.unit_price != null) {
				line.unit_price = String(found.unit_price);
			}
		}
	});

	// Keep latest batch date reported upward for `<Form derive={{ estimated_delivery_date }}>` and edit hint.

	const latestBatchDate = $derived.by<PlainDate | null>(() => {
		const dates =
			mode === 'create'
				? draftGroups.map((g) => g.estimated_delivery_date)
				: savedGroups.map(dateOf);
		if (dates.length === 0) return null;
		return [...dates].sort().at(-1) ?? null;
	});
	$effect(() => {
		on_latest_date(latestBatchDate);
	});

	/** What a line being typed writes: blanks are left out, and only a batch due soon reserves stock. */
	function lineValues(
		line: DraftLine,
		group: { readonly estimated_delivery_date: PlainDate } | undefined
	) {
		return {
			...(line.product ? { product: line.product } : {}),
			...(line.quantity.trim() !== '' ? { quantity: line.quantity } : {}),
			...(line.unit_price.trim() !== '' ? { unit_price: line.unit_price } : {}),
			...(line.discount_pct.trim() !== '' ? { discount_pct: line.discount_pct } : {}),
			...(line.tax_rate.trim() !== '' ? { tax_rate: line.tax_rate } : {}),
			...(line.packaging ? { packaging: line.packaging } : {}),
			...(isSales && line.purchase_order_no.trim() !== ''
				? { purchase_order_no: line.purchase_order_no.trim() }
				: {}),
			reserved:
				isSales &&
				Boolean(warehouseId) &&
				line.reserved &&
				group !== undefined &&
				isWithinReservationWindow(group.estimated_delivery_date, today, windowDays)
		};
	}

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
					...lineValues(
						l,
						draftGroups.find((g) => g.id === l.groupId)
					)
				}
			];
		});
		return { groups: groupCreates, lines: lineCreates };
	});
	$effect(() => {
		if (mode !== 'create') return;
		const { groups, lines } = draftWrites;
		// the form reads a value it is given: tracked, this would answer its own write for ever
		untrack(() => {
			form.set('groups', groups);
			form.set('lines', lines);
		});
	});

	// ── Actions (Create & Edit modes) ──
	const action = use_act(ctx);
	const nextFreeDate = (existing: readonly PlainDate[]): PlainDate => {
		const taken = new Set<string>(existing);
		const last = [...existing].sort().at(-1);
		let candidate = last ? addDays(last, 7) : today;
		while (taken.has(candidate)) candidate = addDays(candidate, 1);
		return candidate;
	};

	function addBatch() {
		duplicateDateError = null;
		if (mode === 'create') {
			const gId = new_id('order_groups');
			const nextDate = nextFreeDate(draftGroups.map((g) => g.estimated_delivery_date));
			draftGroups = [
				...draftGroups,
				{
					id: gId,
					sequence: draftGroups.length + 1,
					label: null,
					estimated_delivery_date: nextDate
				}
			];
			expandedIds = { ...expandedIds, [gId]: true };
			return;
		}
		if (!order_id) return;
		const nextDate = nextFreeDate(savedGroups.map((g) => g.estimated_delivery_date));
		action.run(
			ctx.act({
				'order_groups.create': [
					{
						order: order_id,
						sequence: savedGroups.length + 1,
						estimated_delivery_date: nextDate
					}
				]
			})
		);
	}

	function removeDraftBatch(groupId: Id<'order_groups'>) {
		if (draftGroups.length <= 1) return;
		const remaining = draftGroups.filter((g) => g.id !== groupId);
		const fallback = remaining[0]?.id;
		if (!fallback) return;
		draftLines = draftLines.map((l) => (l.groupId === groupId ? { ...l, groupId: fallback } : l));
		draftGroups = remaining.map((g, i) => ({ ...g, sequence: i + 1 }));
	}

	function updateDraftGroupDate(groupId: Id<'order_groups'>, nextRaw: Value) {
		const next = typeof nextRaw === 'string' ? PlainDateCodec.parse(nextRaw) : undefined;
		if (!next) return;
		if (draftGroups.some((g) => g.id !== groupId && g.estimated_delivery_date === next)) {
			duplicateDateError = ctx.t('orders.groups.duplicate_date');
			return;
		}
		duplicateDateError = null;
		const inWindow = isWithinReservationWindow(next, today, windowDays);
		draftGroups = draftGroups.map((g) =>
			g.id === groupId ? { ...g, estimated_delivery_date: next } : g
		);
		// Reactive line `reserved` derivation watching ONLY batch date (never live stock ticks!).
		draftLines = draftLines.map((l) => {
			if (l.groupId !== groupId) return l;
			if (!inWindow) return { ...l, reserved: false };
			if (!l.reservedOverridden && isSales && Boolean(warehouseId)) {
				return { ...l, reserved: true };
			}
			return l;
		});
	}

	const blankLine = (groupId: Id<'order_groups'>, due: PlainDate): DraftLine => ({
		key: crypto.randomUUID(),
		groupId,
		product: null,
		quantity: '',
		unit_price: '',
		discount_pct: '0',
		tax_rate: '',
		packaging: null,
		purchase_order_no: '',
		reserved: isSales && Boolean(warehouseId) && isWithinReservationWindow(due, today, windowDays),
		reservedOverridden: false
	});
	const addDraftLine = (groupId: Id<'order_groups'>, due: PlainDate) => {
		draftLines = [...draftLines, blankLine(groupId, due)];
	};

	function updateSavedGroupDate(group: (typeof savedGroups)[number], nextRaw: Value) {
		const next = typeof nextRaw === 'string' ? PlainDateCodec.parse(nextRaw) : undefined;
		if (!next) return;
		if (savedGroups.some((g) => g.id !== group.id && dateOf(g) === next)) {
			duplicateDateError = ctx.t('orders.groups.duplicate_date');
			return;
		}
		duplicateDateError = null;
		dateDrafts = {
			...dateDrafts,
			[group.id]: { from: dateDrafts[group.id]?.from ?? { ...group }, date: next }
		};
	}

	function deleteSavedGroup(group: (typeof savedGroups)[number]) {
		action.run(
			ctx.act({
				'order_groups.delete': [{ target: { id: group.id, revision: group.revision } }]
			})
		);
	}

	// Direct pure reservation toggle (exempt from manager approval for Sales on own SO and Manager on any SO!).
	function toggleSavedLineReserve(line: (typeof savedLines)[number], nextReserved: boolean) {
		action.run(
			ctx.act({
				'order_lines.update': [
					{ target: { id: line.id, revision: line.revision }, set: { reserved: nextReserved } }
				]
			})
		);
	}

	// Add line modal for saved orders (scoped to a chosen batch).
	let addLineGroupId = $state<Id<'order_groups'> | null>(null);
	let newLineProduct = $state<Id<'products'> | null>(null);
	let newLineQty = $state('');
	let newLinePrice = $state('');
	let newLineTax = $state('');
	let newLineReserve = $state(true);

	function openAddSavedLine(group: (typeof savedGroups)[number]) {
		addLineGroupId = group.id;
		newLineProduct = null;
		newLineQty = '';
		newLinePrice = '';
		newLineTax = '';
		newLineReserve =
			isSales &&
			Boolean(warehouseId) &&
			isWithinReservationWindow(group.estimated_delivery_date, today, windowDays);
	}

	function submitAddSavedLine() {
		if (!order_id || !addLineGroupId || !newLineProduct || !newLineQty.trim()) return;
		const grp = savedGroups.find((g) => g.id === addLineGroupId);
		const inWindow =
			grp !== undefined &&
			isWithinReservationWindow(grp.estimated_delivery_date, today, windowDays);
		const targetGroup = addLineGroupId;
		action.run(
			ctx
				.act({
					'order_lines.create': [
						{
							order: order_id,
							group: targetGroup,
							product: newLineProduct,
							quantity: newLineQty,
							...(newLinePrice.trim() !== '' ? { unit_price: newLinePrice } : {}),
							...(newLineTax.trim() !== '' ? { tax_rate: newLineTax } : {}),
							reserved: isSales && Boolean(warehouseId) && inWindow && newLineReserve
						}
					]
				})
				.pipe(
					Effect.tap(() =>
						Effect.sync(() => {
							addLineGroupId = null;
						})
					)
				)
		);
	}

	// ── Inline `[Split]` Dialog (atomic net-0 pool delta across the whole act!) ──
	type SplitState = {
		readonly line: (typeof savedLines)[number];
		readonly maxOpen: BigDecimal.BigDecimal;
		readonly currentDate: PlainDate | null;
	};
	let splitModal = $state<SplitState | null>(null);
	let splitQty = $state('');
	let splitTargetChoice = $state<string>('__new__');
	let splitNewDate = $state<PlainDate>(day.today);
	let splitError = $state<string | null>(null);

	function openSplitModal(line: (typeof savedLines)[number]) {
		const maxOpen = computeOpenQty({
			quantity: line.quantity,
			shipped_quantity: line.shipped_quantity,
			line_closed: line.line_closed
		});
		if (!BigDecimal.isPositive(maxOpen)) return;
		const currentGroup = savedGroups.find((g) => g.id === line.group);
		const otherGroups = savedGroups.filter((g) => g.id !== line.group);
		splitModal = {
			line,
			maxOpen,
			currentDate: currentGroup?.estimated_delivery_date ?? null
		};
		splitQty = '';
		splitTargetChoice = otherGroups[0]?.id ?? '__new__';
		splitNewDate = nextFreeDate(savedGroups.map((g) => g.estimated_delivery_date));
		splitError = null;
	}

	function confirmSplit() {
		if (!splitModal || !order_id) return;
		const { line, maxOpen, currentDate } = splitModal;
		const parsed = BigDecimal.fromString(splitQty.trim());
		if (
			parsed._tag === 'None' ||
			!BigDecimal.isPositive(parsed.value) ||
			!BigDecimal.isLessThan(parsed.value, maxOpen)
		) {
			splitError = ctx.t('orders.groups.split_invalid_qty');
			return;
		}
		const moveQty = parsed.value;
		const remainingQty = BigDecimal.subtract(BigDecimal.fromStringUnsafe(line.quantity), moveQty);
		const isNewGroup = splitTargetChoice === '__new__';
		const targetDate = isNewGroup
			? splitNewDate
			: (savedGroups.find((g) => g.id === splitTargetChoice)?.estimated_delivery_date ?? null);
		if (!targetDate || targetDate === currentDate) {
			splitError = ctx.t('orders.groups.split_invalid_date');
			return;
		}
		if (isNewGroup && savedGroups.some((g) => g.estimated_delivery_date === targetDate)) {
			splitError = ctx.t('orders.groups.duplicate_date');
			return;
		}
		splitError = null;

		const existingTarget = isNewGroup
			? undefined
			: savedGroups.find((g) => g.id === splitTargetChoice);
		const targetGroupId = isNewGroup ? new_id('order_groups') : existingTarget?.id;
		if (!targetGroupId) return;
		const targetWithinWindow = isWithinReservationWindow(targetDate, today, windowDays);
		const carryReserved = isSales && line.reserved && targetWithinWindow && Boolean(warehouseId);

		const newLinePayload = {
			order: order_id,
			group: targetGroupId,
			product: line.product,
			quantity: formatQty(moveQty),
			...('unit_price' in line && line.unit_price ? { unit_price: line.unit_price } : {}),
			...('discount_pct' in line && line.discount_pct ? { discount_pct: line.discount_pct } : {}),
			...('tax_rate' in line && line.tax_rate ? { tax_rate: line.tax_rate } : {}),
			...(line.packaging ? { packaging: line.packaging } : {}),
			...('purchase_order_no' in line && line.purchase_order_no
				? { purchase_order_no: line.purchase_order_no }
				: {}),
			reserved: carryReserved
		};

		// Single atomic `ctx.act`: net pool delta is 0t when splitting a reserved line within 7d!
		action.run(
			ctx
				.act({
					...(isNewGroup
						? {
								'order_groups.create': [
									{
										id: targetGroupId,
										order: order_id,
										sequence: savedGroups.length + 1,
										estimated_delivery_date: targetDate
									}
								]
							}
						: {}),
					'order_lines.update': [
						{
							target: { id: line.id, revision: line.revision },
							set: { quantity: formatQty(remainingQty) }
						}
					],
					'order_lines.create': [newLinePayload]
				})
				.pipe(
					Effect.tap(() =>
						Effect.sync(() => {
							splitModal = null;
						})
					)
				)
		);
	}

	const isExpanded = (groupId: string, index: number) => expandedIds[groupId] ?? index === 0;
	const toggleExpanded = (groupId: string, index: number) => {
		expandedIds = { ...expandedIds, [groupId]: !isExpanded(groupId, index) };
	};

	const canToggleReserveDirectly = $derived(
		mode !== 'create' &&
			isSales &&
			!locked &&
			Boolean(ctx.catalog?.order_lines?.update) &&
			ctx.actor?.kind === 'member' &&
			(ctx.actor.admin || ctx.policies.includes('manager') || ctx.policies.includes('sales'))
	);

	const dateFieldLabel = $derived(
		ctx.t(
			isSales ? 'orders.groups.estimated_delivery_date' : 'orders.groups.estimated_arrival_date'
		)
	);

	/** A line with goods left to ship: a delivered or closed one holds no stock. */
	const isOpen = (line: (typeof savedLines)[number]) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(line.open_qty ?? '0'));
	const ungroupedSavedLines = $derived(
		mode === 'create'
			? []
			: savedLines.filter((l) => groupOf(l) === null && !lineDrafts[l.id]?.removed)
	);

	// Build unified flow pills for 2+ batches.
	const flowBatches = $derived.by(() => {
		if (mode === 'create') {
			return [...draftGroups]
				.sort((a, b) => a.estimated_delivery_date.localeCompare(b.estimated_delivery_date))
				.map((g, i) => {
					const gLines = draftLines.filter((l) => l.groupId === g.id);
					const inWindow = isWithinReservationWindow(g.estimated_delivery_date, today, windowDays);
					const reservedCount = gLines.filter((l) => l.reserved && inWindow).length;
					return {
						id: g.id,
						index: i + 1,
						date: g.estimated_delivery_date,
						count: gLines.length,
						openCount: gLines.length,
						reservedCount,
						inWindow
					};
				});
		}
		return savedGroups.map((g, i) => {
			const gLines = savedLines.filter((l) => groupOf(l) === g.id && !lineDrafts[l.id]?.removed);
			const inWindow = isWithinReservationWindow(dateOf(g), today, windowDays);
			const open = gLines.filter(isOpen);
			return {
				id: g.id,
				index: i + 1,
				date: dateOf(g),
				count: gLines.length,
				openCount: open.length,
				reservedCount: open.filter((l) => l.reserved).length,
				inWindow
			};
		});
	});
</script>

<Stack gap="md">
	{#if duplicateDateError}
		<Alert.Root variant="destructive" size="sm">
			<Alert.Description>{duplicateDateError}</Alert.Description>
		</Alert.Root>
	{/if}

	<!-- Delivery Flow Strip (shown when order splits across 2+ dated batches) -->
	{#if flowBatches.length >= 2}
		<Surface tone="subtle" padding="sm" radius="control">
			<Cluster align="center" gap="sm">
				<span class="text-xs font-medium text-muted-foreground">
					{ctx.t('orders.groups.delivery_flow')}:
				</span>
				{#each flowBatches as batch, idx (batch.id)}
					{#if idx > 0}
						<Icon name="lucide:arrow-right" class="size-3.5 text-muted-foreground" />
					{/if}
					<button
						type="button"
						class="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface-card px-2 py-1 text-xs transition-colors hover:bg-surface-hover"
						onclick={() => (expandedIds = { ...expandedIds, [batch.id]: true })}
					>
						<span class="font-medium">({batch.index})</span>
						<span class="tabular-nums">{batch.date}</span>
						<span class="text-muted-foreground">· {batch.count}</span>
						{#if isSales && batch.openCount > 0}
							{#if !batch.inWindow}
								<Badge variant="warning">{ctx.t('orders.groups.projected_warn')}</Badge>
							{:else if batch.reservedCount === batch.openCount}
								<Badge variant="success">{batch.reservedCount}/{batch.openCount}</Badge>
							{:else}
								<Badge variant="warning">{batch.reservedCount}/{batch.openCount}</Badge>
							{/if}
						{/if}
					</button>
				{/each}
			</Cluster>
		</Surface>
	{/if}

	{#if mode === 'create'}
		{#each draftGroups as group, idx (group.id)}
			{@const gLines = draftLines.filter((l) => l.groupId === group.id)}
			{@const inWindow = isWithinReservationWindow(
				group.estimated_delivery_date,
				today,
				windowDays
			)}
			{@const unreservedCount = gLines.filter(
				(l) => !(l.reserved && inWindow && Boolean(warehouseId))
			).length}
			{#snippet badge()}
				{#if isSales}
					{#if !inWindow}
						<Badge variant="warning">
							{ctx.t('orders.groups.outside_window', { days: windowDays })}
						</Badge>
					{:else if unreservedCount > 0}
						<Badge variant="warning">
							{ctx.t('orders.groups.unreserved_count', { count: unreservedCount })}
						</Badge>
					{:else if gLines.length > 0}
						<Badge variant="success">{ctx.t('orders.groups.all_reserved')}</Badge>
					{:else}
						<Badge variant="outline">
							{ctx.t('orders.groups.within_window', { days: windowDays })}
						</Badge>
					{/if}
				{/if}
			{/snippet}
			{@render batch({
				id: group.id,
				index: idx,
				title: group.label,
				date: group.estimated_delivery_date,
				badge,
				stored: [],
				drafted: gLines,
				on_date: (next) => updateDraftGroupDate(group.id, next),
				on_remove: draftGroups.length > 1 ? () => removeDraftBatch(group.id) : null,
				on_add: () => addDraftLine(group.id, group.estimated_delivery_date)
			})}
		{/each}
	{:else}
		{#if savedGroups.length === 0 && savedLines.length === 0}
			<EmptyState title={ctx.t('orders.groups.empty_lines')} />
		{/if}
		{#each savedGroups as group, idx (group.id)}
			{@const due = dateOf(group)}
			{@const gLines = savedLines.filter(
				(l) => groupOf(l) === group.id && !lineDrafts[l.id]?.removed
			)}
			{@const added = draftLines.filter((l) => l.groupId === group.id)}
			{@const inWindow = isWithinReservationWindow(due, today, windowDays)}
			{@const unreservedCount = gLines.filter((l) => !l.reserved && isOpen(l)).length}
			{#snippet badge()}
				{#if isSales}
					{#if !inWindow && (gLines.length === 0 || gLines.some(isOpen))}
						<Badge variant="warning">{ctx.t('orders.groups.projected_outside')}</Badge>
					{:else if unreservedCount > 0}
						<Badge variant="warning">
							{ctx.t('orders.groups.unreserved_count', { count: unreservedCount })}
						</Badge>
					{:else if gLines.length > 0}
						<Badge variant="success">
							{ctx.t(
								gLines.some(isOpen)
									? 'orders.groups.all_reserved'
									: 'component.order_balance_complete'
							)}
						</Badge>
					{/if}
				{/if}
			{/snippet}
			{@render batch({
				id: group.id,
				index: idx,
				title: group.label,
				date: due,
				badge,
				stored: gLines,
				drafted: added,
				on_date:
					shipment_editable && groupInput?.update?.columns.includes('estimated_delivery_date')
						? (next) => updateSavedGroupDate(group, next)
						: null,
				on_remove:
					editing &&
					gLines.length === 0 &&
					added.length === 0 &&
					savedGroups.length > 1 &&
					Boolean(ctx.catalog?.order_groups?.delete)
						? () => deleteSavedGroup(group)
						: null,
				on_add:
					!can_add_lines || locked
						? null
						: editing
							? lineInput?.create
								? () => addDraftLine(group.id, due)
								: null
							: ctx.catalog?.order_lines?.create
								? () => openAddSavedLine(group)
								: null
			})}
		{/each}

		{#if ungroupedSavedLines.length > 0}
			<Surface tone="subtle" padding="none" radius="control" class="border border-border">
				<div class="px-3 py-1.5 text-sm font-medium">
					{ctx.t('orders.groups.unassigned_batch')}
				</div>
				{@render lineTable(ungroupedSavedLines, [], null)}
			</Surface>
		{/if}
	{/if}

	{#if mode === 'create' || (can_add_lines && shipment_editable && !locked && Boolean(ctx.catalog?.order_groups?.create))}
		<Inline align="center" gap="sm">
			<Button
				type="button"
				variant="outline"
				disabled={form.pending || action.pending}
				onclick={addBatch}
			>
				<Icon name="lucide:calendar-plus" class="size-3.5" />
				{ctx.t('orders.groups.add_batch')}
			</Button>
			{#if mode === 'create' && isSalesRepOnly}
				<span class="text-xs text-muted-foreground">
					{ctx.t('orders.groups.reserve_approval_hint')}
				</span>
			{/if}
		</Inline>
	{/if}
</Stack>

<!-- One batch: a single row naming it, its stock and its date, over its lines. -->
{#snippet batch(shown: {
	id: Id<'order_groups'>;
	index: number;
	title: string | null;
	date: PlainDate;
	badge: Snippet;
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
				{shown.title || ctx.t('orders.groups.batch_default', { index: shown.index + 1 })}
			</button>
			{@render shown.badge()}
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
						disabled={form.pending || action.pending}
						onclick={shown.on_remove}
						aria-label={ctx.t('orders.groups.remove_batch')}
					>
						<Icon name="lucide:trash-2" class="size-4" />
					</Button>
				{/if}
			</div>
		</div>
		{#if open}
			{#if shown.stored.length + shown.drafted.length === 0}
				<p class="border-t border-border px-3 py-2 text-sm text-muted-foreground">
					{ctx.t('orders.groups.empty_lines')}
				</p>
			{:else}
				{@render lineTable(shown.stored, shown.drafted, shown.date)}
			{/if}
			{#if shown.on_add}
				<div class="border-t border-border px-1.5 py-1">
					<Button
						type="button"
						variant="ghost"
						disabled={form.pending || action.pending}
						onclick={shown.on_add}
					>
						<Icon name="lucide:plus" class="size-3.5" />
						{ctx.t('orders.groups.add_line')}
					</Button>
				</div>
			{/if}
		{/if}
	</Surface>
{/snippet}

{#snippet head(text: string, end = false)}
	<th class={end ? 'px-2 py-1.5 text-right font-medium' : 'px-2 py-1.5 font-medium'}>{text}</th>
{/snippet}

{#snippet reservation(status: 'reserved' | 'on_approval' | 'projected' | 'unreserved' | null)}
	{#if status === 'reserved'}
		<Badge variant="success">{ctx.t('orders.groups.reserved_badge')}</Badge>
	{:else if status === 'on_approval'}
		<Badge variant="info">{ctx.t('orders.groups.reserve_on_approve_badge')}</Badge>
	{:else if status === 'projected'}
		<Badge variant="warning">{ctx.t('orders.groups.projected_warn')}</Badge>
	{:else if status === 'unreserved'}
		<Badge variant="warning">{ctx.t('orders.groups.unreserved_warn')}</Badge>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

<!-- The only list of an order's items: stored lines, then the ones being typed. -->
{#snippet lineTable(
	stored: readonly SavedLine[],
	drafted: readonly DraftLine[],
	due: PlainDate | null
)}
	{@const inWindow = due !== null && isWithinReservationWindow(due, today, windowDays)}
	{@const canReserve = isSales && inWindow && Boolean(warehouseId)}
	{@const typing = editing || mode === 'create'}
	{@const posted = stock && mode !== 'create'}
	{@const moving = editing && canEditLine('group') && (savedGroups.length > 1 || due === null)}
	{@const filled = (field: string) =>
		typing || stored.some((line) => !same(shownLine(line)[field], null))}
	{@const discounted =
		typing || stored.some((line) => Number(shownLine(line)['discount_pct'] ?? 0) !== 0)}
	{@const packed = filled('packaging')}
	{@const ordered = isSales && filled('purchase_order_no')}
	<div class="overflow-x-auto border-t border-border">
		<table class="w-full text-sm">
			<thead>
				<tr class="text-left text-xs text-muted-foreground">
					<th class="py-1.5 ps-3 pe-2 font-medium">
						{ctx.t('models.order_lines.fields.product')}
					</th>
					{#if moving}{@render head(ctx.t('models.order_lines.fields.group'))}{/if}
					{@render head(ctx.t('models.order_lines.fields.quantity'), true)}
					{#if posted}
						{@render head(ctx.t('component.order_fulfilled'), true)}
						{@render head(ctx.t('component.order_line_balance'), true)}
					{/if}
					{#if commercial}
						{@render head(ctx.t('models.order_lines.fields.unit_price'), true)}
						{#if isSales && floors}
							{@render head(ctx.t('component.pricing_floor_check'))}
							{@render head(ctx.t('component.floor_delta'), true)}
						{/if}
						{#if discounted}
							{@render head(ctx.t('models.order_lines.fields.discount_pct'), true)}
						{/if}
						{@render head(ctx.t('models.order_lines.fields.tax_rate'), true)}
						{@render head(ctx.t('models.order_lines.fields.total'), true)}
					{/if}
					{#if packed}{@render head(ctx.t('models.order_lines.fields.packaging'))}{/if}
					{#if commercial && ordered}
						{@render head(ctx.t('models.order_lines.fields.purchase_order_no'))}
					{/if}
					{#if isSales}{@render head(ctx.t('orders.groups.reserve'))}{/if}
					<th class="w-0 py-1.5 pe-3"></th>
				</tr>
			</thead>
			<tbody>
				{#each stored as line (line.id)}
					{@const now = shownLine(line)}
					{@const changed = Object.keys(lineDrafts[line.id]?.set ?? {}).length > 0}
					{@const unit = displayUnit(line.unit, ctx.locale) || line.unit}
					{@const hasOpen = isOpen(line)}
					{@const canToggle =
						mode === 'view' && canToggleReserveDirectly && hasOpen && (line.reserved || canReserve)}
					<tr class="border-t border-border/60">
						<td class="min-w-44 py-1.5 ps-3 pe-2">
							<Show {ctx} kind={{ kind: 'ref', to: 'products' }} value={line.product} readonly />
						</td>
						{#if moving}
							<td class="min-w-40 px-2 py-1.5">
								<Combobox
									options={savedGroups.map((g, i) => ({
										value: g.id,
										label: `${g.label || ctx.t('orders.groups.batch_default', { index: i + 1 })} · ${dateOf(g)}`
									}))}
									value={groupOf(line) === null ? null : String(groupOf(line))}
									on_change={(next) => {
										if (next) editLine(line, 'group', next);
									}}
								/>
							</td>
						{/if}
						<td class="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">
							{#if canEditLine('quantity')}
								<div class="flex min-w-32 items-center gap-1.5">
									<UnitQuantityInput
										{ctx}
										value={now['quantity'] ?? null}
										unit={line.unit}
										dense
										disabled={form.pending}
										invalid={incomplete(line, 'quantity')}
										aria_label={ctx.t('models.order_lines.fields.quantity')}
										on_change={(next) => editLine(line, 'quantity', next)}
									/>
									<span class="text-xs text-muted-foreground">{unit}</span>
								</div>
							{:else}
								{@render amount(now['quantity'] ?? null, line.unit)}
							{/if}
						</td>
						{#if posted}
							<td class="px-2 py-1.5 text-right whitespace-nowrap">
								{@render figure(now, 'posted')}
							</td>
							<td class="px-2 py-1.5 text-right whitespace-nowrap">
								{@render figure(now, 'open')}
							</td>
						{/if}
						{#if commercial}
							<td class="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">
								{#if canEditLine('unit_price')}
									<div class="min-w-36">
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
									</div>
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
							{#if isSales && floors}
								<td class="px-2 py-1.5 whitespace-nowrap">{@render figure(now, 'floor')}</td>
								<td class="px-2 py-1.5 text-right whitespace-nowrap">
									{@render figure(now, 'delta')}
								</td>
							{/if}
							{#if discounted}
								<td class="px-2 py-1.5 text-right tabular-nums">
									{@render percent(line, now, 'discount_pct')}
								</td>
							{/if}
							<td class="px-2 py-1.5 text-right tabular-nums">
								{@render percent(line, now, 'tax_rate')}
							</td>
							<td class="px-2 py-1.5 text-right whitespace-nowrap">
								{@render figure(now, 'total')}
							</td>
						{/if}
						{#if packed}
							<td class={canEditLine('packaging') ? 'min-w-36 px-2 py-1.5' : 'px-2 py-1.5'}>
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
							<td class={canEditLine('purchase_order_no') ? 'min-w-36 px-2 py-1.5' : 'px-2 py-1.5'}>
								{#if canEditLine('purchase_order_no')}
									<Input
										aria-label={ctx.t('models.order_lines.fields.purchase_order_no')}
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
						{#if isSales}
							<td class="px-2 py-1.5 whitespace-nowrap">
								<span class="inline-flex items-center gap-2">
									{#if canToggle}
										<Checkbox
											aria-label={ctx.t('orders.groups.reserve')}
											checked={line.reserved}
											disabled={action.pending}
											on_checked_change={(checked) =>
												toggleSavedLineReserve(line, checked === true)}
										/>
									{/if}
									<span
										title={!line.reserved && hasOpen
											? !warehouseId
												? ctx.t('orders.groups.reserve_disabled_warehouse')
												: !inWindow
													? ctx.t('orders.groups.reserve_disabled_window', { days: windowDays })
													: undefined
											: undefined}
									>
										{@render reservation(
											line.reserved
												? 'reserved'
												: 'reserve_on_approve' in line && line.reserve_on_approve
													? 'on_approval'
													: !hasOpen
														? null
														: inWindow
															? 'unreserved'
															: 'projected'
										)}
									</span>
								</span>
							</td>
						{/if}
						<td class="py-1.5 pe-3 text-right">
							{#if editing}
								{#if lineInput?.delete && !line.reserved && can_delete_line(now)}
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
							{:else if pricing_editable && can_add_lines && !locked && hasOpen && !changed && Boolean(ctx.catalog?.order_lines?.create)}
								<Button
									type="button"
									variant="outline"
									disabled={action.pending}
									onclick={() => openSplitModal(line)}
								>
									{ctx.t('orders.groups.split')}
								</Button>
							{/if}
						</td>
					</tr>
				{/each}
				{#each drafted as line (line.key)}
					{@const unit = line.product ? (draftProductsMap[line.product]?.unit ?? null) : null}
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
					<tr class="border-t border-border/60">
						<td class="min-w-44 py-1.5 ps-3 pe-2">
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
						{#if moving}<td class="px-2 py-1.5 text-muted-foreground">—</td>{/if}
						<td class="px-2 py-1.5">
							<div class="flex min-w-32 items-center gap-1.5">
								<UnitQuantityInput
									{ctx}
									value={line.quantity}
									{unit}
									dense
									disabled={form.pending}
									aria_label={ctx.t('models.order_lines.fields.quantity')}
									on_change={(next) =>
										(line.quantity =
											typeof next === 'string' ? next : next == null ? '' : String(next))}
								/>
								<span class="text-xs text-muted-foreground">
									{displayUnit(unit, ctx.locale) || '—'}
								</span>
							</div>
						</td>
						{#if posted}
							<td class="px-2 py-1.5 text-right text-muted-foreground">—</td>
							<td class="px-2 py-1.5 text-right text-muted-foreground">—</td>
						{/if}
						{#if commercial}
							<td class="min-w-36 px-2 py-1.5">
								<UnitPriceInput
									{ctx}
									value={line.unit_price}
									{unit}
									{...currency ? { currency } : {}}
									dense
									disabled={form.pending}
									on_change={(next) =>
										(line.unit_price =
											typeof next === 'string' ? next : next == null ? '' : String(next))}
								/>
							</td>
							{#if isSales && floors}
								<td class="px-2 py-1.5 whitespace-nowrap">{@render figure(now, 'floor')}</td>
								<td class="px-2 py-1.5 text-right whitespace-nowrap">
									{@render figure(now, 'delta')}
								</td>
							{/if}
							<td class="min-w-24 px-2 py-1.5">
								<Input
									class="text-right tabular-nums"
									inputmode="decimal"
									aria-label={ctx.t('models.order_lines.fields.discount_pct')}
									disabled={form.pending}
									bind:value={line.discount_pct}
								/>
							</td>
							<td class="min-w-24 px-2 py-1.5">
								<Input
									class="text-right tabular-nums"
									inputmode="decimal"
									aria-label={ctx.t('models.order_lines.fields.tax_rate')}
									disabled={form.pending}
									bind:value={line.tax_rate}
								/>
							</td>
							<td class="px-2 py-1.5 text-right whitespace-nowrap">
								{@render figure(now, 'total')}
							</td>
						{/if}
						<td class="min-w-36 px-2 py-1.5">
							<Picker
								{ctx}
								of="packagings"
								value={line.packaging}
								disabled={form.pending}
								on_change={(next) => (line.packaging = next)}
							/>
						</td>
						{#if commercial && isSales}
							<td class="min-w-36 px-2 py-1.5">
								<Input
									aria-label={ctx.t('models.order_lines.fields.purchase_order_no')}
									disabled={form.pending}
									bind:value={line.purchase_order_no}
								/>
							</td>
						{/if}
						{#if isSales}
							<td class="px-2 py-1.5 whitespace-nowrap">
								<Tooltip
									text={!warehouseId
										? ctx.t('orders.groups.reserve_disabled_warehouse')
										: !inWindow
											? ctx.t('orders.groups.reserve_disabled_window', { days: windowDays })
											: ctx.t('orders.groups.reserve')}
								>
									{#snippet trigger({ props })}
										<span {...props} class="inline-flex items-center gap-2">
											<Checkbox
												aria-label={ctx.t('orders.groups.reserve')}
												checked={canReserve && line.reserved}
												disabled={!canReserve || form.pending}
												on_checked_change={(checked) => {
													line.reserved = checked === true;
													line.reservedOverridden = true;
												}}
											/>
											{@render reservation(
												!inWindow
													? 'projected'
													: canReserve && line.reserved
														? isSalesRepOnly
															? 'on_approval'
															: 'reserved'
														: 'unreserved'
											)}
										</span>
									{/snippet}
								</Tooltip>
							</td>
						{/if}
						<td class="py-1.5 pe-3 text-right">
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
		<div class="min-w-24">
			<Input
				class="text-right tabular-nums"
				inputmode="decimal"
				aria-label={ctx.t(`models.order_lines.fields.${field}`)}
				disabled={form.pending}
				value={String(now[field] ?? '')}
				oninput={(event) => editLine(line, field, event.currentTarget.value)}
			/>
		</div>
	{:else}
		<Show {ctx} kind={{ kind: 'decimal', scale: 2 }} value={now[field] ?? null} readonly />
	{/if}
{/snippet}

<!-- Inline `[Split]` Modal -->
{#if splitModal}
	{@const activeSplit = splitModal}
	{@const shownUnit = displayUnit(activeSplit.line.unit, ctx.locale) || activeSplit.line.unit}
	{@const maxText =
		qtyToDisplay(formatQty(activeSplit.maxOpen), activeSplit.line.unit) ??
		formatQty(activeSplit.maxOpen)}
	{@const otherGroups = savedGroups.filter((g) => g.id !== activeSplit.line.group)}
	<Dialog.Root
		open
		on_open_change={(open) => {
			if (!open) splitModal = null;
		}}
	>
		<Dialog.Content class="max-w-md">
			<Dialog.Header>
				<Dialog.Title>{ctx.t('orders.groups.split_title')}</Dialog.Title>
				<Dialog.Description>
					{ctx.t('orders.groups.split_description', {
						product: activeSplit.line.product_name,
						max: maxText,
						unit: shownUnit
					})}
				</Dialog.Description>
			</Dialog.Header>
			<Stack gap="md">
				{#if splitError}
					<Alert.Root variant="destructive" size="sm">
						<Alert.Description>{splitError}</Alert.Description>
					</Alert.Root>
				{/if}
				<Stack gap="xs">
					<label class="text-xs font-medium" for="split-line-qty">
						{ctx.t('orders.groups.split_quantity')} ({shownUnit})
					</label>
					<Input
						id="split-line-qty"
						type="number"
						step="any"
						value={splitQty}
						oninput={(e) => (splitQty = e.currentTarget.value)}
					/>
				</Stack>
				<Stack gap="xs">
					<span class="text-xs font-medium">{ctx.t('orders.groups.split_target_batch')}</span>
					<Combobox
						options={[
							...otherGroups.map((g, i) => ({
								value: g.id,
								label: `${g.label || ctx.t('orders.groups.batch_default', { index: i + 1 })} · ${g.estimated_delivery_date}`
							})),
							{ value: '__new__', label: ctx.t('orders.groups.split_new_date') }
						]}
						value={splitTargetChoice}
						on_change={(val) => {
							if (val) splitTargetChoice = val;
						}}
					/>
				</Stack>
				{#if splitTargetChoice === '__new__'}
					<Stack gap="xs">
						<label class="text-xs font-medium" for="split-new-batch-date">
							{ctx.t('orders.groups.split_new_date')}
						</label>
						<Editor
							{ctx}
							kind={{ kind: 'date' }}
							name="split_new_date"
							id="split-new-batch-date"
							value={splitNewDate}
							on_change={(val) => {
								if (typeof val === 'string') {
									const parsed = PlainDateCodec.parse(val);
									if (parsed) splitNewDate = parsed;
								}
							}}
						/>
					</Stack>
				{/if}
			</Stack>
			<Dialog.Footer>
				<Button type="button" variant="ghost" onclick={() => (splitModal = null)}>
					{ctx.t('component.cancel')}
				</Button>
				<Button type="button" disabled={action.pending} onclick={confirmSplit}>
					{ctx.t('orders.groups.split_confirm')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/if}

<!-- Add Line Modal (Edit mode) -->
{#if addLineGroupId}
	<Dialog.Root
		open
		on_open_change={(open) => {
			if (!open) addLineGroupId = null;
		}}
	>
		<Dialog.Content class="max-w-md">
			<Dialog.Header>
				<Dialog.Title>{ctx.t('orders.groups.add_line')}</Dialog.Title>
			</Dialog.Header>
			<Stack gap="md">
				<Stack gap="xs">
					<span class="text-xs font-medium">{ctx.t('models.order_lines.fields.product')}</span>
					<Picker
						{ctx}
						of="products"
						value={newLineProduct}
						where={{ active: { eq: true } }}
						on_change={(next) => (newLineProduct = next)}
					/>
				</Stack>
				<Stack gap="xs">
					<label class="text-xs font-medium" for="add-line-qty">
						{ctx.t('models.order_lines.fields.quantity')}
					</label>
					<Input
						id="add-line-qty"
						type="number"
						step="any"
						value={newLineQty}
						oninput={(e) => (newLineQty = e.currentTarget.value)}
					/>
				</Stack>
				{#if commercial}
					<Stack gap="xs">
						<label class="text-xs font-medium" for="add-line-price">
							{ctx.t('models.order_lines.fields.unit_price')}
						</label>
						<Input
							id="add-line-price"
							type="number"
							step="any"
							value={newLinePrice}
							oninput={(e) => (newLinePrice = e.currentTarget.value)}
						/>
					</Stack>
				{/if}
				{#if isSales && Boolean(warehouseId)}
					{@const targetGrp = savedGroups.find((g) => g.id === addLineGroupId)}
					{@const targetInWin =
						targetGrp !== undefined &&
						isWithinReservationWindow(targetGrp.estimated_delivery_date, today, windowDays)}
					<label class="inline-flex cursor-pointer items-center gap-2 text-sm">
						<Checkbox
							checked={targetInWin && newLineReserve}
							disabled={!targetInWin}
							on_checked_change={(checked) => (newLineReserve = checked === true)}
						/>
						<span>{ctx.t('orders.groups.reserve')}</span>
					</label>
				{/if}
			</Stack>
			<Dialog.Footer>
				<Button type="button" variant="ghost" onclick={() => (addLineGroupId = null)}>
					{ctx.t('component.cancel')}
				</Button>
				<Button
					type="button"
					disabled={action.pending || !newLineProduct || !newLineQty.trim()}
					onclick={submitAddSavedLine}
				>
					{ctx.t('orders.groups.add_line')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/if}
