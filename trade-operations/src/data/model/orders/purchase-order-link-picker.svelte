<script lang="ts">
	// Searchable Purchase Order link picker for Sales Order lines.
	// Policy-driven: when the viewer's catalog grants purchasing order access (`source_purchase_orders`),
	// lets them pick a mirrored PO (or specific PO line matching the product) and still fall back to
	// external PO text for unmirrored Kingdee POs; otherwise degrades cleanly to plain `purchase_order_no` text.
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Input, format } from '@norbital-ai/ui';
	import { purchaseOrderRef } from '../../../service/purchase_link/+service.js';
	import { displayUnit, isKgUnit, priceToDisplay } from '../../../service/quantities/+service.js';

	export type PurchaseOrderSelection = {
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly purchase_order_no: string;
	};

	let {
		ctx,
		product,
		purchase_order,
		purchase_order_line,
		purchase_order_no,
		disabled = false,
		aria_label,
		on_change
	}: {
		ctx: PageContext;
		product: Id<'products'> | null;
		purchase_order: Id<'orders'> | null;
		purchase_order_line: Id<'order_lines'> | null;
		purchase_order_no: string;
		disabled?: boolean;
		aria_label?: string;
		on_change: (next: PurchaseOrderSelection) => void;
	} = $props();

	// Policy-driven check: never hardcode role names.
	const canPickPurchaseOrder = $derived(
		Boolean(ctx.catalog?.source_purchase_orders && ctx.catalog?.orders?.fields?.kingdee)
	);

	let search = $state('');
	let opened = $state(false);
	const trimmedSearch = $derived(search.trim());

	const posRead = $derived(
		canPickPurchaseOrder && (opened || purchase_order !== null)
			? ctx.query.orders({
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
		return out.toSorted((a, b) => Number(b.matchesProduct) - Number(a.matchesProduct));
	});

	const currentValue = $derived.by((): string | null => {
		if (purchase_order !== null) {
			const exact = `${purchase_order}::${purchase_order_line ?? ''}`;
			if (choices.some((c) => c.value === exact)) return exact;
			const byPo = choices.find((c) => c.poId === purchase_order);
			return byPo?.value ?? exact;
		}
		return purchase_order_no.trim() !== '' ? `ext:${purchase_order_no.trim()}` : null;
	});

	const options = $derived.by(() => {
		const base = choices.map((c) => ({
			value: c.value,
			label: `${c.label} (${c.detail})`
		}));
		if (
			purchase_order === null &&
			purchase_order_no.trim() !== '' &&
			!base.some((o) => o.value === `ext:${purchase_order_no.trim()}`)
		) {
			base.unshift({
				value: `ext:${purchase_order_no.trim()}`,
				label: purchase_order_no.trim()
			});
		}
		return base;
	});

	const externalOption = $derived.by(() => {
		if (!trimmedSearch) return null;
		const exact = choices.some((c) => c.poNo.toLowerCase() === trimmedSearch.toLowerCase());
		if (exact) return null;
		return {
			prefix: ctx.t('orders.po_link.use_external'),
			label: trimmedSearch,
			on_create: () => {
				on_change({
					purchase_order: null,
					purchase_order_line: null,
					purchase_order_no: trimmedSearch
				});
				search = '';
				opened = false;
			}
		};
	});
</script>

{#if canPickPurchaseOrder}
	<Combobox
		open={opened}
		on_open_change={(next) => (opened = next)}
		{options}
		value={currentValue}
		placeholder={ctx.t('orders.po_link.placeholder')}
		search_placeholder={ctx.t('orders.po_link.search')}
		{disabled}
		aria-label={aria_label ?? ctx.t('models.order_lines.fields.purchase_order_no')}
		on_search={(q) => (search = q)}
		create_option={externalOption}
		on_change={(next) => {
			if (next === null) {
				on_change({ purchase_order: null, purchase_order_line: null, purchase_order_no: '' });
				return;
			}
			if (next.startsWith('ext:')) {
				on_change({
					purchase_order: null,
					purchase_order_line: null,
					purchase_order_no: next.slice(4)
				});
				return;
			}
			const found = choices.find((c) => c.value === next);
			if (found) {
				on_change({
					purchase_order: found.poId,
					purchase_order_line: found.poLineId,
					purchase_order_no: found.poNo
				});
			}
		}}
	/>
{:else}
	<Input
		aria-label={aria_label ?? ctx.t('models.order_lines.fields.purchase_order_no')}
		{disabled}
		value={purchase_order_no}
		oninput={(event) =>
			on_change({
				purchase_order: null,
				purchase_order_line: null,
				purchase_order_no: event.currentTarget.value
			})}
	/>
{/if}
