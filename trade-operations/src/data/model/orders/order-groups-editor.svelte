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
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { new_id, PlainDate as PlainDateCodec } from '@norbital-ai/fuselage';
	import { BigDecimal, Effect } from 'effect';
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
		price,
		floors,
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
		can_delete_line: boolean;
		/** A line's floor, its distance from that floor, or its total, as the order's line grid shows them. */
		price: Snippet<[Row, 'floor' | 'delta' | 'total']>;
		/** The reader sees the pricing floors. */
		floors: boolean;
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
		lastMode = mode;
	});

	// Resolve product units/tax rates for unsaved draft lines in Create mode.
	const draftProductIds = $derived([
		...new Set(draftLines.flatMap((l) => (l.product ? [l.product] : [])))
	]);
	const draftProductsRead = $derived(
		mode === 'create' && draftProductIds.length > 0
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
	const savedGroups = $derived(storedGroupsRead?.current?.order_groups.rows ?? []);
	const savedLines = $derived(storedLinesRead?.current?.order_lines.rows ?? []);

	const latestBatchDate = $derived.by<PlainDate | null>(() => {
		const dates =
			mode === 'create'
				? draftGroups.map((g) => g.estimated_delivery_date)
				: savedGroups.map((g) => g.estimated_delivery_date);
		if (dates.length === 0) return null;
		return [...dates].sort().at(-1) ?? null;
	});
	$effect(() => {
		on_latest_date(latestBatchDate);
	});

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
			const grp = draftGroups.find((g) => g.id === l.groupId);
			const seq = seqByGroupId.get(l.groupId);
			const inWindow =
				grp !== undefined &&
				isWithinReservationWindow(grp.estimated_delivery_date, today, windowDays);
			const shouldReserve = isSales && Boolean(warehouseId) && inWindow && l.reserved;
			return [
				{
					...(seq !== undefined ? { batch_sequence: seq } : {}),
					product: l.product,
					quantity: l.quantity,
					...(l.unit_price.trim() !== '' ? { unit_price: l.unit_price } : {}),
					...(l.discount_pct.trim() !== '' ? { discount_pct: l.discount_pct } : {}),
					...(l.tax_rate.trim() !== '' ? { tax_rate: l.tax_rate } : {}),
					...(l.packaging ? { packaging: l.packaging } : {}),
					...(isSales && l.purchase_order_no.trim() !== ''
						? { purchase_order_no: l.purchase_order_no.trim() }
						: {}),
					reserved: shouldReserve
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

	function addDraftLine(groupId: Id<'order_groups'>) {
		const grp = draftGroups.find((g) => g.id === groupId);
		const inWindow =
			grp !== undefined &&
			isWithinReservationWindow(grp.estimated_delivery_date, today, windowDays);
		draftLines = [
			...draftLines,
			{
				key: crypto.randomUUID(),
				groupId,
				product: null,
				quantity: '',
				unit_price: '',
				discount_pct: '0',
				tax_rate: '',
				packaging: null,
				purchase_order_no: '',
				reserved: isSales && inWindow && Boolean(warehouseId),
				reservedOverridden: false
			}
		];
	}

	function updateSavedGroupDate(group: (typeof savedGroups)[number], nextRaw: Value) {
		const next = typeof nextRaw === 'string' ? PlainDateCodec.parse(nextRaw) : undefined;
		if (!next || next === group.estimated_delivery_date) return;
		if (savedGroups.some((g) => g.id !== group.id && g.estimated_delivery_date === next)) {
			duplicateDateError = ctx.t('orders.groups.duplicate_date');
			return;
		}
		duplicateDateError = null;
		action.run(
			ctx.act({
				'order_groups.update': [
					{
						target: { id: group.id, revision: group.revision },
						set: { estimated_delivery_date: next }
					}
				]
			})
		);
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

	function deleteSavedLine(line: (typeof savedLines)[number]) {
		action.run(
			ctx.act({
				'order_lines.delete': [{ target: { id: line.id, revision: line.revision } }]
			})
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
		mode === 'create' ? [] : savedLines.filter((l) => l.group === null)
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
			const gLines = savedLines.filter((l) => l.group === g.id);
			const inWindow = isWithinReservationWindow(g.estimated_delivery_date, today, windowDays);
			const open = gLines.filter(isOpen);
			return {
				id: g.id,
				index: i + 1,
				date: g.estimated_delivery_date,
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

	<!-- CREATE MODE: Interactive Batches + Inline Draft Lines -->
	{#if mode === 'create'}
		{#each draftGroups as group, idx (group.id)}
			{@const gLines = draftLines.filter((l) => l.groupId === group.id)}
			{@const inWindow = isWithinReservationWindow(
				group.estimated_delivery_date,
				today,
				windowDays
			)}
			{@const unreservedCount = isSales
				? gLines.filter((l) => !(l.reserved && inWindow && Boolean(warehouseId))).length
				: 0}
			{@const open = isExpanded(group.id, idx)}
			<Surface tone="card" padding="md" radius="control" class="border border-border">
				<Stack gap="sm">
					<!-- Batch Card Header: Batch Title + Status on LHS, Estimated Delivery Date FLUSHED TO RHS -->
					<div class="flex flex-wrap items-center justify-between gap-3">
						<Inline align="center" gap="sm">
							<Button type="button" variant="ghost" onclick={() => toggleExpanded(group.id, idx)}>
								<Icon name={open ? 'lucide:chevron-down' : 'lucide:chevron-right'} class="size-4" />
								<span class="font-medium">
									{group.label || ctx.t('orders.groups.batch_default', { index: idx + 1 })}
								</span>
							</Button>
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
						</Inline>

						<!-- RHS-flushed Batch Delivery Date -->
						<div class="ms-auto flex items-center gap-2">
							<span class="text-xs font-medium text-muted-foreground">{dateFieldLabel}</span>
							<div class="w-40">
								<Editor
									{ctx}
									kind={{ kind: 'date' }}
									name={`draft_group_date_${group.id}`}
									id={`draft-group-date-${group.id}`}
									value={group.estimated_delivery_date}
									on_change={(val) => updateDraftGroupDate(group.id, val)}
									disabled={form.pending}
								/>
							</div>
							{#if draftGroups.length > 1}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									onclick={() => removeDraftBatch(group.id)}
									aria-label={ctx.t('orders.groups.remove_batch')}
								>
									<Icon name="lucide:trash-2" class="size-4" />
								</Button>
							{/if}
						</div>
					</div>

					{#if open}
						{#if gLines.length === 0}
							<p class="text-sm text-muted-foreground">{ctx.t('orders.groups.empty_lines')}</p>
						{:else}
							<div class="overflow-x-auto">
								<table class="w-full text-sm">
									<thead>
										<tr class="border-b border-border text-left text-xs text-muted-foreground">
											<th class="py-1.5 pe-2">{ctx.t('models.order_lines.fields.product')}</th>
											<th class="py-1.5 pe-2 text-right">
												{ctx.t('models.order_lines.fields.quantity')}
											</th>
											<th class="py-1.5 pe-2">{ctx.t('models.order_lines.fields.unit')}</th>
											<th class="py-1.5 pe-2 text-right">
												{ctx.t('models.order_lines.fields.unit_price')}
											</th>
											{#if commercial}
												{#if isSales && floors}
													<th class="py-1.5 pe-2">{ctx.t('component.pricing_floor_check')}</th>
													<th class="py-1.5 pe-2 text-right">{ctx.t('component.floor_delta')}</th>
												{/if}
												<th class="py-1.5 pe-2 text-right">
													{ctx.t('models.order_lines.fields.discount_pct')}
												</th>
												<th class="py-1.5 pe-2 text-right">
													{ctx.t('models.order_lines.fields.tax_rate')}
												</th>
												<th class="py-1.5 pe-2 text-right">
													{ctx.t('models.order_lines.fields.total')}
												</th>
												<th class="py-1.5 pe-2">{ctx.t('models.order_lines.fields.packaging')}</th>
												{#if isSales}
													<th class="py-1.5 pe-2">
														{ctx.t('models.order_lines.fields.purchase_order_no')}
													</th>
												{/if}
											{/if}
											{#if isSales}
												<th class="py-1.5 pe-2">{ctx.t('orders.groups.reserve')}</th>
												<th class="py-1.5 pe-2">{ctx.t('stock.forecast.col_status')}</th>
											{/if}
											<th class="py-1.5 text-right"></th>
										</tr>
									</thead>
									<tbody>
										{#each gLines as line (line.key)}
											{@const unit = line.product
												? (draftProductsMap[line.product]?.unit ?? null)
												: null}
											{@const canCheckReserve = isSales && inWindow && Boolean(warehouseId)}
											<tr class="border-b border-border/60 last:border-b-0">
												<td class="min-w-44 py-2 pe-2">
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
												<td class="min-w-32 py-2 pe-2">
													<UnitQuantityInput
														{ctx}
														value={line.quantity}
														{unit}
														dense
														disabled={form.pending}
														on_change={(next) =>
															(line.quantity =
																typeof next === 'string' ? next : next == null ? '' : String(next))}
													/>
												</td>
												<td class="py-2 pe-2 text-xs text-muted-foreground">
													{displayUnit(unit, ctx.locale) || '—'}
												</td>
												<td class="min-w-36 py-2 pe-2">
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
												{#if commercial}
													{@const shown: Row = {
														id: line.key,
														product: line.product,
														unit,
														currency: currency ?? null,
														quantity: line.quantity || null,
														unit_price: line.unit_price || null,
														discount_pct: line.discount_pct || null,
														tax_rate: line.tax_rate || null
													}}
													{#if isSales && floors}
														<td class="py-2 pe-2">{@render price(shown, 'floor')}</td>
														<td class="py-2 pe-2 text-right">{@render price(shown, 'delta')}</td>
													{/if}
													<td class="min-w-24 py-2 pe-2">
														<Input
															class="text-right tabular-nums"
															inputmode="decimal"
															aria-label={ctx.t('models.order_lines.fields.discount_pct')}
															disabled={form.pending}
															bind:value={line.discount_pct}
														/>
													</td>
													<td class="min-w-24 py-2 pe-2">
														<Input
															class="text-right tabular-nums"
															inputmode="decimal"
															aria-label={ctx.t('models.order_lines.fields.tax_rate')}
															disabled={form.pending}
															bind:value={line.tax_rate}
														/>
													</td>
													<td class="py-2 pe-2 text-right">{@render price(shown, 'total')}</td>
													<td class="min-w-36 py-2 pe-2">
														<Picker
															{ctx}
															of="packagings"
															value={line.packaging}
															disabled={form.pending}
															on_change={(next) => (line.packaging = next)}
														/>
													</td>
													{#if isSales}
														<td class="min-w-36 py-2 pe-2">
															<Input
																aria-label={ctx.t('models.order_lines.fields.purchase_order_no')}
																disabled={form.pending}
																bind:value={line.purchase_order_no}
															/>
														</td>
													{/if}
												{/if}
												{#if isSales}
													<td class="py-2 pe-2">
														<Tooltip
															text={!warehouseId
																? ctx.t('orders.groups.reserve_disabled_warehouse')
																: !inWindow
																	? ctx.t('orders.groups.reserve_disabled_window', {
																			days: windowDays
																		})
																	: ctx.t('orders.groups.reserve')}
														>
															{#snippet trigger({ props })}
																<span {...props} class="inline-flex items-center gap-1.5">
																	<Checkbox
																		checked={canCheckReserve && line.reserved}
																		disabled={!canCheckReserve || form.pending}
																		on_checked_change={(checked) => {
																			line.reserved = checked === true;
																			line.reservedOverridden = true;
																		}}
																	/>
																	{#if canCheckReserve && !line.reservedOverridden}
																		<span class="text-xs text-muted-foreground">
																			{ctx.t('orders.groups.auto_badge')}
																		</span>
																	{/if}
																</span>
															{/snippet}
														</Tooltip>
													</td>
													<td class="py-2 pe-2">
														{#if !inWindow}
															<Badge variant="warning">
																{ctx.t('orders.groups.projected_warn')}
															</Badge>
														{:else if canCheckReserve && line.reserved}
															<Badge variant="success">
																{ctx.t(
																	isSalesRepOnly
																		? 'orders.groups.reserve_on_approve_badge'
																		: 'orders.groups.reserved_badge'
																)}
															</Badge>
														{:else}
															<Badge variant="warning">
																{ctx.t('orders.groups.unreserved_warn')}
															</Badge>
														{/if}
													</td>
												{/if}
												<td class="py-2 text-right">
													<Button
														type="button"
														variant="ghost"
														size="icon"
														onclick={() =>
															(draftLines = draftLines.filter((l) => l.key !== line.key))}
													>
														<Icon name="lucide:x" class="size-4" />
													</Button>
												</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						{/if}

						<Inline align="center" justify="between" gap="sm">
							<Button
								type="button"
								variant="outline"
								disabled={form.pending}
								onclick={() => addDraftLine(group.id)}
							>
								<Icon name="lucide:plus" class="size-3.5" />
								{ctx.t('orders.groups.add_line')}
							</Button>
							{#if isSales && isSalesRepOnly}
								<span class="text-xs text-muted-foreground">
									{ctx.t('orders.groups.reserve_approval_hint')}
								</span>
							{/if}
						</Inline>
					{/if}
				</Stack>
			</Surface>
		{/each}

		<Inline align="center" gap="sm">
			<Button type="button" variant="outline" disabled={form.pending} onclick={addBatch}>
				<Icon name="lucide:calendar-plus" class="size-3.5" />
				{ctx.t('orders.groups.add_batch')}
			</Button>
		</Inline>
	{:else}
		<!-- EDIT / VIEW MODE: Persisted Batches + Direct Reserve Toggle + Inline Split -->
		{#if savedGroups.length === 0 && savedLines.length === 0}
			<EmptyState title={ctx.t('orders.groups.empty_lines')} />
		{/if}

		{#each savedGroups as group, idx (group.id)}
			{@const gLines = savedLines.filter((l) => l.group === group.id)}
			{@const inWindow = isWithinReservationWindow(
				group.estimated_delivery_date,
				today,
				windowDays
			)}
			{@const unreservedCount = isSales
				? gLines.filter(
						(l) =>
							!l.reserved && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(l.open_qty ?? '0'))
					).length
				: 0}
			{@const open = isExpanded(group.id, idx)}
			<Surface tone="card" padding="md" radius="control" class="border border-border">
				<Stack gap="sm">
					<!-- Batch Card Header with RHS-flushed Estimated Delivery Date -->
					<div class="flex flex-wrap items-center justify-between gap-3">
						<Inline align="center" gap="sm">
							<Button type="button" variant="ghost" onclick={() => toggleExpanded(group.id, idx)}>
								<Icon name={open ? 'lucide:chevron-down' : 'lucide:chevron-right'} class="size-4" />
								<span class="font-medium">
									{group.label || ctx.t('orders.groups.batch_default', { index: idx + 1 })}
								</span>
							</Button>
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
						</Inline>

						<!-- RHS-flushed Delivery Date -->
						<div class="ms-auto flex items-center gap-2">
							<span class="text-xs font-medium text-muted-foreground">{dateFieldLabel}</span>
							{#if shipment_editable && !locked && Boolean(ctx.catalog?.order_groups?.update)}
								<div class="w-40">
									<Editor
										{ctx}
										kind={{ kind: 'date' }}
										name={`saved_group_date_${group.id}`}
										id={`saved-group-date-${group.id}`}
										value={group.estimated_delivery_date}
										on_change={(val) => updateSavedGroupDate(group, val)}
										disabled={action.pending}
									/>
								</div>
							{:else}
								<span class="text-sm font-medium tabular-nums">
									{group.estimated_delivery_date}
								</span>
							{/if}
							{#if !locked && gLines.length === 0 && savedGroups.length > 1 && Boolean(ctx.catalog?.order_groups?.delete)}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									disabled={action.pending}
									onclick={() => deleteSavedGroup(group)}
									aria-label={ctx.t('orders.groups.remove_batch')}
								>
									<Icon name="lucide:trash-2" class="size-4" />
								</Button>
							{/if}
						</div>
					</div>

					{#if open}
						{#if gLines.length === 0}
							<p class="text-sm text-muted-foreground">{ctx.t('orders.groups.empty_lines')}</p>
						{:else}
							<div class="overflow-x-auto">
								<table class="w-full text-sm">
									<thead>
										<tr class="border-b border-border text-left text-xs text-muted-foreground">
											<th class="py-1.5 pe-2">{ctx.t('models.order_lines.fields.product')}</th>
											<th class="py-1.5 pe-2 text-right">
												{ctx.t('models.order_lines.fields.quantity')}
											</th>
											<th class="py-1.5 pe-2 text-right">
												{ctx.t('models.order_lines.fields.open_qty')}
											</th>
											{#if commercial}
												<th class="py-1.5 pe-2 text-right">
													{ctx.t('models.order_lines.fields.unit_price')}
												</th>
											{/if}
											{#if isSales}
												<th class="py-1.5 pe-2">{ctx.t('orders.groups.reserve')}</th>
												<th class="py-1.5 pe-2">{ctx.t('stock.forecast.col_status')}</th>
											{/if}
											<th class="py-1.5 text-right">{ctx.t('stock.forecast.col_actions')}</th>
										</tr>
									</thead>
									<tbody>
										{#each gLines as line (line.id)}
											{@const openBd = computeOpenQty({
												quantity: line.quantity,
												shipped_quantity: line.shipped_quantity,
												line_closed: line.line_closed
											})}
											{@const hasOpen = BigDecimal.isPositive(openBd)}
											{@const canSplit =
												pricing_editable &&
												can_add_lines &&
												!locked &&
												hasOpen &&
												Boolean(ctx.catalog?.order_lines?.create)}
											{@const canToggle =
												canToggleReserveDirectly &&
												hasOpen &&
												(line.reserved || (inWindow && Boolean(warehouseId)))}
											{@const shownUnit = displayUnit(line.unit, ctx.locale) || line.unit}
											<tr class="border-b border-border/60 last:border-b-0">
												<td class="py-2 pe-2">
													<span class="font-medium">{line.product_name}</span>
													<span class="ms-1 text-xs text-muted-foreground">
														{line.product_code}
													</span>
												</td>
												<td class="py-2 pe-2 text-right tabular-nums">
													{qtyToDisplay(line.quantity, line.unit) ?? line.quantity}
													{shownUnit}
												</td>
												<td class="py-2 pe-2 text-right tabular-nums">
													{qtyToDisplay(formatQty(openBd), line.unit) ?? formatQty(openBd)}
													{shownUnit}
												</td>
												{#if commercial}
													<td class="py-2 pe-2 text-right tabular-nums">
														{#if 'unit_price' in line && line.unit_price}
															<UnitPriceInput
																{ctx}
																value={line.unit_price}
																unit={line.unit}
																currency={line.currency}
																readonly
																dense
															/>
														{:else}
															—
														{/if}
													</td>
												{/if}
												{#if isSales}
													<td class="py-2 pe-2">
														<Tooltip
															text={!warehouseId
																? ctx.t('orders.groups.reserve_disabled_warehouse')
																: !inWindow
																	? ctx.t('orders.groups.reserve_disabled_window', {
																			days: windowDays
																		})
																	: ctx.t('orders.groups.reserve')}
														>
															{#snippet trigger({ props })}
																<span {...props} class="inline-flex items-center">
																	<Checkbox
																		checked={line.reserved}
																		disabled={!canToggle || action.pending}
																		on_checked_change={(checked) =>
																			toggleSavedLineReserve(line, checked === true)}
																	/>
																</span>
															{/snippet}
														</Tooltip>
													</td>
													<td class="py-2 pe-2">
														{#if line.reserved}
															<Badge variant="success">
																{ctx.t('orders.groups.reserved_badge')}
															</Badge>
														{:else if 'reserve_on_approve' in line && line.reserve_on_approve}
															<Badge variant="info">
																{ctx.t('orders.groups.reserve_on_approve_badge')}
															</Badge>
														{:else if !inWindow}
															<Badge variant="warning">
																{ctx.t('orders.groups.projected_warn')}
															</Badge>
														{:else if hasOpen}
															<Badge variant="warning">
																{ctx.t('orders.groups.unreserved_warn')}
															</Badge>
														{:else}
															<Badge variant="outline">—</Badge>
														{/if}
													</td>
												{/if}
												<td class="py-2 text-right">
													<Inline align="center" justify="end" gap="xs">
														{#if canSplit}
															<Button
																type="button"
																variant="outline"
																disabled={action.pending}
																onclick={() => openSplitModal(line)}
															>
																{ctx.t('orders.groups.split')}
															</Button>
														{/if}
														{#if can_delete_line && !locked && Boolean(ctx.catalog?.order_lines?.delete)}
															<Button
																type="button"
																variant="ghost"
																size="icon"
																disabled={action.pending || line.reserved}
																onclick={() => deleteSavedLine(line)}
															>
																<Icon name="lucide:trash-2" class="size-3.5" />
															</Button>
														{/if}
													</Inline>
												</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						{/if}

						{#if can_add_lines && !locked && Boolean(ctx.catalog?.order_lines?.create)}
							<Inline align="center" gap="sm">
								<Button
									type="button"
									variant="outline"
									disabled={action.pending}
									onclick={() => openAddSavedLine(group)}
								>
									<Icon name="lucide:plus" class="size-3.5" />
									{ctx.t('orders.groups.add_line')}
								</Button>
							</Inline>
						{/if}
					{/if}
				</Stack>
			</Surface>
		{/each}

		{#if ungroupedSavedLines.length > 0}
			<Surface tone="subtle" padding="md" radius="control" class="border border-border">
				<Stack gap="sm">
					<span class="text-sm font-medium">{ctx.t('orders.groups.unassigned_batch')}</span>
					{#each ungroupedSavedLines as line (line.id)}
						{@const shownUnit = displayUnit(line.unit, ctx.locale) || line.unit}
						<Inline align="center" justify="between" gap="sm">
							<span class="text-sm">
								{line.product_name} ({line.product_code}) · {qtyToDisplay(
									line.quantity,
									line.unit
								) ?? line.quantity}
								{shownUnit}
							</span>
							{#if isSales}
								<Badge variant={line.reserved ? 'success' : 'warning'}>
									{ctx.t(
										line.reserved ? 'orders.groups.reserved_badge' : 'orders.groups.unreserved_warn'
									)}
								</Badge>
							{/if}
						</Inline>
					{/each}
				</Stack>
			</Surface>
		{/if}

		{#if can_add_lines && shipment_editable && !locked && Boolean(ctx.catalog?.order_groups?.create)}
			<Inline align="center" gap="sm">
				<Button type="button" variant="outline" disabled={action.pending} onclick={addBatch}>
					<Icon name="lucide:calendar-plus" class="size-3.5" />
					{ctx.t('orders.groups.add_batch')}
				</Button>
			</Inline>
		{/if}
	{/if}
</Stack>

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
