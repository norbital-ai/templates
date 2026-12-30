<script lang="ts" module>
	import type { Id } from '@norbital-ai/fuselage';

	/** One linked Purchase Order (or external PO reference) attached to a Sales Order line (1:N). */
	export type PurchaseOrderLinkDraft = {
		readonly id?: Id<'order_line_purchase_links'> | undefined;
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
		readonly allocated_qty: string;
		readonly label: string;
	};
</script>

<script lang="ts">
	// Multi-select searchable Purchase Order link picker (1:N) for Sales Order lines.
	// Policy-driven: when the viewer's catalog grants purchasing order access (`source_purchase_orders`),
	// lets them link 1..N mirrored POs (or specific PO lines matching the product) and still fall back to
	// external PO text for unmirrored Kingdee POs; otherwise degrades cleanly to `&`-separated PO text.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Combobox, Icon, Input, format } from '@norbital-ai/ui';
	import {
		purchaseOrderRef,
		splitKingdeePurchaseRefs
	} from '../../../service/purchase_link/+service.js';
	import { displayUnit, isKgUnit, priceToDisplay } from '../../../service/quantities/+service.js';

	let {
		ctx,
		product,
		links,
		disabled = false,
		aria_label,
		on_change
	}: {
		ctx: PageContext;
		product: Id<'products'> | null;
		links: readonly PurchaseOrderLinkDraft[];
		disabled?: boolean;
		aria_label?: string;
		on_change: (next: readonly PurchaseOrderLinkDraft[]) => void;
	} = $props();

	const poCtx = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales_all_orders',
			'procurement',
			'procurement_all_orders',
			'$approval'
		)
	);
	const canPickPurchaseOrder = $derived(poCtx !== null);

	let search = $state('');
	let opened = $state(false);
	const trimmedSearch = $derived(search.trim());

	const posRead = $derived(
		poCtx !== null && opened
			? poCtx.query.orders({
					name: 'default',
					omit: [
						'owner',
						'party',
						'ledger',
						'payment_terms',
						'contact',
						'warehouse',
						'groups',
						'transactions',
						'amendments'
					],
					where: {
						direction: { eq: 'purchasing' },
						archived: { eq: false },
						...(trimmedSearch
							? {
									or: [
										{ number: { eq: trimmedSearch } },
										{ party_name: { like: `%${trimmedSearch}%` } },
										{ kingdee: { contains: { reference: trimmedSearch } } }
									]
								}
							: {})
					},
					order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
					limit: 30
				})
			: null
	);

	const formatPrice = (unitPrice: string, unit: string, currency: string) => {
		const shown = priceToDisplay(unitPrice, unit) ?? unitPrice;
		const scale = isKgUnit(unit) ? 2 : 4;
		return `${currency} ${format({ kind: 'decimal', scale }, shown, { locale: ctx.locale })}/${displayUnit(unit, ctx.locale) || unit}`;
	};

	type Choice = {
		readonly value: string;
		readonly label: string;
		readonly detail: string;
		readonly poId: Id<'orders'>;
		readonly poLineId: Id<'order_lines'> | null;
		readonly poNo: string;
		readonly matchesProduct: boolean;
	};

	const linkKeyOf = (entry: {
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
	}) =>
		`${entry.purchase_order ?? ''}|${entry.purchase_order_line ?? ''}|${entry.external_po_no ?? ''}`;

	const selectedKeys = $derived(new Set(links.map(linkKeyOf)));

	const choices = $derived.by((): readonly Choice[] => {
		const rows = posRead?.current?.rows ?? [];
		const out: Choice[] = [];
		for (const po of rows) {
			const ref = purchaseOrderRef(po);
			const matchingLines = product ? po.lines.filter((line) => line.product?.id === product) : [];
			if (matchingLines.length > 0) {
				for (const line of matchingLines) {
					out.push({
						value: `${po.id}::${line.id}`,
						label: ref,
						detail: [
							po.party_name,
							format({ kind: 'date' }, po.ordered_on, { locale: ctx.locale }),
							formatPrice(line.unit_price, line.unit, line.currency)
						]
							.filter(Boolean)
							.join(' · '),
						poId: po.id,
						poLineId: line.id,
						poNo: ref,
						matchesProduct: true
					});
				}
			} else {
				out.push({
					value: `${po.id}::`,
					label: ref,
					detail: [po.party_name, format({ kind: 'date' }, po.ordered_on, { locale: ctx.locale })]
						.filter(Boolean)
						.join(' · '),
					poId: po.id,
					poLineId: null,
					poNo: ref,
					matchesProduct: false
				});
			}
		}
		return out
			.filter(
				(c) =>
					!selectedKeys.has(
						linkKeyOf({
							purchase_order: c.poId,
							purchase_order_line: c.poLineId,
							external_po_no: null
						})
					)
			)
			.toSorted((a, b) => Number(b.matchesProduct) - Number(a.matchesProduct));
	});

	const options = $derived(
		choices.map((c) => ({
			value: c.value,
			label: `${c.label} (${c.detail})`
		}))
	);

	const appendLink = (entry: PurchaseOrderLinkDraft) => {
		const key = linkKeyOf(entry);
		if (selectedKeys.has(key)) return;
		on_change([...links, entry]);
	};

	const removeAt = (index: number) => {
		on_change(links.filter((_, idx) => idx !== index));
	};

	const setQtyAt = (index: number, nextQty: string) => {
		on_change(
			links.map((entry, idx) => (idx === index ? { ...entry, allocated_qty: nextQty } : entry))
		);
	};

	const externalOption = $derived.by(() => {
		if (!trimmedSearch) return null;
		const exact = choices.some((c) => c.poNo.toLowerCase() === trimmedSearch.toLowerCase());
		if (exact) return null;
		return {
			prefix: ctx.t('orders.po_link.use_external'),
			label: trimmedSearch,
			on_create: () => {
				appendLink({
					purchase_order: null,
					purchase_order_line: null,
					external_po_no: trimmedSearch,
					allocated_qty: '',
					label: trimmedSearch
				});
				search = '';
				opened = false;
			}
		};
	});

	const plainTextValue = $derived(
		links
			.map((l) => l.label)
			.filter(Boolean)
			.join('&')
	);
</script>

{#if canPickPurchaseOrder}
	<div class="flex flex-col gap-1">
		{#if links.length > 0}
			<div class="flex flex-wrap items-center gap-1">
				{#each links as link, idx (`${linkKeyOf(link)}:${idx}`)}
					<Badge
						variant="outline"
						class="inline-flex max-w-full items-center gap-1 pr-1 font-mono text-xs"
					>
						<span class="truncate">{link.label}</span>
						{#if links.length >= 2}
							<input
								type="text"
								inputmode="decimal"
								{disabled}
								value={link.allocated_qty}
								placeholder={ctx.t('orders.po_link.allocated_qty_placeholder')}
								aria-label={ctx.t('models.order_line_purchase_links.fields.allocated_qty')}
								class="border-border bg-background text-foreground w-12 rounded border px-1 py-0 text-right font-sans text-xs tabular-nums outline-none focus:border-ring"
								oninput={(event) => setQtyAt(idx, event.currentTarget.value)}
							/>
						{/if}
						{#if !disabled}
							<button
								type="button"
								class="text-muted-foreground hover:text-foreground inline-flex size-4 cursor-pointer items-center justify-center rounded-sm"
								aria-label={ctx.t('orders.po_link.remove_po')}
								onclick={() => removeAt(idx)}
							>
								<Icon name="lucide:x" class="size-3" />
							</button>
						{/if}
					</Badge>
				{/each}
			</div>
		{/if}
		<Combobox
			open={opened}
			on_open_change={(next) => (opened = next)}
			{options}
			value={null}
			placeholder={ctx.t(links.length > 0 ? 'orders.po_link.add_po' : 'orders.po_link.placeholder')}
			search_placeholder={ctx.t('orders.po_link.search')}
			{disabled}
			aria-label={aria_label ?? ctx.t('models.order_lines.fields.purchase_order_no')}
			on_search={(q) => (search = q)}
			create_option={externalOption}
			on_change={(next) => {
				if (next === null) return;
				const found = choices.find((c) => c.value === next);
				if (found) {
					appendLink({
						purchase_order: found.poId,
						purchase_order_line: found.poLineId,
						external_po_no: null,
						allocated_qty: '',
						label: found.poNo
					});
					search = '';
					opened = false;
				}
			}}
		/>
	</div>
{:else}
	<Input
		aria-label={aria_label ?? ctx.t('models.order_lines.fields.purchase_order_no')}
		{disabled}
		value={plainTextValue}
		oninput={(event) => {
			const tokens = splitKingdeePurchaseRefs(event.currentTarget.value);
			on_change(
				tokens.map((token) => ({
					purchase_order: null,
					purchase_order_line: null,
					external_po_no: token,
					allocated_qty: '',
					label: token
				}))
			);
		}}
	/>
{/if}
