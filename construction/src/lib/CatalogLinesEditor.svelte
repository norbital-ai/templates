<script lang="ts">
	import { watch } from '@norbital-ai/ui/behaviors';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext, PageContextFor } from '@norbital-ai/fuselage/page';
	import {
		toast,
		Badge,
		Button,
		Combobox,
		FieldControl,
		Icon,
		Input,
		Surface
	} from '@norbital-ai/ui';
	import { Debounced } from '@norbital-ai/ui/behaviors';
	import { Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { mulDecimal } from '@norbital-ai/fuselage/pure';
	import { formatTrimmed, moneyStr, toDecimal } from '../service/decimal/+service.js';
	import type { NormalizedPricedLine } from '../service/commercial_lines/+service.js';

	type Line = NormalizedPricedLine;

	let {
		ctx,
		value,
		disabled = false,
		projectId = null,
		parentContractId = null,
		parentDocumentId = null,
		onChange
	}: {
		ctx: Pick<
			PageContextFor<{
				query: {
					item_matrix: 'price_list';
					cost_estimates: 'takeoff';
					contracts: 'ledger';
					commercial_documents: 'ledger';
				};
			}>,
			'query' | 't'
		>;
		value: readonly Line[] | null | undefined;
		disabled?: boolean;
		projectId?: Id<'projects'> | null;
		parentContractId?: Id<'contracts'> | null;
		parentDocumentId?: Id<'commercial_documents'> | null;
		onChange: (next: readonly Line[] | null) => void;
	} = $props();

	const uid = $props.id();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const lines = $derived<readonly Line[]>(value ?? []);

	/** Catalogue items offered per search: the page shown, never the rows searched. */
	const CATALOG_PAGE = 20;
	let search = $state('');
	const term = new Debounced(() => search.trim(), 250);
	// The catalogue is searched on the server as the picker is typed into, never loaded whole.
	const catalogQuery = $derived(
		term.current === ''
			? ctx.query.item_matrix({
					name: 'price_list',
					as_of: 'approved',
					where: { active: { eq: true } },
					order_by: { code: 'asc' },
					limit: CATALOG_PAGE
				})
			: ctx.query.item_matrix({
					name: 'price_list',
					as_of: 'approved',
					where: { active: { eq: true } },
					search: term.current,
					limit: CATALOG_PAGE
				})
	);
	const takeoffQuery = $derived(
		projectId === null
			? null
			: ctx.query.cost_estimates({
					name: 'takeoff',
					where: { project_id: { eq: projectId }, status: { ne: 'void' } },
					limit: 1
				})
	);
	const parentContractQuery = $derived(
		parentContractId === null
			? null
			: ctx.query.contracts({
					name: 'ledger',
					where: { id: { eq: parentContractId } },
					limit: 1
				})
	);
	const parentDocumentQuery = $derived(
		parentDocumentId === null
			? null
			: ctx.query.commercial_documents({
					name: 'ledger',
					where: { id: { eq: parentDocumentId } },
					limit: 1
				})
	);
	const contextQueries = $derived([takeoffQuery, parentContractQuery, parentDocumentQuery]);
	const readError = $derived(
		catalogQuery.error ?? contextQueries.find((query) => query?.error)?.error ?? null
	);
	const reading = $derived(
		[catalogQuery, ...contextQueries].some((query) => query?.loading && !query.current)
	);

	const parentLines = $derived.by<readonly Line[]>(() => {
		const docLines = parentDocumentQuery?.current?.rows[0]?.lines;
		if (docLines && docLines.length > 0) return docLines;
		return parentContractQuery?.current?.rows[0]?.lines ?? [];
	});

	type CandidateEntry = {
		readonly key: string;
		readonly line: Line;
		readonly label: string;
		readonly description: string;
		readonly suffix: string;
		readonly group: string;
		readonly icon: string;
		readonly keywords: string;
	};

	const candidates = $derived.by<readonly CandidateEntry[]>(() => {
		const out: CandidateEntry[] = [];
		const seen = new Set<string>();

		// 1. Linked Parent PO / Contract lines first (so DOs, Invoices & VOs align directly)
		for (const pl of parentLines) {
			const key = `parent::${pl.bim_asset_key ?? pl.code}::${out.length}`;
			seen.add(`bim::${pl.bim_asset_key ?? ''}`);
			out.push({
				key,
				line: {
					...(pl.source != null ? { source: pl.source } : {}),
					code: pl.code,
					...(pl.bim_asset_key != null ? { bim_asset_key: pl.bim_asset_key } : {}),
					...(pl.storey != null ? { storey: pl.storey } : {}),
					...(pl.bim_express_ids != null ? { bim_express_ids: [...pl.bim_express_ids] } : {}),
					description: pl.description,
					unit: pl.unit,
					qty: pl.qty,
					unit_rate: pl.unit_rate,
					amount: pl.amount
				},
				label: pl.description,
				description: pl.storey ? `${pl.code} · ${pl.storey}` : pl.code,
				suffix: `${pl.qty} ${pl.unit} @ ${pl.unit_rate}`,
				group: t('priced_lines.group_parent'),
				icon: 'lucide:file-signature',
				keywords: `${pl.code} ${pl.description} ${pl.storey ?? ''}`
			});
		}

		// 2. Project BIM Takeoff Assets (from the project's single non-void BIM cost estimate)
		for (const b of takeoffQuery?.current?.rows[0]?.bim_assets ?? []) {
			if (!b.matrix_code || b.status === 'unmatched') continue;
			const dedupeKey = `bim::${b.asset_key}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			const qty = formatTrimmed(toDecimal(b.measured_qty), 3);
			const rate = moneyStr(toDecimal(b.unit_rate));
			const amount = moneyStr(mulDecimal(toDecimal(qty), toDecimal(rate)));
			out.push({
				key: `bim::${b.asset_key}`,
				line: {
					source: 'bim_asset',
					code: b.matrix_code,
					bim_asset_key: b.asset_key,
					storey: b.storey,
					...(b.sample_express_ids && b.sample_express_ids.length > 0
						? { bim_express_ids: [...b.sample_express_ids] }
						: {}),
					description: `${b.classification} (${b.storey})`,
					unit: b.unit,
					qty,
					unit_rate: rate,
					amount
				},
				label: `${b.classification} (${b.storey})`,
				description: `${b.matrix_code} · ${b.element_count} BIM`,
				suffix: `${qty} ${b.unit} @ ${rate}`,
				group: t('priced_lines.group_bim'),
				icon: 'lucide:box',
				keywords: `${b.matrix_code} ${b.classification} ${b.storey} ${b.ifc_class}`
			});
		}

		// 3. Active Item Matrix catalog (BIM asset catalog & Ad-hoc cost catalog)
		for (const item of catalogQuery.current?.rows ?? []) {
			const rate = moneyStr(toDecimal(item.unit_rate));
			const isBim = item.category === 'bim_asset';
			out.push({
				key: `cat::${item.code}`,
				line: {
					source: isBim ? 'bim_asset' : 'adhoc_catalog',
					code: item.code,
					description: item.name,
					unit: item.unit,
					qty: '1',
					unit_rate: rate,
					amount: rate
				},
				label: item.name,
				description: item.code,
				suffix: `${item.unit} @ ${rate}`,
				group: isBim ? t('priced_lines.group_bim_catalog') : t('priced_lines.group_adhoc_catalog'),
				icon: isBim ? 'lucide:layers' : 'lucide:receipt-text',
				keywords: `${item.code} ${item.name} ${item.unit}`
			});
		}

		return out;
	});

	const candidateByKey = $derived(new Map(candidates.map((c) => [c.key, c] as const)));
	// The server answers the catalogue's search; the parent and takeoff lines filter here, as the combobox would.
	const pickerOptions = $derived(
		candidates
			.filter(
				(c) =>
					c.key.startsWith('cat::') ||
					`${c.label} ${c.keywords} ${c.key}`.toLowerCase().includes(search.trim().toLowerCase())
			)
			.map((c) => ({
				value: c.key,
				label: c.label,
				description: c.description,
				suffix: c.suffix,
				group: c.group,
				icon: c.icon,
				keywords: c.keywords
			}))
	);

	let pickerValue = $state<string | null>(null);

	function emit(next: readonly Line[]): void {
		onChange(next.length === 0 ? null : [...next]);
	}

	function handlePick(key: string | null): void {
		pickerValue = null;
		if (!key) return;
		const chosen = candidateByKey.get(key);
		if (!chosen) return;
		emit([...lines, { ...chosen.line }]);
	}

	function copyFromParent(): void {
		if (parentLines.length === 0) return;
		emit(parentLines.map((l) => ({ ...l })));
	}

	function removeLine(index: number): void {
		emit(lines.filter((_, i) => i !== index));
	}

	function updateLine(index: number, patch: { qty?: string; unit_rate?: string }): void {
		emit(
			lines.map((line, i) => {
				if (i !== index) return line;
				const nextQty = patch.qty ?? line.qty;
				const nextRate = patch.unit_rate ?? line.unit_rate;
				const amount = moneyStr(mulDecimal(toDecimal(nextQty), toDecimal(nextRate)));
				return { ...line, qty: nextQty, unit_rate: nextRate, amount };
			})
		);
	}
	watch(
		() => (disabled ? undefined : readError?.message),
		(message) => {
			if (!message) return;
			const id = toast.error(message);
			return () => toast.dismiss(id);
		}
	);
</script>

<Stack gap="sm">
	{#each lines as line, idx ((line.bim_asset_key ?? line.code) + ':' + idx)}
		<Surface tone="subtle" padding="sm" radius="control">
			<Stack gap="xs">
				<Inline align="center" justify="between" gap="sm">
					<Cluster align="center" gap="xs" class="min-w-0">
						<span class="font-mono text-micro text-muted-foreground">{line.code}</span>
						<Badge variant="outline">
							{line.source === 'adhoc_catalog'
								? t('priced_lines.badge_catalog')
								: t('priced_lines.badge_bim')}
						</Badge>
						{#if line.storey}
							<Badge variant="default">{line.storey}</Badge>
						{/if}
					</Cluster>
					<Button
						size="icon"
						variant="ghost"
						class="shrink-0"
						{disabled}
						hint={t('priced_lines.remove_line')}
						onclick={() => removeLine(idx)}
					>
						<Icon name="lucide:trash-2" class="size-3.5" />
					</Button>
				</Inline>
				<p class="text-sm font-medium text-foreground">{line.description}</p>
				<Grid minimum="compact" gap="sm">
					<FieldControl
						id={`${uid}-pl-qty-${idx}`}
						label={`${t('priced_lines.col_qty')} (${line.unit})`}
					>
						<Input
							id={`${uid}-pl-qty-${idx}`}
							inputmode="decimal"
							enterkeyhint="next"
							value={line.qty}
							{disabled}
							oninput={(e) => updateLine(idx, { qty: e.currentTarget.value })}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-pl-rate-${idx}`} label={t('priced_lines.col_rate')}>
						<Input
							id={`${uid}-pl-rate-${idx}`}
							inputmode="decimal"
							enterkeyhint="next"
							value={line.unit_rate}
							{disabled}
							oninput={(e) => updateLine(idx, { unit_rate: e.currentTarget.value })}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-pl-amt-${idx}`} label={t('priced_lines.col_amount')} readonly>
						<span class="text-sm tabular-nums">{line.amount}</span>
					</FieldControl>
				</Grid>
			</Stack>
		</Surface>
	{/each}

	{#if !disabled}
		<Cluster align="center" gap="sm">
			<div class="min-w-0 flex-1 basis-48">
				<Combobox
					options={pickerOptions}
					value={pickerValue}
					status={readError ? 'failed' : reading ? 'loading' : 'idle'}
					placeholder={t('priced_lines.pick_catalog_line')}
					on_search={(query) => (search = query)}
					on_change={handlePick}
				/>
			</div>
			{#if parentLines.length > 0 && lines.length === 0}
				<Button variant="outline" onclick={copyFromParent}>
					<Icon name="lucide:copy" class="size-3.5" />
					{t('priced_lines.copy_parent_lines', { count: parentLines.length })}
				</Button>
			{/if}
		</Cluster>
	{/if}
</Stack>
