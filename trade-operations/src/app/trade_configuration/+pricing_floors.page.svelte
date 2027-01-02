<script lang="ts">
	import { workspaceCurrency } from '../../service/period/+service.js';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'pricing_floors'> } = $props();
	import { PlainDate, type CurrencyCode } from '@norbital-ai/fuselage';
	import { BigDecimal, DateTime, Effect } from 'effect';
	import { fork } from '@norbital-ai/ui/effect';
	import {
		toast,
		confirm_action,
		Combobox,
		CustomView,
		DateMatrix,
		type DateMatrixChange,
		InputGroup,
		notify_outcome,
		ScopeBar,
		Tabs,
		TimeInput,
		use_act
	} from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import {
		buildFloorMatrixXlsx,
		FloorMatrixError,
		parseFloorMatrixXlsx
	} from './floor-matrix-xlsx.js';
	import { priceBookReads } from '../../lib/price-book-reads.js';
	import {
		buildFloorMatrixExportRows,
		monthDays,
		planFloorMatrixImport,
		priceBookCountsRead,
		priceBookExportMonthRead,
		priceBookExportPriorRead,
		priceBookExportProductsRead,
		priceBookFloors,
		priceBookImportFloorsRead,
		priceBookImportTermsRead,
		priceBookImportProductsRead,
		priceBookMonths,
		priceBookRows,
		priceBookTermsRead,
		warehouseRegionLabels,
		type FloorMatrixImportIssue,
		type PriceEdit,
		type PriceRow
	} from '../../service/price_book/+service.js';
	import { readAllPages, reportPages } from '../../service/trade_reports/io.js';
	import BrandList from './brand-list.svelte';
	import ProductRules from './product-rules.svelte';
	import ListState from '../../lib/ui/list-state.svelte';
	import { downloadWorkbook } from '../../lib/xlsx.js';

	const settings = ctx.query.commercial_settings({
		name: 'default',
		where: { code: { eq: 'default' } },
		limit: 1
	});
	const rules = $derived(settings.current?.rows[0]);
	const setFloorRule = (floor_rule: 'warn' | 'approve' | 'refuse') =>
		rules &&
		save.run(
			ctx.update.commercial_settings([
				{ target: { id: rules.id, revision: rules.revision }, set: { floor_rule } }
			])
		);
	const clock = ctx.clock('day');
	const today = clock.today;
	const currentMonth = today.slice(0, 7);
	const counts = ctx.query.pricing_floors(priceBookCountsRead);
	// fuselage-check:allow page-read-limit -- every warehouse: the regions a book may be of, and their names
	const warehouses = ctx.query.warehouses({ name: 'row', limit: 10_000 });
	const groups = $derived.by(() => {
		const regions = warehouses.current?.rows ?? [];
		const regionLabels = warehouseRegionLabels(regions);
		const names = new Map<string, string[]>();
		for (const warehouse of regions) {
			if (!warehouse.group_code) continue;
			const list = names.get(warehouse.group_code) ?? [];
			list.push(warehouse.name);
			names.set(warehouse.group_code, list);
		}
		const codes = new Set(names.keys());
		for (const row of counts.current?.rows ?? []) codes.add(row.key.group_code);
		return [...codes].sort().map((code) => {
			const groupLabel = regionLabels.get(code);
			const list = names.get(code);
			return {
				value: code,
				label:
					groupLabel && groupLabel !== code
						? groupLabel
						: list
							? `${code} · ${list.join(', ')}`
							: code
			};
		});
	});
	/** The group and currency that already hold the most prices, so the book opens on a real pair. */
	const defaultPair = $derived.by(() => {
		const pairs = new Map<string, { group: string; currency: CurrencyCode; count: number }>();
		for (const bucket of counts.current?.rows ?? []) {
			const row = bucket.key;
			const key = JSON.stringify([row.group_code, row.currency]);
			const found = pairs.get(key);
			if (found) found.count += bucket.count;
			else pairs.set(key, { group: row.group_code, currency: row.currency, count: bucket.count });
		}
		return (
			[...pairs.values()].sort(
				(a, b) =>
					b.count - a.count ||
					a.group.localeCompare(b.group) ||
					a.currency.localeCompare(b.currency)
			)[0] ?? null
		);
	});
	let chosenGroup = $state<string | null>(null);
	let chosenCurrency = $state<CurrencyCode | null>(null);
	let chosenMonth = $state<string | null>(null);
	const group = $derived(chosenGroup ?? defaultPair?.group ?? groups[0]?.value ?? null);
	const currencies = $derived(
		[
			...new Set(
				(counts.current?.rows ?? [])
					.filter((row) => row.key.group_code === group)
					.map((row) => row.key.currency)
			)
		].sort((a, b) => a.localeCompare(b))
	);
	// A workbook has no currency column. Users must be able to choose one even for the first import.
	const currencyCode = (code: string | null): code is CurrencyCode =>
		code !== null && /^[A-Z]{3}$/.test(code);
	const availableCurrencies = Intl.supportedValuesOf('currency').filter(currencyCode);
	const currencyOptions = $derived([
		...new Set([...currencies, workspaceCurrency, ...availableCurrencies])
	]);
	const currency = $derived(
		chosenCurrency !== null && currencyOptions.includes(chosenCurrency)
			? chosenCurrency
			: (currencies.find((value) => value === workspaceCurrency) ?? currencies[0] ?? null)
	);
	const activeCurrency = $derived<CurrencyCode>(currency ?? workspaceCurrency);
	const months = $derived(counts.current ? priceBookMonths(counts.current, group, currency) : []);
	const month = $derived(
		chosenMonth ?? (months.includes(currentMonth) ? currentMonth : (months[0] ?? currentMonth))
	);
	const book = $derived.by(() => {
		if (group === null || currency === null) return null;
		// fuselage-check:allow page-read-waterfall -- the book opens on the region and currency that hold the most prices, which only the catalog tells
		return priceBookReads(ctx, group, currency, month);
	});
	const days = $derived(monthDays(month));
	const weekday = $derived(
		new Intl.DateTimeFormat(ctx.locale, { weekday: 'narrow', timeZone: 'UTC' })
	);
	const rows = $derived(
		book?.products.current && book.pricing_floors.current && group !== null && currency !== null
			? priceBookRows(book.products.current.rows, book.pricing_floors.current.rows, {
					group_code: group,
					currency,
					month
				})
			: []
	);

	/** What of the products is being set: their price floors, who handles each brand, or how the order form lists them. */
	let view = $state('floors');
	const save = use_act(ctx);
	/** The workbook on its way in or out: one at a time. */
	let busy = $state<'idle' | 'uploading' | 'downloading'>('idle');
	let fileInput = $state<HTMLInputElement | null>(null);
	const rowByKey = $derived(new Map(rows.map((row) => [row.key, row])));
	const priceAt = (key: string, day: string) => {
		const cell = rowByKey.get(key)?.cells[day];
		return cell ? BigDecimal.format(BigDecimal.fromStringUnsafe(cell.floor_price)) : '';
	};
	const priceProblem = (key: string, day: string, raw: string) =>
		(raw === '' && priceAt(key, day) === '') ||
		(/^\d+(\.\d+)?$/.test(raw) && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(raw)))
			? null
			: ctx.t('component.price_floor_positive');
	// every row shown so far: a price set in one book is saved while another shows
	const shownRows = new Map<string, PriceRow>();
	const matrixRows = (shown: readonly PriceRow[]) =>
		shown.map((row) => {
			shownRows.set(row.key, row);
			return { id: row.key, label: row.name, sublabel: `${row.code} · ${row.unit}` };
		});
	const savePrices = (changes: readonly DateMatrixChange[]) =>
		Effect.gen(function* () {
			const edits = changes.flatMap(({ row: key, column, value }): readonly PriceEdit[] => {
				const row = shownRows.get(key);
				const day = PlainDate.parse(column);
				return row && day ? [{ row, day, price: value }] : [];
			});
			const floors = priceBookFloors(
				edits,
				yield* ctx.query.pricing_floors(priceBookTermsRead(edits))
			);
			if (floors.length === 0) return;
			notify_outcome(
				ctx,
				yield* ctx.import.pricing_floors({ rows: floors, on_conflict: 'update' })
			);
		});
	function create() {
		ctx.open('pricing_floors', 'new', {
			values: {
				...(group === null ? {} : { group_code: group }),
				...(currency === null ? {} : { currency }),
				effective_on: PlainDate.unsafe(`${month}-01`)
			}
		});
	}
	const downloadMatrix = (): Effect.Effect<void, Error> =>
		Effect.gen(function* () {
			const targetCurrency = activeCurrency;
			const targetMonth = month;
			const targetDays = monthDays(targetMonth);
			const stamp = DateTime.formatIso(yield* DateTime.now);
			const read = priceBookExportMonthRead(targetCurrency, targetMonth);
			const first = yield* Effect.all(
				{
					products: ctx.query.products(priceBookExportProductsRead),
					pricing_floors: ctx.query.pricing_floors(read)
				},
				{ concurrency: 'unbounded' }
			);
			const [products, monthFloors] = yield* Effect.all(
				[
					reportPages(first.products, (after) =>
						ctx.query.products({ ...priceBookExportProductsRead, after })
					),
					reportPages(first.pricing_floors, (after) => ctx.query.pricing_floors({ ...read, after }))
				],
				{ concurrency: 2 }
			);
			// A populated month already has the newest price for every pair it exports.
			const prior = priceBookExportPriorRead(targetCurrency, targetMonth);
			const priorFloors = monthFloors.length
				? []
				: yield* readAllPages((after) =>
						ctx.query.pricing_floors({ ...prior, ...(after ? { after } : {}) })
					);
			const exportRows = buildFloorMatrixExportRows({
				month: targetMonth,
				warehouses: warehouses.current?.rows ?? [],
				products,
				monthFloors,
				priorFloors
			});
			const bytes = yield* buildFloorMatrixXlsx(targetDays, exportRows, { stamp });
			downloadWorkbook(`price-book-${targetCurrency}-${targetMonth}.xlsx`, bytes);
		}).pipe(
			Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause))))
		);

	function downloadBook() {
		if (busy !== 'idle') return;
		busy = 'downloading';
		fork(
			downloadMatrix().pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						toast.error(error.message);
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						busy = 'idle';
					})
				)
			)
		);
	}

	/** Why the workbook cannot be downloaded or imported now. */
	const bookBusy = () =>
		busy === 'uploading'
			? ctx.t('component.price_book_uploading')
			: busy === 'downloading' || !counts.current || !warehouses.current
				? ctx.t('component.price_book_loading')
				: null;
	const describeIssue = (issue: FloorMatrixImportIssue): string => {
		const detail = issue.raw ? ` (${issue.raw})` : '';
		const reason = ctx.t(`component.price_book_issue.${issue.reason}`);
		return `#${issue.rowNo} ${issue.column}: ${reason}${detail}`;
	};

	function handleMatrixFile(event: Event) {
		const input = event.currentTarget;
		if (!(input instanceof HTMLInputElement)) return;
		const file = input.files?.[0];
		input.value = '';
		if (!file || busy !== 'idle') return;
		busy = 'uploading';
		const targetCurrency = activeCurrency;
		const targetMonth = month;
		const regions = warehouses.current?.rows ?? [];
		const knownGroups = groups.map((g) => g.value);
		fork(
			Effect.gen(function* () {
				const buffer = yield* Effect.tryPromise({
					try: () => file.arrayBuffer(),
					catch: () =>
						new FloorMatrixError({
							code: 'unreadable',
							message: ctx.t('component.price_book_issue.unreadable')
						})
				});
				const parsed = yield* parseFloorMatrixXlsx(new Uint8Array(buffer), targetMonth);
				const codes = [...new Set(parsed.cells.map((cell) => cell.code).filter(Boolean))];
				const productsRead = priceBookImportProductsRead(codes);
				const products = codes.length
					? yield* readAllPages((after) =>
							ctx.query.products({ ...productsRead, ...(after ? { after } : {}) })
						)
					: [];
				const productIds = products.map((product) => product.id);
				const readPrices = (period?: string) => {
					const read = priceBookImportFloorsRead(targetCurrency, productIds, period);
					return readAllPages((after) =>
						ctx.query.pricing_floors({ ...read, ...(after ? { after } : {}) })
					);
				};
				const snapshot = productIds.length
					? yield* Effect.all(
							{
								prices: readPrices(targetMonth),
								terms: ctx.query.pricing_floors(
									priceBookImportTermsRead(targetCurrency, productIds)
								)
							},
							{ concurrency: 2 }
						)
					: null;
				// If the grouped result is incomplete, page the full history to preserve exact validation.
				const existing = snapshot?.terms.next ? yield* readPrices() : (snapshot?.prices ?? []);
				const plan = planFloorMatrixImport({
					parsed,
					currency: targetCurrency,
					warehouses: regions,
					knownGroups,
					products,
					...(snapshot && !snapshot.terms.next ? { terms: snapshot.terms.rows } : {}),
					existing
				});
				if (plan.issues.length > 0) {
					const stale = plan.issues.some((issue) => issue.reason === 'stale');
					const preview = plan.issues.slice(0, 5).map(describeIssue).join('; ');
					const extra = plan.issues.length > 5 ? ` (+${plan.issues.length - 5})` : '';
					toast.error(
						stale
							? `${ctx.t('errors.price_book_stale')} (${preview}${extra})`
							: `${ctx.t('component.price_book_upload_errors', { count: String(plan.issues.length) })} ${preview}${extra}`
					);
					return;
				}
				if (plan.rows.length === 0) {
					toast.info(ctx.t('component.price_book_no_changes'));
					return;
				}
				const added = plan.rows.filter((row) => row.import_revision === 0).length;
				const confirmed = yield* confirm_action({
					title: ctx.t('component.price_book_review', {
						month: targetMonth,
						currency: targetCurrency
					}),
					body:
						ctx.t('component.price_book_review_counts', {
							regions: String(new Set(plan.rows.map((row) => row.group_code)).size),
							added: String(added),
							updated: String(plan.rows.length - added),
							unchanged: String(plan.unchanged)
						}) +
						(parsed.stamp === null && added !== plan.rows.length
							? ' ' + ctx.t('component.price_book_no_stamp')
							: ''),
					cancel_label: ctx.t('component.cancel'),
					confirm_label: ctx.t('component.price_book_import')
				});
				if (!confirmed) return;
				const outcome = yield* ctx.import.pricing_floors({
					rows: plan.rows,
					on_conflict: 'update'
				});
				if (outcome.kind === 'committed') {
					toast.success(
						ctx.t('component.price_book_uploaded', { count: String(plan.rows.length) })
					);
				} else {
					notify_outcome(ctx, outcome);
				}
			}).pipe(
				Effect.catch((cause) =>
					Effect.sync(() => {
						toast.error(
							cause instanceof FloorMatrixError
								? ctx.t(`component.price_book_issue.${cause.code}`)
								: 'message' in cause && typeof cause.message === 'string'
									? cause.message
									: String(cause)
						);
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						busy = 'idle';
					})
				)
			)
		);
	}
</script>

<input
	bind:this={fileInput}
	type="file"
	accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	class="sr-only"
	onchange={handleMatrixFile}
/>

{#snippet groupControl()}
	<Combobox
		id="price-book-group"
		aria-label={ctx.t('component.price_book_region')}
		class="w-auto"
		options={groups}
		value={group}
		on_change={(value) => (chosenGroup = value)}
		placeholder={ctx.t('models.pricing_floors.fields.group_code')}
	/>
{/snippet}

{#snippet currencyControl()}
	<Combobox
		id="price-book-currency"
		aria-label={ctx.t('models.pricing_floors.fields.currency')}
		class="w-auto"
		options={currencyOptions.map((value) => ({ value, label: value }))}
		value={activeCurrency}
		on_change={(value) => (chosenCurrency = currencyCode(value) ? value : null)}
		placeholder={ctx.t('models.pricing_floors.fields.currency')}
	/>
{/snippet}

{#snippet monthControl()}
	<TimeInput
		{ctx}
		id="price-book-month"
		of="date"
		precision="month"
		value={`${month}-01`}
		on_change={(date: string | null) => {
			if (date !== null) chosenMonth = date.slice(0, 7);
		}}
	/>
{/snippet}

{#snippet floorRuleControl()}
	<InputGroup
		label={ctx.t('component.price_book_floor_rule')}
		for="price-book-floor-rule"
		class="w-auto"
	>
		<Combobox
			id="price-book-floor-rule"
			searchable={false}
			options={(['warn', 'approve', 'refuse'] as const).map((value) => ({
				value,
				label: ctx.t(`models.commercial_settings.fields.floor_rule.${value}`)
			}))}
			value={rules?.floor_rule ?? null}
			disabled={!rules || save.pending}
			on_change={(value) => {
				if (value) setFloorRule(value);
			}}
		/>
	</InputGroup>
{/snippet}

{#snippet bookScopeBar()}
	<div class="flex min-w-0 flex-1 items-center" {@attach ctx.ui.landmarks?.anchor('scope')}>
		<ScopeBar
			label={ctx.t('component.price_book_scope')}
			items={[
				{
					key: 'group',
					label: ctx.t('component.price_book_region'),
					active: chosenGroup !== null && group !== defaultPair?.group,
					snippet: groupControl
				},
				{
					key: 'currency',
					label: ctx.t('models.pricing_floors.fields.currency'),
					active:
						chosenCurrency !== null &&
						activeCurrency !== (defaultPair?.currency ?? workspaceCurrency),
					snippet: currencyControl
				},
				{
					key: 'month',
					label: ctx.t('component.price_book_month'),
					active: month !== currentMonth,
					snippet: monthControl
				},
				{
					key: 'floor_rule',
					label: ctx.t('component.price_book_floor_rule'),
					active: false,
					snippet: floorRuleControl
				}
			]}
		/>
	</div>
{/snippet}

{#snippet bookState()}
	<ListState
		{ctx}
		failure={(
			counts.error ??
			warehouses.error ??
			book?.pricing_floors.error ??
			book?.products.error
		)?.message ?? null}
		loading={counts.loading ||
			warehouses.loading ||
			Boolean(book?.pricing_floors.loading || book?.products.loading)}
		title={ctx.t('component.price_book_empty_edit')}
	/>
{/snippet}

{#snippet priceBook()}
	<CustomView
		{ctx}
		model="pricing_floors"
		key="monthly_price_book"
		landmark="monthly_price_book"
		of={rows}
		fields={[
			{ field: 'name', label: ctx.t('models.pricing_floors.fields.product') },
			{ field: 'code', label: ctx.t('models.products.fields.source_number') }
		]}
		empty={false}
		toolbar={{
			title: false,
			description: ctx.t('component.price_book_help'),
			new: create,
			trailing: bookScopeBar,
			actions: [
				{
					icon: 'lucide:download',
					name: ctx.t('component.price_book_download_xlsx'),
					run: downloadBook,
					disabled: bookBusy
				},
				{
					icon: 'lucide:upload',
					landmark: 'upload',
					name: ctx.t('component.price_book_upload_xlsx'),
					run: () => fileInput?.click(),
					disabled: bookBusy
				}
			]
		}}
	>
		{#snippet children(shown)}
			<Stack gap="sm" size="fill">
				{#if rows.length === 0}{@render bookState()}{/if}
				<!-- kept while a book loads or a search finds none: it holds the prices not yet saved -->
				<Stack
					size="fill"
					gap="none"
					hidden={rows.length === 0}
					{@attach ctx.ui.landmarks?.anchor('book')}
				>
					<DateMatrix
						rows={matrixRows(shown)}
						columns={days.map((day) => ({
							id: day,
							label: String(Number(day.slice(-2))),
							sublabel: weekday.format(new Date(day)),
							weekend: new Date(day).getUTCDay() % 6 === 0,
							today: day === today
						}))}
						value={priceAt}
						validate={priceProblem}
						grant="allow"
						on_save={savePrices}
						numeric
					/>
				</Stack>
			</Stack>
		{/snippet}
	</CustomView>
{/snippet}

{#snippet brands()}<BrandList {ctx} />{/snippet}
{#snippet listing()}<ProductRules {ctx} />{/snippet}

<AppShell
	description={ctx.t('settings.pricing.description')}
	icon="lucide:package"
	title={ctx.t('section.pricing')}
	variant="full"
>
	<Stack size="fill" gap="sm">
		<Tabs
			value={view}
			on_value_change={(next) => (view = next)}
			tabs={[
				// kept while another view shows: it holds the prices not yet saved
				{
					name: 'floors',
					title: ctx.t('settings.products.floors'),
					body: priceBook,
					keep_alive: true
				},
				{ name: 'brands', title: ctx.t('settings.products.brands'), body: brands },
				{ name: 'rules', title: ctx.t('settings.products.rules'), body: listing }
			]}
		/>
	</Stack>
</AppShell>
