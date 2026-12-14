<script lang="ts">
	import {
		defaultDocumentLanguage,
		documentLanguages,
		workspaceCurrency
	} from '../../../lib/workspace-defaults.js';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, DateTime, Effect, Schema } from 'effect';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import { fork } from '@norbital-ai/ui/effect';
	import { isMessageKey } from '../../../lib/message-key.js';
	import { orderTrade, type OrderTrade } from '../../../lib/order-trade.js';
	import { PrintValues } from '../../../lib/print-details.js';
	import {
		belowInventoryCost,
		quotationCostRead,
		quotationScopeRead,
		quotationFifoCosts
	} from '../../../lib/quotation.js';
	import { purchaseLotCostRead } from '../../../lib/lot-cost.js';
	import {
		Popover,
		confirm_action,
		Field,
		FieldControl,
		Form,
		Editor,
		RecordShell,
		Section,
		type Value,
		Table,
		ChildGrid,
		Button,
		format,
		Show,
		Picker,
		Combobox,
		Badge,
		EmptyState,
		Tooltip,
		Icon,
		TimeRangeInput,
		Timeline,
		enum_text,
		label,
		create_values,
		open_record,
		use_record_controller,
		use_act,
		type Col,
		type FieldEditor,
		type FormState,
		type InsertOf,
		type RecordView,
		type Row,
		type TimelineEntry
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Scroll, Stack, Surface, Cluster } from '@norbital-ai/ui/layout';
	import {
		orderMapping,
		orderSetup,
		orderSetupMessage
	} from '../../../integration/kingdee/configuration.js';
	import {
		kingdeeConnectionStatus,
		kingdeeIntegrationRead,
		kingdeeStatusDetail
	} from '../../../integration/kingdee/connection-status.js';
	import PrintDetails from '../../../lib/ui/print-details.svelte';
	import UnitPriceInput from '../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../lib/ui/unit-quantity-input.svelte';
	import { contractKind, currentTemplate } from '../../../lib/order-document/order-document.js';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		qtyToDisplay
	} from '../../../lib/unit-display.js';
	import { orderCreditAssessment } from '../../../lib/credit-release.js';
	import { evaluateSalesLineFloor, price } from '../../../lib/commercial.js';
	import {
		canAddOrderLines,
		canDeleteOrderLine,
		kingdeeEnded,
		linePricingEditable,
		lineProductEditable,
		orderFormLock,
		orderShipmentEditable
	} from '../../../lib/order-review.js';
	import {
		deliveredByLine,
		fulfillmentLine,
		fulfillmentLines,
		transactionSummary,
		orderDeliveries,
		orderFulfillmentTotals
	} from './order-delivery.js';
	import OrderLineBook, { isCurrency, type LineBook } from './order-line-book.svelte';

	const DateBounds = Schema.Struct({
		from: Schema.NullOr(Schema.String),
		to: Schema.NullOr(Schema.String)
	});
	// "within N days" of the order date, the way contracts state a shipment
	const shipWithin = [7, 15, 30, 45, 60, 90] as const;
	let {
		view,
		ctx
	}: {
		view: RecordView<'orders'>;
		ctx: PageContext;
	} = $props();
	// a narrower output (logistics) carries no commercial terms
	const commercial = $derived(ctx.catalog?.orders?.output === undefined);
	const recordController = use_record_controller();
	/** A line's unit: its own once stored, else the unit of the product the unsaved line names. */
	const lineUnitOf = (book: LineBook, row: Row): string | null => {
		const stored = row['unit'];
		if (typeof stored === 'string' && stored.trim() !== '') return stored;
		const productId = row['product'];
		return typeof productId === 'string' ? (book.units.get(productId) ?? null) : null;
	};
	const roundDisplayDecimal = (value: string | null, unit: string | null): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		return BigDecimal.format(BigDecimal.scale(BigDecimal.round(parsed.value, { scale }), scale));
	};
	const absDisplayDecimal = (value: string | null, unit: string | null): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		return BigDecimal.format(
			BigDecimal.scale(BigDecimal.round(BigDecimal.abs(parsed.value), { scale }), scale)
		);
	};
	type LineFloorCheck = {
		readonly status: 'no_warehouse' | 'no_currency' | 'missing' | 'guide' | 'below' | 'met';
		readonly flagged: boolean;
		readonly rule: string;
		readonly currency: string;
		readonly rowUnit: string | null;
		readonly displayFloorNet: string | null;
		readonly displayDeltaAbs: string | null;
		readonly displayFloorUnit: string;
		readonly effectiveOn: string | null;
	};
	function lineFloorCheck(form: FormState, book: LineBook, row: Row): LineFloorCheck | null {
		const direction = form.get('direction');
		if (direction !== 'sales') return null;
		const floors = book.floors;
		if (!floors) return null;
		const childForm = form.child_forms.get(`lines:${row.id}`);
		const productVal = childForm ? childForm.get('product') : row['product'];
		const productId = typeof productVal === 'string' && productVal !== '' ? productVal : null;
		if (!productId) return null;
		const groupCode = book.group_code;
		const orderedOnRaw = form.get('ordered_on');
		const ordered_on =
			typeof orderedOnRaw === 'string' && orderedOnRaw.trim() !== '' ? orderedOnRaw : day.today;
		const currencyRaw = form.get('currency') ?? row['currency'];
		const orderCurrency =
			typeof currencyRaw === 'string' && currencyRaw !== '' ? currencyRaw : null;
		const rule = book.rule;
		if (!groupCode || !orderCurrency) {
			return {
				status: !groupCode ? 'no_warehouse' : 'no_currency',
				flagged: false,
				rule,
				currency: orderCurrency ?? '',
				rowUnit: null,
				displayFloorNet: null,
				displayDeltaAbs: null,
				displayFloorUnit: '',
				effectiveOn: null
			};
		}
		const rowUnit =
			(typeof row['unit'] === 'string' && row['unit'].trim() !== '' ? row['unit'] : null) ??
			book.units.get(productId) ??
			null;
		const rawPrice = childForm ? childForm.get('unit_price') : row['unit_price'];
		const rawDiscount = childForm ? childForm.get('discount_pct') : row['discount_pct'];
		const rawTax = childForm ? childForm.get('tax_rate') : row['tax_rate'];
		const evaluation = evaluateSalesLineFloor({
			order: {
				direction: 'sales',
				currency: orderCurrency,
				ordered_on,
				tax_inclusive: Boolean(form.get('tax_inclusive'))
			},
			groupCode,
			product: productId,
			unit: rowUnit,
			unitPrice: rawPrice == null ? null : String(rawPrice),
			discountPct: rawDiscount == null ? null : String(rawDiscount),
			taxRate: rawTax == null ? null : String(rawTax),
			floors
		});
		const floor = evaluation.status === 'missing' ? undefined : evaluation.floor;
		const floorNet = evaluation.status === 'missing' ? null : evaluation.floorNet;
		const deltaNet =
			evaluation.status === 'below' || evaluation.status === 'met' ? evaluation.deltaNet : null;
		const effectiveOn = evaluation.status === 'missing' ? null : evaluation.effectiveOn;
		const displayFloorNet =
			floorNet !== null ? roundDisplayDecimal(priceToDisplay(floorNet, rowUnit), rowUnit) : null;
		const displayDeltaAbs =
			deltaNet !== null ? absDisplayDecimal(priceToDisplay(deltaNet, rowUnit), rowUnit) : null;
		const displayFloorUnit = displayUnit(rowUnit ?? floor?.unit, ctx.locale);
		return {
			status: evaluation.status,
			flagged: evaluation.status === 'missing' || evaluation.status === 'below',
			rule,
			currency: orderCurrency,
			rowUnit,
			displayFloorNet,
			displayDeltaAbs,
			displayFloorUnit,
			effectiveOn
		};
	}
	const pricingCells = ['quantity', 'unit_price', 'discount_pct', 'tax_rate'] as const;
	const decimalOf = (value: unknown) => {
		const text = value == null ? '' : String(value).trim();
		const parsed = BigDecimal.fromString(text);
		return text === '' || parsed._tag === 'None' ? null : parsed.value;
	};
	/**
	 * A line's total as its save will leave it: priced from the cells being typed, as the line's own transform prices
	 * them. A line of a linked order whose cells stand keeps the amount Kingdee holds.
	 */
	function lineTotal(form: FormState, row: Row): string | null {
		const stored = decimalOf(row['total']);
		const childForm = form.child_forms.get(`lines:${row.id}`);
		if (!childForm) return stored && BigDecimal.format(stored);
		const typed = pricingCells.map((cell) => decimalOf(childForm.get(cell)));
		const [quantity, unit_price, discount, tax_rate] = typed;
		const stands = pricingCells.every((cell, i) => {
			const now = typed[i];
			const kept = decimalOf(row[cell]);
			return now != null && kept !== null && BigDecimal.equals(now, kept);
		});
		if (stored && !draft && stands) return BigDecimal.format(stored);
		const currency = form.get('currency');
		if (!isCurrency(currency) || !quantity || !unit_price || !tax_rate) return null;
		return BigDecimal.format(
			price(
				{ currency, tax_inclusive: form.get('tax_inclusive') === true },
				{
					quantity: BigDecimal.format(quantity),
					unit_price: BigDecimal.format(unit_price),
					discount_pct: discount ? BigDecimal.format(discount) : '0',
					tax_rate: BigDecimal.format(tax_rate)
				}
			).total
		);
	}
	const canEditOrderField = (form: FormState, name: 'trade' | 'print_values') =>
		recordController?.historical !== true &&
		(form.mode === 'edit' || form.mode === 'create') &&
		!form.locked(name) &&
		(form.capabilities == null ||
			Boolean(
				form.capabilities.fields[name]?.writable || form.capabilities.fields[name]?.proposal
			));
	const creditCheckStatusOf = (
		value: unknown
	): 'passed' | 'failed' | 'released' | 'bypassed' | 'unchecked' | null =>
		value === 'passed' ||
		value === 'failed' ||
		value === 'released' ||
		value === 'bypassed' ||
		value === 'unchecked'
			? value
			: null;
	const canEditChildField = (
		parentForm: FormState,
		childForm: FormState | undefined,
		field: string
	) => {
		if (
			recordController?.historical === true ||
			(parentForm.mode !== 'edit' && parentForm.mode !== 'create') ||
			childForm === undefined ||
			childForm.locked(field)
		)
			return false;
		if (childForm.capabilities === undefined) return true;
		const capability = childForm.capabilities?.fields[field];
		return Boolean(capability?.writable || capability?.proposal);
	};
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const activityWords: { t(key: string): string } = ctx;
	const orderActivities = $derived(
		id === null
			? null
			: ctx.query({
					activities: {
						where: { order: { eq: id } },
						fields: ['title', 'kind', 'due_on', 'done', 'notes'],
						order_by: [{ due_on: 'desc' }, { id: 'desc' }]
					}
				})
	);
	const activityIcon = (kind: string): string => {
		switch (kind) {
			case 'call':
				return 'lucide:phone';
			case 'meeting':
				return 'lucide:calendar-days';
			case 'note':
				return 'lucide:sticky-note';
			default:
				return 'lucide:check-square';
		}
	};
	const orderActivityEntries = $derived<TimelineEntry[]>(
		(orderActivities?.current?.activities.rows ?? []).map((row) => ({
			key: row.id,
			group: format({ kind: 'date' }, row.due_on, { locale: ctx.locale }),
			icon: activityIcon(row.kind),
			...(row.done ? { tone: 'success' as const } : {}),
			title: row.title,
			line: [
				enum_text(row.kind, {
					t: (key) => activityWords.t(key),
					model: 'activities',
					field: 'kind'
				})
			],
			...(row.done
				? {
						mark: {
							text: ctx.t('models.activities.fields.done'),
							variant: 'success' as const
						}
					}
				: {}),
			...(row.notes ? { notes: [{ kind: 'notes', text: row.notes }] } : {}),
			interaction: { kind: 'pick', onpick: () => open_record('activities', row.id) }
		}))
	);
	const day = ctx.clock('day');
	const isOwner = Schema.is(id_of('sys_user'));
	const preset = create_values<InsertOf<'orders'>>();
	let choice = $state<OrderTrade['kind'] | null>(null);
	const creationValues = $derived.by(() => {
		if (view.mode !== 'create') return {};
		const supplied = { ...preset, ...view.values };
		const sales = supplied.direction === 'sales';
		return {
			ordered_on: day.today,
			...(ctx.actor?.kind === 'member' && isOwner(ctx.actor.id) ? { owner: ctx.actor.id } : {}),
			...(sales && choice
				? {
						tax_inclusive: choice === 'domestic',
						document_language:
							choice === 'domestic' && ctx.locale.startsWith('zh')
								? ('zh' as const)
								: ('en' as const)
					}
				: {}),
			...supplied,
			...(choice
				? { trade: supplied.trade?.kind === choice ? supplied.trade : { kind: choice } }
				: {})
		};
	});
	const tradeValue = (value: Value) =>
		Schema.is(Schema.Record(Schema.String, Schema.Json))(value) ? value : {};
	const kinds = ['domestic', 'foreign'] as const;
	const draft = $derived(view.mode === 'create' || !view.record.linked);
	const archived = $derived(view.mode !== 'create' && view.record.archived);
	const orderLock = $derived(view.mode !== 'create' ? orderFormLock(view.record) : null);
	const ended = $derived(
		view.mode !== 'create' && (view.record.archived || kingdeeEnded(view.record))
	);
	const pricingEditable = $derived(view.mode === 'create' || linePricingEditable(view.record));
	const shipmentEditable = $derived(view.mode === 'create' || orderShipmentEditable(view.record));
	const lineAddsAllowed = $derived(view.mode === 'create' || canAddOrderLines(view.record));
	const canDeleteLine = (row: Row) => {
		if (view.mode === 'create') return true;
		const rowId = typeof row['id'] === 'string' ? row['id'] : null;
		const shipped =
			row['shipped_quantity'] ?? (rowId ? lineMetaById.get(rowId)?.shipped_quantity : null);
		return canDeleteOrderLine(view.record, shipped);
	};
	const headerEditable = $derived(
		draft ||
			(view.mode !== 'create' &&
				(!view.record.kingdee ||
					(view.record.kingdee.status === 'draft' && !view.record.kingdee.closed)))
	);
	const canManageKingdeeStatus = $derived(
		Boolean(
			commercial &&
			!draft &&
			!archived &&
			view.mode !== 'create' &&
			view.record.kingdee &&
			ctx.actor?.kind === 'member' &&
			(ctx.actor.admin || ctx.policies.includes('manager') || ctx.policies.includes('finance'))
		)
	);
	// the contract layout the order's print details belong to: its case's current version
	const layouts = ctx.query({
		document_templates: {
			where: { status: { eq: 'published' } },
			fields: ['kind', 'locale', 'status', 'version'],
			limit: 1000
		}
	});
	const contractLayout = (form: FormState) =>
		currentTemplate(
			layouts.current?.document_templates.rows ?? [],
			contractKind(form.get('direction') === 'purchasing' ? 'purchasing' : 'sales'),
			documentLanguages.find((value) => value === form.get('document_language')) ??
				defaultDocumentLanguage
		)?.id;
	const ledgerRead = $derived(
		id && commercial
			? ctx.query({
					...kingdeeIntegrationRead,
					orders: {
						where: { id: { eq: id } },
						fields: ['ledger', 'payment_terms'],
						payment_terms: { fields: ['code', 'active'] },
						limit: 1,
						ledger: { fields: ['active', 'status'] }
					}
				})
			: null
	);
	const ledger = $derived(ledgerRead?.current?.orders.rows[0]?.ledger ?? null);
	// Logistics does not request the commercial ledger. An unread ledger says nothing about connectivity.
	const ledgerLoaded = $derived(ledgerRead?.current !== undefined);
	const sourceState = $derived(
		!ledgerLoaded ? null : ledger ? kingdeeConnectionStatus(ledger) : ('not_configured' as const)
	);
	const setup = $derived(
		orderSetup(
			ledgerRead?.current?.sys_integration.rows.find((row) => row.id === ledger?.id)?.configuration
		)
	);
	const settlement = $derived(ledgerRead?.current?.orders.rows[0]?.payment_terms);
	const sourceDetail = $derived(ledger ? kingdeeStatusDetail(ledger) : null);
	// FIFO costs are judged against the minute's stock feed
	const clock = ctx.clock('minute');
	const costScopeRead = $derived(
		id && view.mode !== 'create' && !view.record.linked && commercial
			? ctx.query(quotationScopeRead(id))
			: null
	);
	const costScope = $derived(costScopeRead?.current?.orders.rows[0]);
	const costRead = $derived(costScope ? ctx.query(quotationCostRead(costScope)) : null);
	const quote = $derived(costRead?.current?.orders.rows[0]);
	// a line a commercial manager has yet to decide holds the sync; confirmed orders also track fulfilled qty
	const linesRead = $derived(
		id ? ctx.query(fulfillmentLines(id, ctx.catalog?.order_lines?.output === 'logistics')) : null
	);
	const lineMetaById = $derived(
		new Map<
			string,
			NonNullable<typeof linesRead>['current'] extends infer C
				? C extends { order_lines: { rows: readonly (infer R)[] } }
					? R
					: never
				: never
		>((linesRead?.current?.order_lines.rows ?? []).map((row) => [String(row.id), row]))
	);
	const linesPending = $derived(
		Boolean(linesRead?.current?.order_lines.rows.some((line) => line.$approval))
	);
	const needsDeliveryFallback = $derived(
		Boolean(linesRead?.current?.order_lines.rows.some((line) => line.shipped_quantity == null))
	);
	const deliveriesRead = $derived(
		id && !draft && commercial && needsDeliveryFallback && ctx.catalog?.transactions
			? ctx.query(orderDeliveries(id))
			: null
	);
	const deliveredMap = $derived(deliveredByLine(deliveriesRead?.current?.transactions.rows ?? []));
	const formatDisplayQty = (stored: string | null, unit: string | null): string => {
		const shown = qtyToDisplay(stored, unit);
		if (shown === null) return '0';
		const frac = shown.includes('.') ? Math.min(6, shown.split('.')[1]?.length ?? 0) : 0;
		return format({ kind: 'decimal', scale: frac }, shown, { locale: ctx.locale });
	};
	const fulfillmentSummary = $derived.by(() => {
		if (!id || draft) return null;
		const rows = linesRead?.current?.order_lines.rows;
		if (!rows || rows.length === 0 || linesRead?.current?.order_lines.next) return null;
		const totals = orderFulfillmentTotals(rows, deliveredMap, ended);
		const progress = totals.groups
			.map((group) => {
				const unitText = displayUnit(group.unit, ctx.locale);
				const del = formatDisplayQty(BigDecimal.format(group.delivered), group.unit);
				const agr = formatDisplayQty(BigDecimal.format(group.agreed), group.unit);
				return unitText ? `${del} / ${agr} ${unitText}` : `${del} / ${agr}`;
			})
			.join(' · ');
		const posted = totals.groups
			.map((group) =>
				[
					formatDisplayQty(BigDecimal.format(group.delivered), group.unit),
					displayUnit(group.unit, ctx.locale)
				]
					.filter(Boolean)
					.join(' ')
			)
			.join(' · ');
		return { ...totals, progress, posted };
	});
	const purchaseCostRead = $derived(
		costScope?.direction === 'sales' && costScope.ledger && ctx.catalog?.source_lot_costs
			? ctx.query(purchaseLotCostRead(costScope.ledger))
			: null
	);
	const purchaseCosts = $derived(purchaseCostRead?.current?.source_lot_costs.rows[0]);
	type SalesCostWarning =
		| { readonly kind: 'idle' }
		| { readonly kind: 'ready'; readonly key: string; readonly products: readonly string[] }
		| { readonly kind: 'error'; readonly key: string; readonly error: Error };
	let salesCostWarning = $state<SalesCostWarning>({ kind: 'idle' });
	const salesCostKey = $derived(
		!ctx.catalog?.source_lot_costs &&
			view.mode !== 'create' &&
			view.record.direction === 'sales' &&
			!view.record.linked &&
			commercial &&
			ctx.actor?.kind === 'member' &&
			(ctx.actor.admin || ctx.policies.includes('sales')) &&
			costScope &&
			costScope.lines.length > 0
			? `${costScope.id}:${costScope.revision}:${costScope.lines.map((l) => l.product).join(',')}`
			: null
	);
	$effect(() => {
		const key = salesCostKey;
		const orderId = costScope?.id;
		if (!key || !orderId) {
			salesCostWarning = { kind: 'idle' };
			return;
		}
		fork(
			ctx.run('below_inventory_cost', { order: orderId }).pipe(
				Effect.tap((result) =>
					Effect.sync(() => {
						if (salesCostKey === key)
							salesCostWarning = { kind: 'ready', key, products: result.products };
					})
				)
			),
			(err) => {
				if (salesCostKey === key)
					salesCostWarning = {
						kind: 'error',
						key,
						error: err instanceof Error ? err : new Error(String(err))
					};
			}
		);
	});
	const belowCost = $derived(
		ctx.catalog?.source_lot_costs
			? costRead?.current
				? belowInventoryCost(costRead.current, purchaseCosts)
				: []
			: salesCostWarning.kind === 'ready' && salesCostWarning.key === salesCostKey
				? salesCostWarning.products
				: []
	);
	const fifoCosts = $derived(
		costRead?.current && purchaseCosts && ledger
			? quotationFifoCosts(costRead.current, purchaseCosts, clock.now, ledger)
			: []
	);
	const orderReleasesRead = $derived(
		id && ctx.catalog?.credit_releases
			? ctx.query({
					credit_releases: {
						...(ctx.catalog.credit_releases.output === 'logistics'
							? { output: 'logistics' as const }
							: {}),
						where: { order: { eq: id }, source_status: { in: ['blocked', 'bypassed'] } },
						fields: ['bill_number', 'source_status', 'approval_status'],
						limit: 20
					}
				})
			: null
	);
	const orderReleases = $derived(orderReleasesRead?.current?.credit_releases.rows ?? []);
	let partyPick = $state<{ key: Id<'orders'> | null; id: Id<'parties'> | null } | null>(null);
	const initialPartyId = $derived<Id<'parties'> | null>(
		view.mode !== 'create' ? view.record.party : (view.values.party ?? preset.party ?? null)
	);
	const activePartyId = $derived<Id<'parties'> | null>(
		partyPick && partyPick.key === id ? partyPick.id : initialPartyId
	);
	const partyCreditRead = $derived(
		activePartyId && commercial && ctx.catalog?.credit_snapshots
			? ctx.query({
					credit_snapshots: {
						where: { party: { eq: activePartyId } },
						fields: ['currency', 'credit_limit', 'credit_used', 'credit_hold'],
						limit: 5
					}
				})
			: null
	);
	const partyCreditRows = $derived(partyCreditRead?.current?.credit_snapshots.rows ?? []);
	// a read that failed is said: no notice is shown as if its records were absent
	const readError = $derived(
		costScopeRead?.error ??
			costRead?.error ??
			purchaseCostRead?.error ??
			(salesCostWarning.kind === 'error' && salesCostWarning.key === salesCostKey
				? salesCostWarning.error
				: null) ??
			linesRead?.error ??
			deliveriesRead?.error ??
			orderReleasesRead?.error ??
			partyCreditRead?.error ??
			null
	);
	const save = use_act(ctx);
	const disabled = $derived(
		Boolean(
			recordController?.historical ||
			recordController?.current?.dirty ||
			recordController?.current?.capabilities?.update.reasons.includes('under_approval') ||
			save.pending
		)
	);
	// the Kingdee SO or PO as last read, or why there is none yet
	const kingdee = $derived.by(() => {
		if (view.mode === 'create' || draft) return null;
		const so = view.record.kingdee;
		const sync = view.record.$sync?.kingdee;
		const items = linesRead?.current?.order_lines.rows ?? [];
		// a line's own write is refused, or waits, apart from its order's
		const refused = items.find((line) => line.$sync?.kingdee?.status === 'failed');
		const reason =
			sync?.status === 'failed'
				? (sync.message ?? '')
				: refused && `${refused.product_name}: ${refused.$sync?.kingdee?.message ?? ''}`;
		if (reason !== undefined)
			return {
				label: ctx.t('component.confirmation_error'),
				variant: 'destructive' as const,
				detail: ctx.t('component.kingdee_refused_detail', { reason })
			};
		if (!so)
			return sourceState === 'connection_error'
				? {
						label: ctx.t('component.kingdee_connection_error'),
						variant: 'destructive' as const,
						detail: sourceDetail ?? ctx.t('component.kingdee_connection_error_sync')
					}
				: sourceState === 'off'
					? {
							label: ctx.t('component.kingdee_off'),
							variant: 'outline' as const,
							detail: ctx.t('component.kingdee_off_sync')
						}
					: sourceState === 'not_configured'
						? {
								label: ctx.t('component.kingdee_not_configured'),
								variant: 'outline' as const,
								detail: ctx.t('component.kingdee_not_configured_sync')
							}
						: view.record.write_target
							? {
									label: ctx.t('component.kingdee_sending'),
									variant: 'warning' as const,
									detail: ctx.t('component.kingdee_waiting')
								}
							: {
									label: ctx.t('component.kingdee_not_sent'),
									variant: 'destructive' as const,
									detail: ctx.t('component.kingdee_not_sent_detail')
								};
		if (
			sync?.status === 'pending' ||
			items.some((line) => line.$sync?.kingdee?.status === 'pending')
		)
			return {
				label: ctx.t('component.kingdee_sending'),
				variant: 'warning' as const,
				detail: ctx.t('component.kingdee_waiting')
			};
		const presentation = so.closed
			? { label: ctx.t('component.kingdee_status_closed'), variant: 'outline' as const }
			: so.status === 'issued'
				? { label: ctx.t('component.confirmation_confirmed'), variant: 'success' as const }
				: so.status === 'void'
					? { label: ctx.t('component.kingdee_status_void'), variant: 'destructive' as const }
					: { label: ctx.t('component.contract_pending'), variant: 'warning' as const };
		return {
			...presentation,
			detail: [
				`${ctx.t('component.kingdee')} · ${so.reference} · ${ctx.t('component.kingdee_version')} ${so.version}`,
				...(!so.closed && so.status === 'draft' ? [ctx.t('component.kingdee_draft_detail')] : [])
			].join(' · ')
		};
	});
	// once: from then on the order and its Kingdee SO or PO stay in step
	function syncOrder() {
		if (!id || view.mode === 'create' || archived) return;
		save.run(
			ctx.act({
				'orders.update': [{ target: { id, revision: view.record.revision }, set: { linked: true } }]
			})
		);
	}
	// the warehouse and party fill the places and the buyer while the form still holds their previous defaults
	const follow = (
		form: FormState,
		field: 'place_of_loading' | 'place_of_delivery' | 'delivery_place' | 'delivery_address',
		was: string | null,
		next: string | null
	) => {
		const trade = tradeValue(form.get('trade'));
		if (field === 'delivery_address') {
			if (!form.get(field) || form.get(field) === was) form.set(field, next);
		} else if (
			(trade.kind === 'domestic') === (field === 'delivery_place') &&
			(!trade[field] || trade[field] === was)
		)
			form.set('trade', { ...trade, [field]: next });
	};
	const tradeFieldLabel = (tCtx: Pick<PageContext, 't'>, name: string) => {
		const key = `models.orders.fields.${name}`;
		return isMessageKey(key) ? tCtx.t(key) : '';
	};
	const printValuesOf = (raw: Value): PrintValues | null =>
		Schema.is(PrintValues)(raw) ? raw : null;
	function pickWarehouse(form: FormState, field: FieldEditor, next: Id<'warehouses'> | null) {
		const before = form.id<'warehouses'>('warehouse');
		field.on_change(next);
		const site = form.get('direction') === 'purchasing' ? 'place_of_delivery' : 'place_of_loading';
		fork(
			ctx
				.query({
					warehouses: {
						where: { id: { in: [before, next].flatMap((w) => (w ? [w] : [])) } },
						fields: ['name'],
						limit: 2
					}
				})
				.pipe(
					Effect.map(({ warehouses }) => {
						const name = (w: Id<'warehouses'> | null) =>
							warehouses.rows.find((row) => row.id === w)?.name ?? null;
						if (form.id<'warehouses'>('warehouse') === next) {
							if (form.notice?.text === 'component.catalog_defaults_unavailable')
								form.notice = null;
							follow(form, site, name(before), name(next));
							if (form.get('direction') === 'purchasing')
								follow(form, 'delivery_place', name(before), name(next));
						}
					})
				),
			() => {
				if (form.id<'warehouses'>('warehouse') === next)
					form.notice = { tone: 'danger', text: 'component.catalog_defaults_unavailable' };
			}
		);
	}
	function pickParty(form: FormState, field: FieldEditor, next: Id<'parties'> | null) {
		const before = form.id<'parties'>('party');
		partyPick = { key: id, id: next };
		field.on_change(next);
		if (next === before) return;
		form.set('buyer_contact', null);
		const creatingSale =
			view.mode === 'create' && (view.values.direction ?? preset.direction) === 'sales';
		const currencyPreset = view.mode === 'create' && (view.values.currency ?? preset.currency);
		if (next === null && !before) return;
		fork(
			ctx
				.query({
					parties: {
						where: { id: { in: [before, next].flatMap((p) => (p ? [p] : [])) } },
						fields: ['address', 'currency', 'name'],
						limit: 2
					},
					contacts: {
						where: { party: { in: next ? [next] : [] }, primary: { eq: true } },
						fields: ['id'],
						limit: 1
					}
				})
				.pipe(
					Effect.map(({ parties, contacts }) => {
						if (form.id<'parties'>('party') !== next) return;
						if (form.notice?.text === 'component.catalog_defaults_unavailable') form.notice = null;
						const address = (p: Id<'parties'> | null) =>
							parties.rows.find((row) => row.id === p)?.address ?? null;
						if (form.get('direction') !== 'purchasing') {
							follow(form, 'delivery_address', address(before), address(next));
							follow(form, 'delivery_place', address(before), address(next));
						}
						if (creatingSale) {
							const oldParty = parties.rows.find((row) => row.id === before);
							const newParty = parties.rows.find((row) => row.id === next);
							if (!form.get('title') || form.get('title') === oldParty?.name)
								form.set('title', newParty?.name ?? '');
							if (
								tradeValue(form.get('trade')).kind === 'domestic' &&
								!currencyPreset &&
								(!form.field_dirty('currency') || form.get('currency') === oldParty?.currency)
							)
								form.set('currency', newParty?.currency ?? workspaceCurrency);
						}
						if (!form.get('buyer_contact') && contacts.rows[0])
							form.set('buyer_contact', contacts.rows[0].id);
					})
				),
			() => {
				if (form.id<'parties'>('party') === next)
					form.notice = { tone: 'danger', text: 'component.catalog_defaults_unavailable' };
			}
		);
	}
	function archiveOrder(archive: boolean) {
		if (!id || view.mode === 'create') return;
		save.run(
			ctx.act({
				'orders.update': [
					{ target: { id, revision: view.record.revision }, set: { archived: archive } }
				]
			})
		);
	}
	function runKingdeeStatus(action: 'void' | 'close') {
		if (!id || view.mode === 'create' || archived || sourceState !== 'connected' || disabled)
			return;
		const start = ctx.run('kingdee_order_status', { order: id, action });

		fork(
			confirm_action({
				title: ctx.t(`component.kingdee_${action}_confirm`, { number: view.record.number }),
				confirm_label: ctx.t(`component.kingdee_${action}`),
				cancel_label: ctx.t('component.cancel'),
				destructive: true
			}).pipe(
				Effect.tap((confirmed) =>
					Effect.sync(() => {
						if (confirmed) save.run(start);
					})
				)
			)
		);
	}
</script>

{#snippet validity(form: FormState, field: FieldEditor)}
	<TimeRangeInput
		{ctx}
		of="date"
		precision="day"
		id={field.id}
		value={{ from: form.get('valid_from'), to: form.get('valid_until') }}
		on_change={(range) => {
			if (Schema.is(DateBounds)(range)) {
				form.set('valid_from', range.from ?? null);
				form.set('valid_until', range.to ?? null);
			}
		}}
	/>
{/snippet}
{#snippet party(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="parties"
		id={field.id}
		value={form.id<'parties'>('party')}
		where={{
			active: { eq: true },
			kind: {
				in:
					form.get('direction') === 'sales'
						? ['customer', 'both']
						: form.get('direction') === 'purchasing'
							? ['supplier', 'both']
							: ['customer', 'supplier', 'both']
			}
		}}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={(next) => pickParty(form, field, next)}
	/>
{/snippet}
{#snippet warehouse(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="warehouses"
		id={field.id}
		value={form.id<'warehouses'>('warehouse')}
		where={{ active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={(next) => pickWarehouse(form, field, next)}
	/>
{/snippet}
{#snippet buyer(form: FormState, field: FieldEditor)}
	{@const party = form.id<'parties'>('party')}
	<Picker
		{ctx}
		of="contacts"
		id={field.id}
		value={form.id<'contacts'>('buyer_contact')}
		where={party ? { party: { eq: party } } : { id: { in: [] } }}
		disabled={field.disabled || !party}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
	/>
{/snippet}
{#snippet shipment(
	form: FormState,
	disabled: boolean,
	window: Value,
	change: (value: Value) => void,
	id: string
)}
	<Cluster gap="sm" class="max-w-full">
		<TimeRangeInput
			{ctx}
			of="date"
			precision="day"
			{id}
			value={Schema.is(DateBounds)(window) ? window : { from: null, to: null }}
			{disabled}
			on_change={(range) => {
				if (Schema.is(DateBounds)(range))
					change(range.from ? { from: range.from, to: range.to } : null);
			}}
		/>
		<div class="w-40">
			<Combobox
				options={shipWithin.map((days) => ({
					value: String(days),
					label: ctx.t('component.ship_within', { days })
				}))}
				value={null}
				placeholder={ctx.t('component.ship_within_placeholder')}
				aria-label={ctx.t('component.ship_within_placeholder')}
				{disabled}
				on_change={(days) => {
					const from = String(form.get('ordered_on') ?? day.today);
					if (days)
						change({
							from,
							to: DateTime.formatIsoDateUtc(
								DateTime.add(DateTime.makeUnsafe(from), { days: Number(days) })
							)
						});
				}}
			/>
		</div>
	</Cluster>
{/snippet}
{#snippet tradeSection(form: FormState)}
	{@const data = tradeValue(form.get('trade'))}
	{@const kind = data.kind === 'foreign' ? 'foreign' : 'domestic'}
	{@const editable = canEditOrderField(form, 'trade')}
	{@const busy = form.pending}
	{@const tradeError = form.field_errors.get('trade')}
	<Section name="trade" icon="lucide:truck" title={ctx.t('section.shipping')}>
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="warehouse">
				{#snippet editor(field)}{@render warehouse(form, field)}{/snippet}
			</Field>
			<FieldControl
				id="order-trade-kind"
				label={ctx.t('models.orders.fields.trade')}
				readonly={!editable}
				{...tradeError !== undefined ? { error: tradeError } : {}}
				data-field="trade-kind"
			>
				{#if editable}
					<Combobox
						id="order-trade-kind"
						options={kinds.map((value) => ({ value, label: ctx.t(`component.order_${value}`) }))}
						value={kind}
						aria-label={ctx.t('models.orders.fields.trade')}
						disabled={busy}
						on_change={(next) => {
							if (!next || next === kind) return;
							if (
								view.mode === 'create' &&
								form.get('direction') === 'sales' &&
								(view.values.tax_inclusive ?? preset.tax_inclusive) === undefined &&
								form.get('tax_inclusive') === (kind === 'domestic')
							)
								form.set('tax_inclusive', next === 'domestic');
							form.set('trade', { kind: next });
						}}
					/>
				{:else}
					<span class="text-sm font-medium">{ctx.t(`component.order_${kind}`)}</span>
				{/if}
			</FieldControl>
			{#each Object.entries(orderTrade.arms[kind]) as [name, descriptor] (name)}
				{@const fieldId = `order-trade-${name}`}
				{@const value = data[name] ?? null}
				{@const change = (next: Value) =>
					form.set('trade', { ...tradeValue(form.get('trade')), [name]: next })}
				{@const fieldEditable = name === 'shipment' ? editable && shipmentEditable : editable}
				{@const wideSub = name === 'other_terms' || (fieldEditable && name === 'shipment')}
				<FieldControl
					id={fieldId}
					label={tradeFieldLabel(ctx, name)}
					readonly={!fieldEditable}
					wide={wideSub}
					class={wideSub ? 'col-span-full' : undefined}
					data-field={`trade-${name}`}
				>
					{#if !fieldEditable}<Show {ctx} kind={descriptor} {value} readonly />
					{:else if name === 'shipment'}{@render shipment(form, busy, value, change, fieldId)}
					{:else}<Editor
							{ctx}
							kind={descriptor}
							{name}
							id={fieldId}
							{value}
							on_change={change}
							disabled={busy}
						/>{/if}
				</FieldControl>
			{/each}
			<Field {ctx} name="logistics_handler" />
			<Field {ctx} name="packaging" />
			<Field {ctx} name="delivery_address" wide />
		</Grid>
		{#if tradeError}<p class="mt-2 text-xs text-destructive">{tradeError}</p>{/if}
	</Section>
{/snippet}
{#snippet printSection(form: FormState)}
	{@const editable = canEditOrderField(form, 'print_values')}
	{@const layout = contractLayout(form)}
	{#if layout}
		<Section
			name="document_details"
			icon="lucide:file-text"
			title={ctx.t('models.orders.fields.print_values')}
		>
			{#if editable}
				<PrintDetails
					{ctx}
					{layout}
					scope="order"
					mode="edit"
					value={printValuesOf(form.get('print_values'))}
					on_change={(next) => form.set('print_values', next)}
					id="order-print-values"
					disabled={form.pending}
				/>
			{:else}
				<PrintDetails
					{ctx}
					{layout}
					scope="order"
					mode="readonly"
					value={printValuesOf(form.get('print_values'))}
				/>
			{/if}
		</Section>
	{/if}
{/snippet}

{#snippet confirmationNotices(form: FormState, book: LineBook)}
	{@const failure = readError ?? book.error}

	{@const orderDirection = form.get('direction')}
	{@const orderCurrency =
		typeof form.get('currency') === 'string' ? String(form.get('currency')) : null}
	{@const orderTotal =
		draft && view.mode !== 'create' && view.record.total != null ? String(view.record.total) : null}
	{@const creditSnap =
		orderDirection === 'sales'
			? (partyCreditRows.find((row) => row.currency === orderCurrency) ??
				partyCreditRows[0] ??
				null)
			: null}
	{@const creditWarn =
		orderDirection === 'sales'
			? orderCreditAssessment(creditSnap, orderCurrency, orderTotal)
			: null}
	{@const costWarning = costRead?.current && draft && belowCost.length > 0}
	{@const showEstimate =
		costRead?.current &&
		draft &&
		purchaseCosts &&
		!form.dirty &&
		(!quote?.warehouse || fifoCosts.length > 0)}
	{@const attention = failure || creditWarn || orderReleases.length > 0 || costWarning}
	<div class="flex h-8 min-w-0 items-center pointer-coarse:h-11" role="status">
		{#if attention || showEstimate}
			{@const label =
				failure?.message ??
				(creditWarn?.held
					? ctx.t('component.order_credit_hold')
					: creditWarn || orderReleases.length > 0
						? ctx.t('component.review_credit')
						: costWarning
							? ctx.t('component.below_inventory_cost')
							: ctx.t('stock.fifo.title'))}
			<Popover.Root>
				<Popover.Trigger
					class={[
						'inline-flex h-full min-w-0 max-w-full items-center gap-2 rounded-sm text-sm hover:bg-accent',
						attention && 'text-destructive'
					]}
					title={label}
				>
					<Icon
						name={attention ? 'lucide:triangle-alert' : 'lucide:info'}
						class="size-4 shrink-0"
					/>
					<span class="truncate">{label}</span><Icon
						name="lucide:chevron-down"
						class="size-4 shrink-0"
					/>
				</Popover.Trigger>
				<Popover.Content align="start" max_width={520} class="wrap-anywhere">
					<Stack gap="sm">
						{#if failure}<EmptyState variant="inset" tone="danger" title={failure.message} />{/if}
						{#if creditWarn}
							{@const fmtCredit = (value: string | null) =>
								value === null
									? '—'
									: format({ kind: 'money' }, value, {
											locale: ctx.locale,
											currency: creditWarn.currency
										})}
							<Surface tone="subtle" padding="sm" radius="control">
								<Stack gap="xs">
									{#if creditWarn.held}
										<p class="text-sm font-medium text-destructive">
											{ctx.t('component.order_credit_hold')}
										</p>
									{/if}
									{#if creditWarn.currentOver !== null}
										<p class="text-sm text-destructive">
											{ctx.t('component.order_credit_over_limit', {
												amount: fmtCredit(creditWarn.currentOver),
												limit: fmtCredit(creditWarn.creditLimit),
												used: fmtCredit(creditWarn.creditUsed)
											})}
										</p>
									{:else if creditWarn.projectedOver !== null}
										<p class="text-sm text-destructive">
											{ctx.t('component.order_credit_projected_breach', {
												amount: fmtCredit(creditWarn.projectedOver),
												limit: fmtCredit(creditWarn.creditLimit),
												used: fmtCredit(creditWarn.projectedUsed)
											})}
										</p>
									{/if}
								</Stack>
							</Surface>
						{/if}
						{#if orderReleases.length > 0}
							<Surface tone="subtle" padding="sm" radius="control">
								<Stack gap="xs">
									{#each orderReleases as rel (rel.id)}
										{@const relStatus =
											rel.source_status !== 'blocked' || rel.approval_status !== 'approved'
												? rel.source_status
												: rel.$approval
													? 'awaiting'
													: 'approved'}
										<Inline align="center" justify="between" gap="sm">
											<p class="text-sm text-destructive">
												{ctx.t('component.order_credit_releases_alert', {
													bill: rel.bill_number,
													status: ctx.t(`models.credit_releases.fields.status.${relStatus}`)
												})}
											</p>
											<Button
												variant="outline"
												onclick={() => open_record('credit_releases', rel.id)}
											>
												{ctx.t('component.order_credit_open_release')}
											</Button>
										</Inline>
									{/each}
								</Stack>
							</Surface>
						{/if}
						{#if costRead && draft}
							{#if costRead.current}
								{#if belowCost.length}<p class="text-sm">
										{ctx.t('component.below_inventory_cost')}: {belowCost.join(', ')}
									</p>{/if}
								{#if purchaseCosts && !form.dirty}
									{#if !quote?.warehouse}
										<p class="text-sm text-muted-foreground">
											{ctx.t('stock.fifo.choose_warehouse')}
										</p>
									{:else if fifoCosts.length}
										<!-- the trigger already names the estimate unless a warning leads it -->
										<Stack gap="sm" class="text-sm">
											{#if attention}<p class="font-medium">{ctx.t('stock.fifo.title')}</p>{/if}
											<p class="text-meta">{ctx.t('stock.fifo.scope')}</p>
											<Stack as="ul" gap="xs">
												{#each fifoCosts as row (row.key)}
													{@const shownUnit = displayUnit(row.unit, ctx.locale)}
													{@const shownQty = qtyToDisplay(
														BigDecimal.format(row.quantity),
														row.unit
													)}
													{@const shownCost = row.estimate
														? priceToDisplay(BigDecimal.format(row.estimate.unit_cost), row.unit)
														: null}
													<li>
														<span class="font-medium">{row.product}</span> · {format(
															{ kind: 'decimal', scale: 3 },
															shownQty ?? BigDecimal.format(row.quantity),
															{ locale: ctx.locale }
														)}
														{shownUnit}
														{#if row.estimate && shownCost !== null}
															· {purchaseCosts.currency}
															{format(
																{ kind: 'decimal', scale: isKgUnit(row.unit) ? 2 : 4 },
																shownCost,
																{
																	locale: ctx.locale
																}
															)}
															/ {shownUnit}
															{#if row.below}
																· {ctx.t('stock.fifo.below_quote')}{/if}
															<div class="text-meta">
																{row.estimate.lots
																	.map(
																		(lot) =>
																			`${lot.lot_number} × ${format(
																				{ kind: 'decimal', scale: 3 },
																				qtyToDisplay(BigDecimal.format(lot.quantity), row.unit) ??
																					BigDecimal.format(lot.quantity),
																				{ locale: ctx.locale }
																			)}`
																	)
																	.join(' · ')}
															</div>
														{:else}
															· {ctx.t('component.inventory_cost_unavailable')}{/if}
													</li>
												{/each}
											</Stack>
										</Stack>
									{/if}
								{/if}
							{/if}
						{/if}
					</Stack>
				</Popover.Content>
			</Popover.Root>
		{/if}
	</div>
{/snippet}
{#snippet syncFooter()}
	{#if view.mode !== 'create' && view.record.kingdee?.owner_verified === false && view.record.kingdee.status !== 'void'}
		<p class="text-meta break-words">
			{ctx.t('component.kingdee_owner_review_detail', {
				employee: view.record.kingdee.employee_id ?? '—'
			})}
		</p>
	{/if}
	{#if canManageKingdeeStatus && view.mode !== 'create' && view.record.kingdee}
		{@const so = view.record.kingdee}
		{#if !so.closed && so.status !== 'void' && sourceState !== 'connected'}
			<span class="text-meta whitespace-normal" role="status">
				{ctx.t(!ledgerLoaded ? 'dashboard.loading' : 'component.kingdee_status_unavailable')}
			</span>
		{:else if so.status === 'draft' && !so.closed}
			<Button variant="ghost" {disabled} onclick={() => runKingdeeStatus('void')}>
				{ctx.t('component.kingdee_void')}
			</Button>
		{:else if so.status === 'issued' && !so.closed}
			<Button variant="outline" {disabled} onclick={() => runKingdeeStatus('close')}>
				{ctx.t('component.kingdee_close')}
			</Button>
		{/if}
	{/if}
	{#if view.mode !== 'create' && draft && commercial}
		{@const activeForm = recordController?.current ?? null}
		{@const mapping = orderMapping(
			setup,
			view.record.direction,
			view.record.currency,
			settlement?.active ? settlement.code : ''
		)}
		{@const blocked = archived
			? ctx.t('component.order_archived')
			: activeForm?.dirty
				? ctx.t('component.sync_save_first')
				: view.record.$approval || linesPending
					? ctx.t('component.sync_pending_approval')
					: !view.record.line_count
						? ctx.t('errors.lines_required')
						: !view.record.payment_terms
							? ctx.t('errors.payment_terms')
							: !ledgerLoaded
								? ctx.t('dashboard.loading')
								: sourceState === 'not_configured'
									? ctx.t('component.kingdee_not_configured_sync')
									: sourceState === 'off'
										? ctx.t('component.kingdee_off_sync')
										: sourceState === 'connection_error'
											? (sourceDetail ?? ctx.t('component.kingdee_connection_error_sync'))
											: mapping.kind === 'incomplete'
												? ctx.t(orderSetupMessage(mapping.field))
												: null}
		{#if blocked}
			<span class="text-meta whitespace-normal" role="status">{blocked}</span>
		{/if}
		{#if !view.record.$approval}
			<Button
				disabled={disabled || Boolean(blocked) || Boolean(activeForm?.pending)}
				onclick={syncOrder}
			>
				{ctx.t('component.sync_kingdee')}
			</Button>
		{/if}
	{/if}
{/snippet}
{#snippet lines(form: FormState, book: LineBook)}
	{#snippet productCell({ row }: { field: string; row: Row })}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		{@const editable =
			childForm !== undefined &&
			lineProductEditable(childForm.mode) &&
			canEditChildField(form, childForm, 'product')}
		{@const error = childForm?.field_errors.get('product')}
		{@const productId = childForm
			? childForm.id<'products'>('product')
			: typeof row['product'] === 'string'
				? (row['product'] as Id<'products'>)
				: null}
		<Stack gap="xs">
			{#if editable}
				<Picker
					{ctx}
					of="products"
					value={productId}
					where={{ active: { eq: true } }}
					disabled={form.pending || Boolean(childForm?.pending)}
					invalid={Boolean(error)}
					on_change={(next) => {
						if (!childForm || productId === next) return;
						childForm.set('product', next);
						if (productId && !childForm.locked('tax_rate')) childForm.set('tax_rate', null);
					}}
				/>
			{:else}
				<Show {ctx} kind={{ kind: 'ref', to: 'products' }} value={productId} readonly />
			{/if}
			{#if error}<p class="text-xs text-destructive">{error}</p>{/if}
		</Stack>
	{/snippet}
	{#snippet readonlyDecimalCell({ field, row }: { field: string; row: Row })}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		<Show
			{ctx}
			kind={{ kind: 'decimal', scale: 2 }}
			value={childForm ? childForm.get(field) : (row[field] ?? null)}
			readonly
		/>
	{/snippet}
	{#snippet quantityCell({ row }: { field: string; row: Row })}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		{@const rowUnit = lineUnitOf(book, row)}
		{@const editable = pricingEditable && canEditChildField(form, childForm, 'quantity')}
		{@const error = childForm?.field_errors.get('quantity')}
		<Stack gap="xs">
			{#if editable}
				<UnitQuantityInput
					{ctx}
					value={childForm ? childForm.get('quantity') : (row['quantity'] ?? null)}
					unit={rowUnit}
					disabled={form.pending || Boolean(childForm?.pending)}
					invalid={Boolean(error)}
					dense
					aria_label={label(ctx, 'order_lines', 'quantity')}
					on_change={(next) => childForm?.set('quantity', next)}
				/>
			{:else}
				<UnitQuantityInput
					{ctx}
					value={childForm ? childForm.get('quantity') : (row['quantity'] ?? null)}
					unit={rowUnit}
					readonly
					dense
				/>
			{/if}
			{#if error}<p class="text-xs text-destructive">{error}</p>{/if}
		</Stack>
	{/snippet}
	{#snippet unitCell({ row }: { field: string; row: Row })}
		<span>{displayUnit(lineUnitOf(book, row), ctx.locale) || '—'}</span>
	{/snippet}
	{#snippet fulfilledCell({ row }: { field: string; row: Row })}
		{@render stockCell(row, 'posted')}
	{/snippet}
	{#snippet balanceCell({ row }: { field: string; row: Row })}
		{@render stockCell(row, 'open')}
	{/snippet}
	{#snippet stockCell(row: Row, mode: 'posted' | 'open')}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		{@const rowId = typeof row['id'] === 'string' ? row['id'] : null}
		{@const meta = rowId ? lineMetaById.get(rowId) : undefined}
		{@const rowUnit = lineUnitOf(book, row)}
		{@const rawAgreed = childForm ? childForm.get('quantity') : row['quantity']}
		{@const agreedText = rawAgreed == null ? null : String(rawAgreed)}
		{@const rawShipped =
			typeof row['shipped_quantity'] === 'string'
				? row['shipped_quantity']
				: (meta?.shipped_quantity ?? null)}
		{@const {
			delivered: deliveredBd,
			remaining: remainingBd,
			complete,
			over
		} = fulfillmentLine(
			agreedText,
			rawShipped,
			rowId && rowUnit ? deliveredMap.get(`${rowId}/${rowUnit}`) : undefined,
			ended || row['line_closed'] === true || meta?.line_closed === true
		)}
		{@const unitText = displayUnit(rowUnit, ctx.locale)}
		{#if mode === 'posted'}
			{@const partial = BigDecimal.isPositive(deliveredBd) && !complete}
			{@const shownDel = formatDisplayQty(BigDecimal.format(deliveredBd), rowUnit)}
			{@const shownAgr = formatDisplayQty(agreedText, rowUnit)}
			<span
				class={over
					? 'text-xs font-medium tabular-nums text-warning'
					: complete
						? 'text-xs font-medium tabular-nums text-success'
						: partial
							? 'text-xs font-medium tabular-nums'
							: 'text-xs tabular-nums text-muted-foreground'}
			>
				{unitText ? `${shownDel} / ${shownAgr} ${unitText}` : `${shownDel} / ${shownAgr}`}
			</span>
		{:else}
			{@const open = BigDecimal.isPositive(remainingBd)}
			{@const shownBal = formatDisplayQty(BigDecimal.format(remainingBd), rowUnit)}
			<span
				class={open
					? 'text-xs font-medium tabular-nums'
					: 'text-xs tabular-nums text-muted-foreground'}
			>
				{unitText ? `${shownBal} ${unitText}` : shownBal}
			</span>
		{/if}
	{/snippet}
	{#snippet unitPriceCell({ row }: { field: string; row: Row })}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		{@const rowUnit = lineUnitOf(book, row)}
		{@const rawCurrency = form.get('currency') ?? row['currency']}
		{@const rowCurrency =
			typeof rawCurrency === 'string' && rawCurrency !== '' ? rawCurrency : undefined}
		{@const editable = pricingEditable && canEditChildField(form, childForm, 'unit_price')}
		{@const error = childForm?.field_errors.get('unit_price')}
		{@const floor = lineFloorCheck(form, book, row)}
		{@const floorRefused = Boolean(floor?.flagged && floor.rule === 'refuse')}
		<Stack gap="xs">
			{#if editable}
				<UnitPriceInput
					{ctx}
					value={childForm ? childForm.get('unit_price') : (row['unit_price'] ?? null)}
					unit={rowUnit}
					{...rowCurrency ? { currency: rowCurrency } : {}}
					disabled={form.pending || Boolean(childForm?.pending)}
					invalid={Boolean(error) || floorRefused}
					dense
					on_change={(next) => childForm?.set('unit_price', next)}
				/>
			{:else}
				<UnitPriceInput
					{ctx}
					value={childForm ? childForm.get('unit_price') : (row['unit_price'] ?? null)}
					unit={rowUnit}
					{...rowCurrency ? { currency: rowCurrency } : {}}
					readonly
					dense
				/>
			{/if}
			{#if error}
				<p class="text-xs text-destructive">{error}</p>
			{:else if floorRefused && floor}
				<p class="text-xs text-destructive">
					{ctx.t(floor.status === 'missing' ? 'errors.floor_missing' : 'errors.floor_below')}
				</p>
			{/if}
		</Stack>
	{/snippet}
	{#snippet totalCell({ row }: { field: string; row: Row })}
		{@const total = lineTotal(form, row)}
		{@const currency = form.get('currency') ?? row['currency']}
		<span class="tabular-nums">
			{total === null
				? '—'
				: format({ kind: 'money' }, total, {
						locale: ctx.locale,
						...(isCurrency(currency) ? { currency } : {})
					})}
		</span>
	{/snippet}
	{#snippet floorCell({ row }: { field: string; row: Row })}
		{@const floor = lineFloorCheck(form, book, row)}
		{#if !floor}
			<span class="text-xs text-muted-foreground">—</span>
		{:else if floor.status === 'no_currency'}
			<span class="text-xs text-muted-foreground">{ctx.t('component.floor_select_currency')}</span>
		{:else if floor.status === 'no_warehouse'}
			<span class="text-xs text-muted-foreground">{ctx.t('component.floor_select_warehouse')}</span>
		{:else if floor.status === 'missing'}
			<span class="text-xs font-medium text-destructive">
				{ctx.t('component.floor_status_missing')}
			</span>
		{:else if floor.status === 'guide'}
			<span class="text-xs tabular-nums text-muted-foreground">
				{floor.currency}
				{floor.displayFloorNet !== null
					? format(
							{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
							floor.displayFloorNet,
							{ locale: ctx.locale }
						)
					: '—'}/{floor.displayFloorUnit}{#if floor.effectiveOn}
					· {floor.effectiveOn}{/if}
			</span>
		{:else}
			<Stack gap="xs">
				{#if floor.displayDeltaAbs !== null}
					<Inline
						align="center"
						gap="xs"
						class={floor.status === 'met'
							? 'text-xs font-medium tabular-nums text-success'
							: 'text-xs font-medium tabular-nums text-destructive'}
					>
						<Icon
							name={floor.status === 'met' ? 'lucide:chevron-up' : 'lucide:chevron-down'}
							class="size-3.5 shrink-0"
						/>
						<span>
							{floor.currency}
							{format(
								{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
								floor.displayDeltaAbs,
								{ locale: ctx.locale }
							)}/{floor.displayFloorUnit}
						</span>
					</Inline>
				{/if}
				{#if floor.displayFloorNet !== null}
					<span class="text-xs tabular-nums text-muted-foreground">
						{floor.currency}
						{format(
							{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
							floor.displayFloorNet,
							{ locale: ctx.locale }
						)}/{floor.displayFloorUnit}{#if floor.effectiveOn}
							· {floor.effectiveOn}{/if}
					</span>
				{/if}
			</Stack>
		{/if}
	{/snippet}
	{@const isSales = form.get('direction') === 'sales'}
	{@const lineColumns: readonly Col<Row>[] = commercial
		? [
				{
					field: 'product',
					label: label(ctx, 'order_lines', 'product'),
					cell: productCell
				},
				{
					field: 'quantity',
					label: label(ctx, 'order_lines', 'quantity'),
					align: 'end',
					cell: quantityCell
				},
				{ field: 'unit', label: label(ctx, 'order_lines', 'unit'), cell: unitCell },
				...(!draft
					? [
							{
								field: 'shipped_quantity',
								label: ctx.t('component.order_fulfilled'),
								align: 'end' as const,
								cell: fulfilledCell
							},
							{
								field: 'balance',
								label: ctx.t('component.order_line_balance'),
								align: 'end' as const,
								cell: balanceCell
							}
						]
					: []),
				{
					field: 'unit_price',
					label: label(ctx, 'order_lines', 'unit_price'),
					align: 'end',
					cell: unitPriceCell
				},
				...(isSales
					? [
							{
								field: 'floor_net',
								label: ctx.t('component.pricing_floor_check'),
								cell: floorCell
							}
						]
					: []),
				...(pricingEditable
					? (['discount_pct', 'tax_rate'] as const)
					: [
							{
								field: 'discount_pct',
								label: label(ctx, 'order_lines', 'discount_pct'),
								align: 'end' as const,
								cell: readonlyDecimalCell
							},
							{
								field: 'tax_rate',
								label: label(ctx, 'order_lines', 'tax_rate'),
								align: 'end' as const,
								cell: readonlyDecimalCell
							}
						]),
				// calculated on save, never typed
				{
					field: 'total',
					label: label(ctx, 'order_lines', 'total'),
					align: 'end',
					cell: totalCell
				},
				'packaging',
				...(isSales ? ['purchase_order_no'] : [])
			]
		: [
				{
					field: 'product',
					label: label(ctx, 'order_lines', 'product'),
					cell: productCell
				},
				{
					field: 'quantity',
					label: label(ctx, 'order_lines', 'quantity'),
					align: 'end',
					cell: quantityCell
				},
				{ field: 'unit', label: label(ctx, 'order_lines', 'unit'), cell: unitCell },
				...(!draft
					? [
							{
								field: 'shipped_quantity',
								label: ctx.t('component.order_fulfilled'),
								align: 'end' as const,
								cell: fulfilledCell
							},
							{
								field: 'balance',
								label: ctx.t('component.order_line_balance'),
								align: 'end' as const,
								cell: balanceCell
							}
						]
					: []),
				'packaging'
			]}
	<ChildGrid
		{ctx}
		of="orders"
		relation="lines"
		{...id ? { id } : {}}
		columns={lineColumns}
		create={lineAddsAllowed}
		delete={canDeleteLine}
	/>
{/snippet}
{#snippet fulfillment()}{#if id}
		{#snippet creditCheckCell({ row }: { field: string; row: Row })}
			{@const status = creditCheckStatusOf(row['credit_check'])}
			{@const detail =
				typeof row['credit_check_detail'] === 'string' ? row['credit_check_detail'] : null}
			{#if status}
				{@const variant =
					status === 'passed' || status === 'released'
						? ('success' as const)
						: status === 'failed' || status === 'bypassed'
							? ('destructive' as const)
							: ('outline' as const)}
				{@const text = ctx.t(`models.transactions.fields.credit_check.${status}`)}
				{#if detail}
					<Tooltip text={detail}>
						{#snippet trigger({ props })}
							<Badge {...props} tabindex={0} {variant}>{text}</Badge>
						{/snippet}
					</Tooltip>
				{:else}
					<Badge {variant}>{text}</Badge>
				{/if}
			{:else}
				<span class="text-xs text-muted-foreground">—</span>
			{/if}
		{/snippet}
		<Table
			{ctx}
			of="transactions"
			where={{ order: { eq: id }, kind: { in: ['delivery', 'invoice'] } }}
			columns={[
				...transactionSummary[
					ctx.catalog?.transactions?.output === 'logistics' ? 'logistics' : 'default'
				],
				...(view.mode !== 'create' && view.record.direction === 'sales'
					? [
							{
								field: 'credit_check' as const,
								label: label(ctx, 'transactions', 'credit_check'),
								cell: creditCheckCell
							}
						]
					: []),
				'source_updated_at'
			]}
			toolbar={{ new: false }}
		>
			{#snippet empty()}
				<EmptyState
					title={ctx.t('component.transactions_empty')}
					hint={sourceState && sourceState !== 'connected'
						? ctx.t('component.kingdee_empty_connect_hint')
						: fulfillmentSummary?.anyDelivered && view.mode !== 'create' && view.record.kingdee
							? ctx.t(
									view.record.direction === 'sales'
										? 'component.order_issue_without_documents'
										: 'component.order_receipt_without_documents',
									{ progress: fulfillmentSummary.posted }
								)
							: ''}
				/>
			{/snippet}
		</Table>{/if}{/snippet}
{#snippet payments()}{#if id}<Table
			{ctx}
			of="source_payments"
			where={{ order: { eq: id }, active: { eq: true } }}
			columns={['reference', 'kind', 'settled_on', 'amount']}
			order_by={{ settled_on: 'desc' }}
			toolbar={{ new: false }}
		>
			{#snippet empty()}<EmptyState title={ctx.t('component.payments_empty')} />{/snippet}
		</Table>{/if}{/snippet}
{#snippet filed()}{#if id}<Table
			{ctx}
			of="order_files"
			where={{ order: { eq: id } }}
			columns={['title', 'file', 'created_at']}
			toolbar={{
				new:
					ctx.catalog?.order_files?.create && !archived
						? () => open_record('order_files', 'new', { values: { order: id } })
						: false
			}}
		/>{/if}{/snippet}
{#snippet activity()}{#if id}
		<Scroll name={ctx.t('models.activities.label')} size="fill" inset>
			<Stack gap="md">
				{#if ctx.catalog?.activities?.create && !archived}
					<Inline align="center" justify="end">
						<Button
							variant="outline"
							onclick={() => open_record('activities', 'new', { values: { order: id } })}
						>
							{ctx.t('component.new_activity')}
						</Button>
					</Inline>
				{/if}
				<Timeline entries={orderActivityEntries} label={ctx.t('models.activities.label')}>
					{#snippet empty()}
						<EmptyState title={ctx.t('component.activities_empty')} />
					{/snippet}
				</Timeline>
			</Stack>
		</Scroll>{/if}{/snippet}
{#snippet linesActions()}
	{#if fulfillmentSummary}
		<Badge
			variant={fulfillmentSummary.complete
				? 'success'
				: fulfillmentSummary.anyDelivered
					? 'info'
					: 'outline'}
		>
			{ctx.t('component.order_fulfilled_summary', { progress: fulfillmentSummary.progress })}
		</Badge>
	{/if}
{/snippet}
{#snippet connectionBadge()}
	{#if kingdee}
		<Tooltip text={kingdee.detail || kingdee.label}>
			{#snippet trigger({ props })}<Badge {...props} tabindex={0} variant={kingdee.variant}>
					{kingdee.label}
				</Badge>{/snippet}
		</Tooltip>
	{/if}
{/snippet}
{#snippet orderState()}
	{#if view.mode === 'create' && choice !== null}
		<Button variant="ghost" type="button" onclick={() => (choice = null)}>
			<Icon name="lucide:arrow-left" />
			{ctx.t('component.change_order_type')}
		</Button>
	{:else if view.mode !== 'create'}
		<Combobox
			options={[
				{ value: 'unarchived', label: ctx.t('component.order_unarchived') },
				{ value: 'archived', label: ctx.t('component.order_archived') }
			]}
			variant="ghost"
			value={archived ? 'archived' : 'unarchived'}
			aria-label={ctx.t('models.orders.fields.archived')}
			{disabled}
			readonly={!ctx.catalog?.orders?.update}
			on_change={(value) => {
				if (value && (value === 'archived') !== archived) archiveOrder(value === 'archived');
			}}
		/>
	{/if}
{/snippet}
{#if view.mode === 'create' && choice === null}
	<RecordShell
		{ctx}
		of="orders"
		mode="create"
		values={{ ...preset, ...view.values }}
		create={false}
	>
		<Form {ctx} of="orders" mode="create" values={{ ...preset, ...view.values }}>
			{#snippet children(form)}
				<Stack gap="lg">
					{#if view.values.direction ?? preset.direction}
						<h3 class="font-medium">
							{ctx.t(
								(view.values.direction ?? preset.direction) === 'sales'
									? 'component.sales_orders'
									: 'component.purchase_orders'
							)}
						</h3>
					{/if}
					<p class="text-sm text-muted-foreground">{ctx.t('component.choose_order_type')}</p>
					<Grid minimum="card" gap="md">
						{#each kinds as kind (kind)}
							<Bound
								as="button"
								type="button"
								pad="lg"
								class="rounded-control border border-border bg-surface-card text-start transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
								onclick={() => {
									if (tradeValue(form.get('trade')).kind !== kind) form.set('trade', { kind });
									choice = kind;
								}}
							>
								<Stack as="span" gap="md">
									<Inline as="span" align="center">
										<span class="rounded-control bg-surface-muted p-2">
											<Icon
												name={kind === 'domestic' ? 'lucide:truck' : 'lucide:globe'}
												class="size-5"
											/>
										</span>
									</Inline>
									<Stack as="span" gap="xs">
										<span class="text-heading">{ctx.t(`component.order_${kind}`)}</span>
										<span class="text-meta">{ctx.t(`component.order_${kind}_description`)}</span>
									</Stack>
								</Stack>
							</Bound>
						{/each}
					</Grid>
				</Stack>
			{/snippet}
		</Form>
	</RecordShell>
{:else}
	{@const locked = orderLock !== null && view.mode !== 'create'}
	<RecordShell
		{ctx}
		of="orders"
		mode={view.mode}
		{...view.mode === 'create' ? { values: creationValues } : { id: view.record.id }}
		trailing={orderState}
		footer_actions={syncFooter}
		{...kingdee ? { footer: connectionBadge } : {}}
		on_done={(o) => {
			// a new order returns its sheet to the type choice
			if (view.mode === 'create' && o.kind === 'committed' && o.records[0]) {
				choice = null;
				partyPick = null;
			}
		}}
		{...locked && orderLock ? { lock: ctx.t(orderLock) } : {}}
		history={{
			fields: [
				'title',
				'direction',
				'party',
				'owner',
				'warehouse',
				'linked',
				'archived',
				'total',
				'ordered_on',
				'currency',
				'document_language',
				'valid_from',
				'valid_until',
				'payment_terms',
				'trade',
				'packaging',
				'payment_method',
				'buyer_contact',
				'customer_po_no',
				'delivery_address',
				'logistics_handler',
				'notes'
			],
			sources: id
				? [
						'activities',
						'order_lines',
						'transactions',
						...(commercial ? ['source_payments', 'source_sales_lines', 'order_files'] : [])
					].map((of) => ({ of, where: { order: { eq: id } } }))
				: []
		}}
		tabs={id
			? [
					{ name: 'activities', title: ctx.t('models.activities.label'), body: activity },
					{ name: 'transactions', title: ctx.t('section.transactions'), body: fulfillment },
					...(commercial && ctx.catalog?.source_payments
						? [{ name: 'payments', title: ctx.t('models.source_payments.label'), body: payments }]
						: []),
					...(commercial && ctx.catalog?.order_files
						? [{ name: 'files', title: ctx.t('models.order_files.label'), body: filed }]
						: [])
				]
			: []}
	>
		<Form
			{ctx}
			of="orders"
			mode={locked ? 'view' : view.mode}
			readonly={locked}
			size="content"
			{...view.mode === 'create'
				? { values: creationValues }
				: { id: view.record.id, record: view.record }}
		>
			{#snippet children(form)}
				<Section first name="order">
					<Grid gap="md" minimum="compact">
						<!-- the page a new order is opened from fixes its direction (`open_record`) -->
						{#if view.mode === 'create'}
							<Field
								{ctx}
								name="direction"
								readonly={(view.values.direction ?? preset.direction) != null}
							/>
						{/if}
						<!-- Unaudited Kingdee orders allow editing party/owner; audited ones stay Kingdee-owned -->
						<Field {ctx} name="party" readonly={!headerEditable}>
							{#snippet editor(field)}{@render party(form, field)}{/snippet}
						</Field>
						<Field {ctx} name="title" />
						<Field {ctx} name="owner" readonly={!headerEditable} />
						<Field {ctx} name="ordered_on" readonly={!headerEditable} />
						{#if commercial}
							<Field {ctx} name="customer_po_no" />
							<Field {ctx} name="buyer_contact">
								{#snippet editor(field)}{@render buyer(form, field)}{/snippet}
							</Field>
						{:else}
							<Field {ctx} name="warehouse" />
						{/if}
					</Grid>
				</Section>
				{#if commercial}
					<Section name="pricing" icon="lucide:wallet" title={ctx.t('section.order_pricing')}>
						<Grid gap="md" minimum="compact">
							<Field {ctx} name="currency" readonly={!draft} />
							<Field {ctx} name="tax_inclusive" />
							<Field
								{ctx}
								name="payment_terms"
								{...view.mode === 'create'
									? { label: ctx.t('component.order_terms_required') }
									: {}}
								readonly={!headerEditable}
							/>
							<Field {ctx} name="payment_method" />
						</Grid>
					</Section>
					{@render tradeSection(form)}
				{/if}
				<Section
					name="lines"
					{...fulfillmentSummary
						? {
								icon: 'lucide:list',
								title: ctx.t('section.order_fulfillment'),
								actions: linesActions
							}
						: {}}
				>
					<OrderLineBook
						{ctx}
						{form}
						order={id}
						priced={commercial && Boolean(ctx.catalog?.pricing_floors)}
					>
						{#snippet children(book)}
							<Stack gap="md">
								{@render confirmationNotices(form, book)}
								<Bound size="viewport">{@render lines(form, book)}</Bound>
							</Stack>
						{/snippet}
					</OrderLineBook>
				</Section>
				{#if commercial}
					<Section
						name="paperwork"
						icon="lucide:file-text"
						title={ctx.t('section.order_paperwork')}
					>
						<Grid gap="md" minimum="compact">
							<Field {ctx} name="document_language" />
							<Field {ctx} name="valid_from">
								{#snippet editor(field)}{@render validity(form, field)}{/snippet}
							</Field>
							<Field {ctx} name="notes" wide />
						</Grid>
					</Section>
					{@render printSection(form)}
				{/if}
			{/snippet}
		</Form>
	</RecordShell>
{/if}
