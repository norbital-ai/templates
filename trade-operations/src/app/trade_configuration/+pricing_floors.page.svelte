<script lang="ts">
	import { workspaceCurrency } from '../../lib/workspace-defaults.js';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { PlainDate, type CurrencyCode } from '@norbital-ai/fuselage';
	import { BigDecimal, DateTime, Effect } from 'effect';
	import { fork } from '@norbital-ai/ui/effect';
	import {
		Button,
		Icon,
		confirm_action,
		Combobox,
		CustomView,
		DateMatrix,
		type DateMatrixChange,
		InputGroup,
		notify_outcome,
		open_record,
		TableSkeleton,
		TimeInput,
		use_act
	} from '@norbital-ai/ui';
	import { AppShell, Cluster, Stack } from '@norbital-ai/ui/layout';
	import {
		buildFloorMatrixXlsx,
		FloorMatrixError,
		parseFloorMatrixXlsx
	} from './floor-matrix-xlsx.js';
	import {
		buildFloorMatrixExportRows,
		monthDays,
		planFloorMatrixImport,
		priceBookCatalogRead,
		priceBookExportMonthRead,
		priceBookExportPriorRead,
		priceBookFloors,
		priceBookImportFloorsRead,
		priceBookImportTermsRead,
		priceBookImportProductsRead,
		priceBookMonths,
		priceBookRead,
		priceBookRows,
		priceBookTermsRead,
		warehouseRegionLabels,
		type FloorMatrixImportIssue,
		type PriceEdit,
		type PriceRow
	} from './price-book.js';
	import { readAllPages, reportPages } from '../../lib/reports.js';
	import { downloadWorkbook } from '../../lib/xlsx.js';

	const settings = ctx.query({
		commercial_settings: { where: { code: { eq: 'default' } }, limit: 1 }
	});
	const rules = $derived(settings.current?.commercial_settings.rows[0]);
	const setFloorRule = (floor_rule: 'warn' | 'approve' | 'refuse') =>
		rules &&
		save.run(
			ctx.act({
				'commercial_settings.update': [
					{ target: { id: rules.id, revision: rules.revision }, set: { floor_rule } }
				]
			})
		);
	const clock = ctx.clock('day');
	const today = clock.today;
	const currentMonth = today.slice(0, 7);
	const catalog = ctx.query(priceBookCatalogRead);
	const groups = $derived.by(() => {
		const warehouses = catalog.current?.warehouses.rows ?? [];
		const regionLabels = warehouseRegionLabels(warehouses);
		const names = new Map<string, string[]>();
		for (const warehouse of warehouses) {
			if (!warehouse.group_code) continue;
			const list = names.get(warehouse.group_code) ?? [];
			list.push(warehouse.name);
			names.set(warehouse.group_code, list);
		}
		const codes = new Set(names.keys());
		for (const row of catalog.current?.pricing_floors.rows ?? []) codes.add(row.key.group_code);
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
		const counts = new Map<string, { group: string; currency: CurrencyCode; count: number }>();
		for (const bucket of catalog.current?.pricing_floors.rows ?? []) {
			const row = bucket.key;
			const key = JSON.stringify([row.group_code, row.currency]);
			const found = counts.get(key);
			if (found) found.count += bucket.count;
			else counts.set(key, { group: row.group_code, currency: row.currency, count: bucket.count });
		}
		return (
			[...counts.values()].sort(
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
				(catalog.current?.pricing_floors.rows ?? [])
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
	const months = $derived(catalog.current ? priceBookMonths(catalog.current, group, currency) : []);
	const month = $derived(
		chosenMonth ?? (months.includes(currentMonth) ? currentMonth : (months[0] ?? currentMonth))
	);
	const book = $derived(
		group !== null && currency !== null ? ctx.query(priceBookRead(group, currency, month)) : null
	);
	const days = $derived(monthDays(month));
	const weekday = $derived(
		new Intl.DateTimeFormat(ctx.locale, { weekday: 'narrow', timeZone: 'UTC' })
	);
	const rows = $derived(
		book?.current && group !== null && currency !== null
			? priceBookRows(book.current, { group_code: group, currency, month })
			: []
	);

	const save = use_act(ctx);
	type BookFeedback = { readonly kind: 'error' | 'notice'; readonly message: string };
	let uploading = $state(false);
	let downloading = $state(false);
	let feedbackMessage = $state<BookFeedback | null>(null);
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
			const floors = priceBookFloors(edits, yield* ctx.query(priceBookTermsRead(edits)));
			if (floors.length === 0) return;
			notify_outcome(
				ctx,
				yield* ctx.act({ 'pricing_floors.import': { rows: floors, on_conflict: 'update' } })
			);
		});
	function create() {
		open_record('pricing_floors', 'new', {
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
			const monthAnswer = yield* ctx.query(read);
			const [products, monthFloors] = yield* Effect.all(
				[
					reportPages(monthAnswer.products, (after) =>
						ctx.query({ products: { ...read.products, after } }).pipe(Effect.map((r) => r.products))
					),
					reportPages(monthAnswer.pricing_floors, (after) =>
						ctx
							.query({ pricing_floors: { ...read.pricing_floors, after } })
							.pipe(Effect.map((r) => r.pricing_floors))
					)
				],
				{ concurrency: 2 }
			);
			// A populated month already has the newest price for every pair it exports.
			const prior = priceBookExportPriorRead(targetCurrency, targetMonth);
			const priorFloors = monthFloors.length
				? []
				: yield* readAllPages((after) =>
						ctx
							.query({ pricing_floors: { ...prior.pricing_floors, ...(after ? { after } : {}) } })
							.pipe(Effect.map((r) => r.pricing_floors))
					);
			const exportRows = buildFloorMatrixExportRows({
				month: targetMonth,
				warehouses: catalog.current?.warehouses.rows ?? [],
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
		if (downloading) return;
		feedbackMessage = null;
		downloading = true;
		fork(
			downloadMatrix().pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						feedbackMessage = { kind: 'error', message: error.message };
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						downloading = false;
					})
				)
			)
		);
	}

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
		if (!file || uploading) return;
		feedbackMessage = null;
		uploading = true;
		const targetCurrency = activeCurrency;
		const targetMonth = month;
		const warehouses = catalog.current?.warehouses.rows ?? [];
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
							ctx
								.query({ products: { ...productsRead.products, ...(after ? { after } : {}) } })
								.pipe(Effect.map((r) => r.products))
						)
					: [];
				const productIds = products.map((product) => product.id);
				const readPrices = (period?: string) => {
					const read = priceBookImportFloorsRead(targetCurrency, productIds, period);
					return readAllPages((after) =>
						ctx
							.query({ pricing_floors: { ...read.pricing_floors, ...(after ? { after } : {}) } })
							.pipe(Effect.map((r) => r.pricing_floors))
					);
				};
				const snapshot = productIds.length
					? yield* Effect.all(
							{
								prices: readPrices(targetMonth),
								terms: ctx
									.query(priceBookImportTermsRead(targetCurrency, productIds))
									.pipe(Effect.map((r) => r.pricing_floors))
							},
							{ concurrency: 2 }
						)
					: null;
				// If the grouped result is incomplete, page the full history to preserve exact validation.
				const existing = snapshot?.terms.next ? yield* readPrices() : (snapshot?.prices ?? []);
				const plan = planFloorMatrixImport({
					parsed,
					currency: targetCurrency,
					warehouses,
					knownGroups,
					products,
					...(snapshot && !snapshot.terms.next ? { terms: snapshot.terms.rows } : {}),
					existing
				});
				if (plan.issues.length > 0) {
					const stale = plan.issues.some((issue) => issue.reason === 'stale');
					const preview = plan.issues.slice(0, 5).map(describeIssue).join('; ');
					const extra = plan.issues.length > 5 ? ` (+${plan.issues.length - 5})` : '';
					feedbackMessage = {
						kind: 'error',
						message: stale
							? `${ctx.t('errors.price_book_stale')} (${preview}${extra})`
							: `${ctx.t('component.price_book_upload_errors', { count: String(plan.issues.length) })} ${preview}${extra}`
					};
					return;
				}
				if (plan.rows.length === 0) {
					feedbackMessage = { kind: 'notice', message: ctx.t('component.price_book_no_changes') };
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
				const outcome = yield* ctx.act({
					'pricing_floors.import': {
						rows: plan.rows,
						on_conflict: 'update'
					}
				});
				if (outcome.kind === 'committed') {
					feedbackMessage = {
						kind: 'notice',
						message: ctx.t('component.price_book_uploaded', {
							count: String(plan.rows.length)
						})
					};
				} else {
					notify_outcome(ctx, outcome);
					feedbackMessage =
						outcome.kind === 'pending_approval'
							? { kind: 'notice', message: ctx.t('component.sync_pending_approval') }
							: null;
				}
			}).pipe(
				Effect.catch((cause) =>
					Effect.sync(() => {
						feedbackMessage = {
							kind: 'error',
							message:
								cause instanceof FloorMatrixError
									? ctx.t(`component.price_book_issue.${cause.code}`)
									: 'message' in cause && typeof cause.message === 'string'
										? cause.message
										: String(cause)
						};
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						uploading = false;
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

{#snippet bookScope()}
	<Cluster gap="sm" align="center" class="max-w-full" {@attach ctx.ui.landmarks?.anchor('scope')}>
		<InputGroup label={ctx.t('component.price_book_region')} for="price-book-group">
			<Combobox
				id="price-book-group"
				options={groups}
				value={group}
				on_change={(value) => (chosenGroup = value)}
				placeholder={ctx.t('models.pricing_floors.fields.group_code')}
			/>
		</InputGroup>
		<InputGroup label={ctx.t('models.pricing_floors.fields.currency')} for="price-book-currency">
			<Combobox
				id="price-book-currency"
				options={currencyOptions.map((value) => ({ value, label: value }))}
				value={activeCurrency}
				on_change={(value) => (chosenCurrency = currencyCode(value) ? value : null)}
				placeholder={ctx.t('models.pricing_floors.fields.currency')}
			/>
		</InputGroup>
		{#if rules}
			<InputGroup label={ctx.t('component.price_book_floor_rule')} for="price-book-floor-rule">
				<Combobox
					id="price-book-floor-rule"
					options={(['warn', 'approve', 'refuse'] as const).map((value) => ({
						value,
						label: ctx.t(`models.commercial_settings.fields.floor_rule.${value}`)
					}))}
					value={rules.floor_rule}
					disabled={save.pending}
					on_change={(value) => {
						if (value) setFloorRule(value);
					}}
				/>
			</InputGroup>
		{/if}
		<InputGroup label={ctx.t('component.price_book_month')} for="price-book-month">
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
		</InputGroup>
		<Cluster gap="sm" class="max-w-full">
			<Button
				variant="outline"
				disabled={downloading || uploading || !catalog.current}
				onclick={downloadBook}
			>
				<Icon name="lucide:download" />
				{ctx.t('component.price_book_download_xlsx')}
			</Button>
			{#if ctx.catalog?.pricing_floors?.create}
				<Button
					variant="outline"
					disabled={downloading || uploading || !catalog.current}
					{@attach ctx.ui.landmarks?.anchor('upload')}
					onclick={() => fileInput?.click()}
				>
					<Icon name="lucide:upload" />
					{ctx.t(uploading ? 'component.price_book_uploading' : 'component.price_book_upload_xlsx')}
				</Button>
			{/if}
		</Cluster>
	</Cluster>
{/snippet}

{#snippet feedback()}
	{#if feedbackMessage?.kind === 'error'}
		<p role="alert" class="text-sm text-destructive">{feedbackMessage.message}</p>
	{:else if feedbackMessage?.kind === 'notice'}
		<p role="status" class="text-sm text-muted-foreground">{feedbackMessage.message}</p>
	{/if}
{/snippet}

{#snippet bookState()}
	{#if catalog.error || book?.error}
		<p role="alert" class="text-sm text-destructive">
			{catalog.error?.message ?? book?.error?.message}
		</p>
	{:else if catalog.loading || book?.loading}
		<div aria-busy="true" aria-label={ctx.t('component.price_book_loading')}>
			<TableSkeleton />
		</div>
	{:else}
		<p class="p-10 text-center text-sm text-muted-foreground">
			{ctx.t(
				ctx.catalog?.pricing_floors?.create
					? 'component.price_book_empty_edit'
					: 'component.price_book_empty'
			)}
		</p>
	{/if}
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
			controls: bookScope,
			new: ctx.catalog?.pricing_floors?.create ? create : false
		}}
	>
		{#snippet children(shown)}
			<Stack gap="sm" size="fill">
				{@render feedback()}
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
						grant={ctx.catalog?.pricing_floors?.create && ctx.catalog.pricing_floors.update
							? 'allow'
							: 'denied'}
						on_save={savePrices}
						numeric
					/>
				</Stack>
			</Stack>
		{/snippet}
	</CustomView>
{/snippet}

<AppShell
	description={ctx.t('settings.pricing.description')}
	icon="lucide:chart-no-axes-combined"
	title={ctx.t('section.pricing')}
	variant="full"
>
	{@render priceBook()}
</AppShell>
