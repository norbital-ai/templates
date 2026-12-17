<script lang="ts">
	import { workspaceCurrency } from '../../../lib/workspace-defaults.js';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, DateTime, Effect, Schema } from 'effect';
	import { id_of, type Id, type PlainDate } from '@norbital-ai/fuselage';
	import { fork } from '@norbital-ai/ui/effect';
	import { isMessageKey } from '../../../lib/message-key.js';
	import {
		defaultDeliveryAddress,
		isSelfPickupTerms,
		orderLocale,
		orderTrade,
		warehousePlace,
		type OrderTrade
	} from '../../../lib/order-trade.js';
	import { PrintValues } from '../../../lib/print-details.js';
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
		TableSkeleton,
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
		SegmentedControl,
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
		type Kind,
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
		orderDeliveries,
		orderFulfillmentTotals
	} from './order-delivery.js';
	import {
		buildOrderFinancialLedger,
		buildOrderHistory,
		type OrderHistoryEvent
	} from './order-history.js';
	import OrderLineBook, { isCurrency, type LineBook } from './order-line-book.svelte';
	import OrderGroupsEditor from './order-groups-editor.svelte';
	import ReportTotals from '../../../app/operations/analysis/report-totals.svelte';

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
		readonly deltaSign: 'positive' | 'negative' | 'zero' | null;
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
				deltaSign: null,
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
		const parsedDelta = deltaNet !== null ? BigDecimal.fromString(deltaNet.trim()) : null;
		const deltaSign: LineFloorCheck['deltaSign'] =
			parsedDelta && parsedDelta._tag === 'Some'
				? BigDecimal.isNegative(parsedDelta.value)
					? 'negative'
					: BigDecimal.isPositive(parsedDelta.value)
						? 'positive'
						: 'zero'
				: null;
		const displayFloorUnit = displayUnit(rowUnit ?? floor?.unit, ctx.locale);
		return {
			status: evaluation.status,
			flagged: evaluation.status === 'missing' || evaluation.status === 'below',
			rule,
			currency: orderCurrency,
			rowUnit,
			displayFloorNet,
			displayDeltaAbs,
			deltaSign,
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
		// a new order's line has no form of its own: its row is what is typed
		if (!childForm && stored) return BigDecimal.format(stored);
		const typed = pricingCells.map((cell) =>
			decimalOf(childForm ? childForm.get(cell) : row[cell])
		);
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
	let timelineFilter = $state<'all' | 'changes' | 'fulfillment' | 'financial' | 'activities'>(
		'all'
	);
	let timelineDirection = $state<'desc' | 'asc'>('desc');
	const orderActivities = $derived(
		id === null
			? null
			: ctx.query({
					activities: {
						where: { order: { eq: id } },
						fields: ['title', 'kind', 'due_on', 'done', 'notes'],
						order_by: [{ due_on: 'desc' }, { id: 'desc' }],
						limit: 200
					}
				})
	);
	const orderAmendmentsRead = $derived(
		id !== null && ctx.catalog?.order_amendments
			? ctx.query(
					ctx.catalog.order_amendments.output === 'logistics'
						? {
								order_amendments: {
									output: 'logistics' as const,
									where: { order: { eq: id } },
									fields: [
										'version',
										'changed_on',
										'changed_by',
										'change_type',
										'scope',
										'field_name',
										'item_code',
										'item_name',
										'line_no',
										'before_value',
										'after_value',
										'commercial'
									],
									order_by: [{ changed_on: 'desc' }, { id: 'desc' }],
									limit: 200
								}
							}
						: {
								order_amendments: {
									where: { order: { eq: id } },
									fields: [
										'version',
										'changed_on',
										'changed_by',
										'change_type',
										'scope',
										'field_name',
										'item_code',
										'item_name',
										'line_no',
										'before_value',
										'after_value',
										'reason',
										'commercial'
									],
									order_by: [{ changed_on: 'desc' }, { id: 'desc' }],
									limit: 200
								}
							}
				)
			: null
	);
	const orderTransactionsRead = $derived(
		id !== null && ctx.catalog?.transactions
			? ctx.query(
					ctx.catalog.transactions.output === 'logistics'
						? {
								transactions: {
									output: 'logistics' as const,
									where: { order: { eq: id } },
									fields: ['kind', 'reference', 'status', 'credit_check', 'source_updated_at'],
									order_by: [{ source_updated_at: 'desc' }, { id: 'desc' }],
									limit: 200
								}
							}
						: {
								transactions: {
									where: { order: { eq: id } },
									fields: [
										'kind',
										'reference',
										'status',
										'issued_on',
										'due_on',
										'total',
										'currency',
										'credit_check',
										'source_updated_at',
										'items'
									],
									order_by: [{ issued_on: 'desc' }, { id: 'desc' }],
									limit: 200
								}
							}
				)
			: null
	);
	const orderPaymentsRead = $derived(
		id !== null && commercial && ctx.catalog?.source_payments
			? ctx.query({
					source_payments: {
						where: { order: { eq: id }, active: { eq: true } },
						fields: [
							'kind',
							'reference',
							'offset_against',
							'settled_on',
							'amount',
							'currency',
							'invoice',
							'active'
						],
						order_by: [{ settled_on: 'desc' }, { id: 'desc' }],
						limit: 200
					}
				})
			: null
	);
	const orderReleasesRead = $derived(
		id !== null && ctx.catalog?.credit_releases
			? ctx.query({
					credit_releases: {
						...(ctx.catalog.credit_releases.output === 'logistics'
							? { output: 'logistics' as const }
							: {}),
						where: { order: { eq: id } },
						fields: [
							'delivery_fid',
							'bill_number',
							'bill_on',
							'source_status',
							'approval_status',
							'status',
							'route',
							'released_by',
							'released_at',
							'observed_at',
							'block_reasons'
						],
						order_by: { observed_at: 'desc' },
						limit: 50
					}
				})
			: null
	);
	const orderFilesRead = $derived(
		id !== null && commercial && ctx.catalog?.order_files
			? ctx.query({
					order_files: {
						where: { order: { eq: id } },
						fields: ['title', 'created_at'],
						order_by: { created_at: 'desc' },
						limit: 100
					}
				})
			: null
	);
	const historyEvents = $derived.by<OrderHistoryEvent[]>(() => {
		if (view.mode === 'create') return [];
		const rec = view.record;
		return buildOrderHistory({
			order: {
				direction: rec.direction,
				number: rec.number,
				ordered_on: rec.ordered_on,
				updated_at: rec.updated_at,
				linked: rec.linked,
				archived: rec.archived,
				currency: 'currency' in rec ? rec.currency : null,
				kingdee: rec.kingdee
			},
			amendments: orderAmendmentsRead?.current?.order_amendments.rows ?? [],
			transactions: orderTransactionsRead?.current?.transactions.rows ?? [],
			payments: orderPaymentsRead?.current?.source_payments.rows ?? [],
			creditReleases: orderReleasesRead?.current?.credit_releases.rows ?? [],
			activities: orderActivities?.current?.activities.rows ?? [],
			files: orderFilesRead?.current?.order_files.rows ?? [],
			commercial,
			direction: timelineDirection
		});
	});
	const matchesTimelineFilter = (
		event: OrderHistoryEvent,
		filter: typeof timelineFilter
	): boolean => {
		if (filter === 'all') return true;
		if (filter === 'changes')
			return event.category === 'lifecycle' || event.category === 'amendment';
		if (filter === 'fulfillment')
			return event.category === 'fulfillment' || event.category === 'credit';
		if (filter === 'financial')
			return event.category === 'billing' || event.category === 'settlement';
		return event.category === 'activity' || event.category === 'file';
	};
	const timelineFilterOptions = $derived([
		{
			value: 'all' as const,
			label: ctx.t('component.order_history_all'),
			count: historyEvents.length
		},
		{
			value: 'changes' as const,
			label: ctx.t('component.order_history_changes'),
			count: historyEvents.filter((e) => matchesTimelineFilter(e, 'changes')).length
		},
		{
			value: 'fulfillment' as const,
			label: ctx.t('component.order_history_fulfillment'),
			count: historyEvents.filter((e) => matchesTimelineFilter(e, 'fulfillment')).length
		},
		...(commercial
			? [
					{
						value: 'financial' as const,
						label: ctx.t('component.order_history_financial'),
						count: historyEvents.filter((e) => matchesTimelineFilter(e, 'financial')).length
					}
				]
			: []),
		{
			value: 'activities' as const,
			label: ctx.t('component.order_history_activities'),
			count: historyEvents.filter((e) => matchesTimelineFilter(e, 'activities')).length
		}
	]);
	const formatOrderMoney = (value: string, curr: string) =>
		format({ kind: 'money' }, value, { locale: ctx.locale, currency: curr });
	const timelineTone = (tone: OrderHistoryEvent['tone']): NonNullable<TimelineEntry['tone']> =>
		tone === 'neutral' ? 'default' : tone;
	const historyTimelineEntries = $derived.by<TimelineEntry[]>(() => {
		if (view.mode === 'create') return [];
		const isSales = view.record.direction === 'sales';
		return historyEvents
			.filter((event) => matchesTimelineFilter(event, timelineFilter))
			.map((event): TimelineEntry => {
				const group = format({ kind: 'date' }, event.date, { locale: ctx.locale });
				const interaction = event.target
					? {
							kind: 'pick' as const,
							onpick: () => {
								if (!event.target) return;
								open_record(event.target.model, event.target.id);
							}
						}
					: undefined;
				switch (event.category) {
					case 'lifecycle': {
						const titleKey =
							event.kind === 'order_created'
								? 'component.order_history_created'
								: event.kind === 'order_synced_draft'
									? 'component.order_history_synced_draft'
									: event.kind === 'order_audited'
										? 'component.order_history_audited'
										: event.kind === 'order_closed'
											? 'component.order_history_closed'
											: event.kind === 'order_void'
												? 'component.order_history_void'
												: 'component.order_history_archived';
						const line = [event.reference, event.actor].filter((part): part is string =>
							Boolean(part)
						);
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t(titleKey),
							...(line.length ? { line } : {}),
							...(event.version && event.version !== '000'
								? { mark: { text: `v${event.version}`, variant: 'outline' as const } }
								: {})
						};
					}
					case 'amendment': {
						const reasons = [...new Set(event.diffs.flatMap((d) => (d.reason ? [d.reason] : [])))];
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t('component.order_history_amended', { version: event.version }),
							...(event.actor ? { line: [event.actor] } : {}),
							mark: { text: `v${event.version}`, variant: 'warning' as const },
							notes: event.diffs.map((diff) => {
								const changeLabel = ctx.t(
									`models.order_amendments.fields.change_type.${diff.change_type}`
								);
								const itemLabel = [diff.item_name, diff.item_code].filter(Boolean).join(' ');
								const valueChange =
									diff.before_value != null && diff.after_value != null
										? `${diff.before_value} → ${diff.after_value}`
										: (diff.after_value ?? diff.before_value ?? '');
								const text = [`${changeLabel} · ${diff.field_name}`, valueChange, itemLabel]
									.filter(Boolean)
									.join(' · ');
								return { kind: 'amendment', text };
							}),
							...(reasons.length ? { quote: reasons.join(' · ') } : {})
						};
					}
					case 'fulfillment': {
						const titleKey =
							event.kind === 'delivery_draft'
								? isSales
									? 'component.order_history_delivery_draft_sales'
									: 'component.order_history_delivery_draft_purchasing'
								: event.kind === 'delivery_void'
									? isSales
										? 'component.order_history_delivery_void_sales'
										: 'component.order_history_delivery_void_purchasing'
									: event.kind === 'return'
										? isSales
											? 'component.order_history_return_sales'
											: 'component.order_history_return_purchasing'
										: isSales
											? 'component.order_history_delivery_sales'
											: 'component.order_history_delivery_purchasing';
						const line: string[] = [];
						if (event.quantity !== null) {
							const qtyText = formatDisplayQty(event.quantity, event.unit);
							const unitText = displayUnit(event.unit, ctx.locale);
							line.push(unitText ? `${qtyText} ${unitText}` : qtyText);
						} else if (event.lineCount > 0) {
							line.push(ctx.t('component.order_history_lines_count', { count: event.lineCount }));
						}
						if (event.creditCheck) {
							line.push(ctx.t(`models.transactions.fields.credit_check.${event.creditCheck}`));
						}
						const mark =
							event.kind === 'delivery_void'
								? {
										text: ctx.t('component.order_ledger_void_suffix'),
										variant: 'destructive' as const
									}
								: event.kind === 'delivery_draft'
									? {
											text: ctx.t('models.transactions.fields.status.draft'),
											variant: 'outline' as const
										}
									: event.kind === 'return'
										? {
												text: ctx.t('models.source_sales_lines.fields.kind.return'),
												variant: 'warning' as const
											}
										: undefined;
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t(titleKey, { reference: event.reference }),
							...(line.length ? { line } : {}),
							...(mark ? { mark } : {}),
							...(interaction ? { interaction } : {})
						};
					}
					case 'credit': {
						const titleKey =
							event.status === 'blocked'
								? 'component.order_history_credit_blocked'
								: event.status === 'approved'
									? 'component.order_history_credit_approved'
									: event.status === 'released'
										? 'component.order_history_credit_released'
										: event.status === 'cleared'
											? 'component.order_history_credit_cleared'
											: event.status === 'withdrawn'
												? 'component.order_history_credit_withdrawn'
												: event.status === 'bypassed'
													? 'component.order_history_credit_bypassed'
													: 'component.order_history_credit_superseded';
						const line = [
							event.actor,
							event.route ? ctx.t(`models.credit_releases.fields.route.${event.route}`) : null
						].filter((part): part is string => Boolean(part));
						const variant =
							event.status === 'blocked' || event.status === 'bypassed'
								? ('destructive' as const)
								: event.status === 'released' ||
									  event.status === 'approved' ||
									  event.status === 'cleared'
									? ('success' as const)
									: ('outline' as const);
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t(titleKey, { reference: event.reference }),
							...(line.length ? { line } : {}),
							mark: {
								text: ctx.t(`models.credit_releases.fields.status.${event.status}`),
								variant
							},
							...(event.reasons.length
								? {
										notes: event.reasons.map((reason) => {
											const reasonKey = `models.credit_releases.fields.block_reasons.${reason}`;
											return {
												kind: 'credit',
												text: isMessageKey(reasonKey) ? ctx.t(reasonKey) : reason,
												warn: event.status === 'blocked' || event.status === 'bypassed'
											};
										})
									}
								: {}),
							...(interaction ? { interaction } : {})
						};
					}
					case 'billing': {
						const titleKey =
							event.kind === 'invoice_void'
								? 'component.order_history_invoice_void'
								: event.kind === 'credit_note'
									? 'component.order_history_credit_note'
									: 'component.order_history_invoice';
						const line: string[] = [];
						if (event.amount !== null) {
							line.push(formatOrderMoney(event.amount, event.currency));
						}
						if (event.dueOn) {
							line.push(
								ctx.t('component.order_history_due', {
									date: format({ kind: 'date' }, event.dueOn, { locale: ctx.locale })
								})
							);
						}
						const mark =
							event.kind === 'invoice_void'
								? {
										text: ctx.t('component.order_ledger_void_suffix'),
										variant: 'destructive' as const
									}
								: event.status === 'draft'
									? {
											text: ctx.t('models.transactions.fields.status.draft'),
											variant: 'outline' as const
										}
									: event.kind === 'credit_note'
										? {
												text: ctx.t('component.order_ledger_kind_credit_note'),
												variant: 'warning' as const
											}
										: undefined;
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t(titleKey, { reference: event.reference }),
							...(line.length ? { line } : {}),
							...(mark ? { mark } : {}),
							...(interaction ? { interaction } : {})
						};
					}
					case 'settlement': {
						const titleKey =
							event.kind === 'offset'
								? 'component.order_history_offset'
								: event.kind === 'refund'
									? 'component.order_history_refund'
									: event.kind === 'payment'
										? 'component.order_history_payment'
										: 'component.order_history_receipt';
						const line: string[] = [formatOrderMoney(event.amount, event.currency)];
						if (event.invoiceReference) {
							line.push(
								ctx.t('component.order_history_applies_to', {
									invoice: event.invoiceReference
								})
							);
						}
						const variant =
							event.kind === 'offset'
								? ('info' as const)
								: event.kind === 'refund'
									? ('warning' as const)
									: ('success' as const);
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t(titleKey, { reference: event.reference }),
							line,
							mark: {
								text: ctx.t(`component.order_ledger_kind_${event.kind}`),
								variant
							},
							...(interaction ? { interaction } : {})
						};
					}
					case 'activity':
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: event.title,
							line: [
								enum_text(event.activityKind, {
									t: (key) => activityWords.t(key),
									model: 'activities',
									field: 'kind'
								})
							],
							...(event.done
								? {
										mark: {
											text: ctx.t('models.activities.fields.done'),
											variant: 'success' as const
										}
									}
								: {}),
							...(event.notes ? { quote: event.notes } : {}),
							...(interaction ? { interaction } : {})
						};
					case 'file':
						return {
							key: event.id,
							group,
							icon: event.icon,
							tone: timelineTone(event.tone),
							title: ctx.t('component.order_history_file_added', { title: event.title }),
							...(interaction ? { interaction } : {})
						};
				}
			});
	});
	const financialLedgerLoading = $derived(
		commercial &&
			((orderTransactionsRead !== null && orderTransactionsRead.current === undefined) ||
				(orderPaymentsRead !== null && orderPaymentsRead.current === undefined))
	);
	const financialLedgerTruncated = $derived(
		Boolean(
			orderTransactionsRead?.current?.transactions.next ||
			orderPaymentsRead?.current?.source_payments.next
		)
	);
	const financialLedger = $derived.by(() => {
		if (view.mode === 'create' || !commercial || financialLedgerLoading) return null;
		const rec = view.record;
		const orderCurrency = 'currency' in rec && rec.currency ? rec.currency : workspaceCurrency;
		return buildOrderFinancialLedger({
			orderCurrency,
			orderTotal: 'total' in rec ? rec.total : null,
			transactions: orderTransactionsRead?.current?.transactions.rows ?? [],
			payments: orderPaymentsRead?.current?.source_payments.rows ?? []
		});
	});
	const ledgerMoneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const ledgerDateKind: Kind = { kind: 'date', optional: true };
	const ledgerNonZero = (value: string) => !BigDecimal.isZero(BigDecimal.fromStringUnsafe(value));
	const day = ctx.clock('day');
	const isOwner = Schema.is(id_of('sys_user'));
	const preset = create_values<InsertOf<'orders'>>();
	let choice = $state<OrderTrade['kind'] | null>(null);
	let latestBatchDate = $state<PlainDate | null>(null);
	const creationValues = $derived.by(() => {
		if (view.mode !== 'create') return {};
		const supplied = { ...preset, ...view.values };
		const sales = supplied.direction === 'sales';
		return {
			ordered_on: day.today,
			...(ctx.actor?.kind === 'member' && isOwner(ctx.actor.id) ? { owner: ctx.actor.id } : {}),
			...(sales && choice ? { tax_inclusive: choice === 'domestic' } : {}),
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
	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);
	const isAdmin = $derived(ctx.actor?.kind === 'member' && ctx.actor.admin);
	const managerViewingOtherSo = $derived(
		view.mode !== 'create' &&
			view.record.direction === 'sales' &&
			ctx.actor?.kind === 'member' &&
			!ctx.actor.admin &&
			ctx.policies.includes('manager') &&
			view.record.owner !== ctx.actor.id
	);
	let matchedLogisticsHandlers = $state<readonly Id<'sys_user'>[]>([]);
	const staffTeamsRead = ctx.query({
		sys_team: { fields: ['id', 'policies'], limit: 200 }
	});
	const salesTeamIds = $derived(
		(staffTeamsRead.current?.sys_team.rows ?? [])
			.filter((team) => team.policies.includes('sales'))
			.map((team) => team.id)
	);
	const logisticsTeamIds = $derived(
		(staffTeamsRead.current?.sys_team.rows ?? [])
			.filter((team) => team.policies.includes('logistics'))
			.map((team) => team.id)
	);
	const canManageKingdeeStatus = $derived(
		Boolean(
			commercial &&
			!draft &&
			!archived &&
			view.mode !== 'create' &&
			view.record.kingdee &&
			ctx.actor?.kind === 'member' &&
			(ctx.actor.admin ||
				ctx.policies.includes('finance') ||
				(ctx.policies.includes('manager') && !managerViewingOtherSo))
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
	const contractLayout = (form: FormState) => {
		const kind = contractKind(form.get('direction') === 'purchasing' ? 'purchasing' : 'sales');
		const trade = tradeValue(form.get('trade'));
		const locale = orderLocale({ kind: trade.kind === 'foreign' ? 'foreign' : 'domestic' });
		const rows = layouts.current?.document_templates.rows ?? [];
		return (
			currentTemplate(rows, kind, locale) ??
			currentTemplate(rows, kind, locale === 'zh' ? 'en' : 'zh')
		)?.id;
	};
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
	const orderReleases = $derived.by(() => {
		const rows = (orderReleasesRead?.current?.credit_releases.rows ?? []).filter(
			(row) => row.source_status === 'blocked' || row.source_status === 'bypassed'
		);
		const seen = new Set<string>();
		return rows.filter((row) => {
			const key = row.delivery_fid || row.bill_number;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	});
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
						fields: [
							'currency',
							'credit_limit',
							'credit_used',
							'credit_hold',
							'control_mode',
							'control_scope'
						],
						limit: 5
					}
				})
			: null
	);
	const partyCreditRows = $derived(partyCreditRead?.current?.credit_snapshots.rows ?? []);
	// a read that failed is said: no notice is shown as if its records were absent
	const readError = $derived(
		linesRead?.error ??
			deliveriesRead?.error ??
			orderReleasesRead?.error ??
			orderAmendmentsRead?.error ??
			orderTransactionsRead?.error ??
			orderPaymentsRead?.error ??
			orderActivities?.error ??
			orderFilesRead?.error ??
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
		field: 'place_of_loading' | 'place_of_delivery' | 'delivery_address',
		was: string | null,
		next: string | null
	) => {
		const trade = tradeValue(form.get('trade'));
		if (field === 'delivery_address') {
			if (!form.get(field) || form.get(field) === was) form.set(field, next);
		} else if (trade.kind === 'foreign' && (!trade[field] || trade[field] === was)) {
			form.set('trade', { ...trade, [field]: next });
		}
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
		const direction = form.get('direction') === 'purchasing' ? 'purchasing' : 'sales';
		const site = direction === 'purchasing' ? 'place_of_delivery' : 'place_of_loading';
		const partyId = form.id<'parties'>('party');
		const termsId = form.id<'settlements'>('payment_terms');
		fork(
			ctx
				.query({
					warehouses: {
						where: { id: { in: [before, next].flatMap((w) => (w ? [w] : [])) } },
						fields: ['name', 'address'],
						limit: 2
					},
					...(partyId
						? {
								parties: {
									where: { id: { eq: partyId } },
									fields: ['address'],
									limit: 1
								}
							}
						: {}),
					...(termsId
						? {
								settlements: {
									where: { id: { eq: termsId } },
									fields: ['name'],
									limit: 1
								}
							}
						: {})
				})
				.pipe(
					Effect.map((answer) => {
						const place = (w: Id<'warehouses'> | null) =>
							warehousePlace(answer.warehouses.rows.find((row) => row.id === w));
						if (form.id<'warehouses'>('warehouse') === next) {
							if (form.notice?.text === 'component.catalog_defaults_unavailable')
								form.notice = null;
							const beforePlace = place(before);
							const afterPlace = place(next);
							follow(form, site, beforePlace, afterPlace);
							const partyAddress = answer.parties?.rows[0]?.address ?? null;
							const selfPickup = isSelfPickupTerms(answer.settlements?.rows[0]?.name);
							follow(
								form,
								'delivery_address',
								defaultDeliveryAddress(direction, {
									warehouse: beforePlace,
									partyAddress,
									selfPickup
								}),
								defaultDeliveryAddress(direction, {
									warehouse: afterPlace,
									partyAddress,
									selfPickup
								})
							);
						}
					})
				),
			() => {
				if (form.id<'warehouses'>('warehouse') === next)
					form.notice = { tone: 'danger', text: 'component.catalog_defaults_unavailable' };
			}
		);
	}
	function pickPaymentTerms(form: FormState, field: FieldEditor, next: Id<'settlements'> | null) {
		const before = form.id<'settlements'>('payment_terms');
		field.on_change(next);
		if (next === before || form.get('direction') === 'purchasing') return;
		const partyId = form.id<'parties'>('party');
		const warehouseId = form.id<'warehouses'>('warehouse');
		if (!partyId && !warehouseId) return;
		fork(
			ctx
				.query({
					settlements: {
						where: { id: { in: [before, next].flatMap((s) => (s ? [s] : [])) } },
						fields: ['name'],
						limit: 2
					},
					...(partyId
						? {
								parties: {
									where: { id: { eq: partyId } },
									fields: ['address'],
									limit: 1
								}
							}
						: {}),
					...(warehouseId
						? {
								warehouses: {
									where: { id: { eq: warehouseId } },
									fields: ['name', 'address'],
									limit: 1
								}
							}
						: {})
				})
				.pipe(
					Effect.map((answer) => {
						if (form.id<'settlements'>('payment_terms') !== next) return;
						if (form.notice?.text === 'component.catalog_defaults_unavailable') form.notice = null;
						const termsName = (s: Id<'settlements'> | null) =>
							answer.settlements.rows.find((row) => row.id === s)?.name ?? null;
						const partyAddress = answer.parties?.rows[0]?.address ?? null;
						const whPlace = warehousePlace(answer.warehouses?.rows[0]);
						follow(
							form,
							'delivery_address',
							defaultDeliveryAddress('sales', {
								warehouse: whPlace,
								partyAddress,
								selfPickup: isSelfPickupTerms(termsName(before))
							}),
							defaultDeliveryAddress('sales', {
								warehouse: whPlace,
								partyAddress,
								selfPickup: isSelfPickupTerms(termsName(next))
							})
						);
					})
				),
			() => {
				if (form.id<'settlements'>('payment_terms') === next)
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
		const warehouseId = form.id<'warehouses'>('warehouse');
		const termsId = form.id<'settlements'>('payment_terms');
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
					},
					...(warehouseId
						? {
								warehouses: {
									where: { id: { eq: warehouseId } },
									fields: ['name', 'address'],
									limit: 1
								}
							}
						: {}),
					...(termsId
						? {
								settlements: {
									where: { id: { eq: termsId } },
									fields: ['name'],
									limit: 1
								}
							}
						: {})
				})
				.pipe(
					Effect.map((answer) => {
						if (form.id<'parties'>('party') !== next) return;
						if (form.notice?.text === 'component.catalog_defaults_unavailable') form.notice = null;
						const address = (p: Id<'parties'> | null) =>
							answer.parties.rows.find((row) => row.id === p)?.address ?? null;
						if (form.get('direction') !== 'purchasing') {
							const whPlace = warehousePlace(answer.warehouses?.rows[0]);
							const selfPickup = isSelfPickupTerms(answer.settlements?.rows[0]?.name);
							follow(
								form,
								'delivery_address',
								defaultDeliveryAddress('sales', {
									warehouse: whPlace,
									partyAddress: address(before),
									selfPickup
								}),
								defaultDeliveryAddress('sales', {
									warehouse: whPlace,
									partyAddress: address(next),
									selfPickup
								})
							);
						}
						if (creatingSale) {
							const oldParty = answer.parties.rows.find((row) => row.id === before);
							const newParty = answer.parties.rows.find((row) => row.id === next);
							if (
								tradeValue(form.get('trade')).kind === 'domestic' &&
								!currencyPreset &&
								(!form.field_dirty('currency') || form.get('currency') === oldParty?.currency)
							)
								form.set('currency', newParty?.currency ?? workspaceCurrency);
						}
						if (!form.get('buyer_contact') && answer.contacts.rows[0])
							form.set('buyer_contact', answer.contacts.rows[0].id);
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

{#snippet salesOwner(form: FormState, field: FieldEditor)}
	{@const isSales = form.get('direction') !== 'purchasing'}
	<Picker
		{ctx}
		of="sys_user"
		id={field.id}
		value={form.id<'sys_user'>('owner')}
		where={isSales && (salesTeamIds.length > 0 || (actorId && ctx.policies.includes('manager')))
			? {
					active: { eq: true },
					or: [
						...(salesTeamIds.length > 0 ? [{ team: { in: salesTeamIds } }] : []),
						...(actorId && ctx.policies.includes('manager') ? [{ id: { eq: actorId } }] : [])
					]
				}
			: { active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
	/>
{/snippet}
{#snippet logisticsPicker(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="sys_user"
		id={field.id}
		value={form.id<'sys_user'>('logistics_handler')}
		where={matchedLogisticsHandlers.length > 0
			? { active: { eq: true }, id: { in: [...matchedLogisticsHandlers] } }
			: logisticsTeamIds.length > 0
				? { active: { eq: true }, team: { in: logisticsTeamIds } }
				: { active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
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
{#snippet paymentTerms(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="settlements"
		id={field.id}
		value={form.id<'settlements'>('payment_terms')}
		where={{ active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={(next) => pickPaymentTerms(form, field, next)}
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
{#snippet orderTypeField(form: FormState)}
	{@const data = tradeValue(form.get('trade'))}
	{@const kind = data.kind === 'foreign' ? 'foreign' : 'domestic'}
	{@const editable = canEditOrderField(form, 'trade')}
	{@const busy = form.pending}
	{@const tradeError = form.field_errors.get('trade')}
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
{/snippet}
{#snippet deliveryDateField(form: FormState)}
	{@const data = tradeValue(form.get('trade'))}
	{@const kind = data.kind === 'foreign' ? 'foreign' : 'domestic'}
	{@const isSalesOrder = form.get('direction') !== 'purchasing'}
	{@const editable = canEditOrderField(form, 'trade') && shipmentEditable}
	{@const busy = form.pending}
	{@const currentHeaderDate = form.get('estimated_delivery_date')}
	{@const staleHeaderDate =
		view.mode !== 'create' &&
		shipmentEditable &&
		latestBatchDate !== null &&
		currentHeaderDate !== latestBatchDate}
	<!-- Estimated delivery date flushed cleanly to the RHS column -->
	<div class="col-span-full flex flex-wrap items-end justify-end gap-4">
		{#if kind === 'foreign'}
			{@const descriptor = orderTrade.arms.foreign.shipment}
			{@const fieldId = 'order-trade-shipment'}
			{@const value = data['shipment'] ?? null}
			{@const change = (next: Value) =>
				form.set('trade', { ...tradeValue(form.get('trade')), shipment: next })}
			<div class="min-w-64 flex-1">
				<FieldControl
					id={fieldId}
					label={tradeFieldLabel(ctx, 'shipment')}
					readonly={!editable}
					wide={editable}
					data-field="trade-shipment"
				>
					{#if !editable}
						<Show {ctx} kind={descriptor} {value} readonly />
					{:else}
						{@render shipment(form, busy, value, change, fieldId)}
					{/if}
				</FieldControl>
			</div>
		{/if}
		<div class="ms-auto w-full sm:w-64">
			<Field
				{ctx}
				name="estimated_delivery_date"
				label={ctx.t(
					isSalesOrder
						? 'orders.groups.estimated_delivery_date'
						: 'orders.groups.estimated_arrival_date'
				)}
				readonly={!shipmentEditable}
			/>
			{#if staleHeaderDate && latestBatchDate}
				<Inline align="center" justify="end" gap="xs" class="mt-1">
					<span class="text-xs text-muted-foreground">
						{ctx.t('orders.groups.sync_header_hint', { date: latestBatchDate })}
					</span>
					<Button
						type="button"
						variant="link"
						class="h-auto p-0 text-xs"
						onclick={() => form.set('estimated_delivery_date', latestBatchDate)}
					>
						{ctx.t('orders.groups.sync_header_action')}
					</Button>
				</Inline>
			{/if}
		</div>
	</div>
{/snippet}
{#snippet orderPrintDetails(form: FormState)}
	{@const printEditable = canEditOrderField(form, 'print_values')}
	{@const layout = contractLayout(form)}
	{@const busy = form.pending}
	{@const tradeError = form.field_errors.get('trade')}
	{#if tradeError}<p class="text-xs text-destructive">{tradeError}</p>{/if}
	{#if layout}
		{#if printEditable}
			<PrintDetails
				{ctx}
				{layout}
				scope="order"
				mode="edit"
				value={printValuesOf(form.get('print_values'))}
				on_change={(next) => form.set('print_values', next)}
				id="order-print-values"
				disabled={busy}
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
	{@const attention = failure || creditWarn || orderReleases.length > 0}
	{#if attention}
		{@const label =
			failure?.message ??
			(creditWarn?.held ? ctx.t('component.order_credit_hold') : ctx.t('component.review_credit'))}
		<div class="flex h-8 min-w-0 items-center pointer-coarse:h-11" role="status">
			<Popover.Root>
				<Popover.Trigger
					class="inline-flex h-full min-w-0 max-w-full items-center gap-2 rounded-sm text-sm text-destructive hover:bg-accent"
					title={label}
				>
					<Icon name="lucide:triangle-alert" class="size-4 shrink-0" />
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
					</Stack>
				</Popover.Content>
			</Popover.Root>
		</div>
	{/if}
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
	{#if view.mode !== 'create' && draft && commercial && !managerViewingOtherSo && Boolean(ctx.catalog?.orders?.update)}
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
{#snippet priceCell(form: FormState, book: LineBook, row: Row, show: 'floor' | 'delta' | 'total')}
	{#if show === 'floor'}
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
		{:else if floor.displayFloorNet !== null}
			<span class="text-xs tabular-nums text-muted-foreground">
				{floor.currency}
				{format(
					{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
					floor.displayFloorNet,
					{ locale: ctx.locale }
				)}/{floor.displayFloorUnit}{#if floor.effectiveOn}
					· {floor.effectiveOn}{/if}
			</span>
		{:else}
			<span class="text-xs text-muted-foreground">—</span>
		{/if}
	{:else if show === 'delta'}
		{@const floor = lineFloorCheck(form, book, row)}
		{#if floor && (floor.status === 'met' || floor.status === 'below') && floor.displayDeltaAbs !== null && floor.deltaSign !== null}
			<span
				class={floor.deltaSign === 'negative'
					? 'text-xs font-medium tabular-nums text-destructive'
					: 'text-xs font-medium tabular-nums text-success'}
			>
				{floor.deltaSign === 'negative'
					? '-'
					: floor.deltaSign === 'positive'
						? '+'
						: ''}{floor.currency}
				{format(
					{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
					floor.displayDeltaAbs,
					{ locale: ctx.locale }
				)}/{floor.displayFloorUnit}
			</span>
		{:else}
			<span class="text-xs text-muted-foreground">—</span>
		{/if}
	{:else}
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
	{/if}
{/snippet}
{#snippet batches(form: FormState, book: LineBook, locked: boolean)}
	{#snippet price(row: Row, show: 'floor' | 'delta' | 'total')}
		{@render priceCell(form, book, row, show)}
	{/snippet}
	<OrderGroupsEditor
		{ctx}
		{form}
		mode={locked ? 'view' : view.mode}
		order_id={id}
		{commercial}
		{locked}
		shipment_editable={shipmentEditable}
		pricing_editable={pricingEditable}
		can_add_lines={lineAddsAllowed}
		can_delete_line={view.mode === 'create' ? true : canDeleteOrderLine(view.record, 0)}
		{price}
		floors={commercial && Boolean(ctx.catalog?.pricing_floors)}
		on_latest_date={(date) => {
			latestBatchDate = date;
		}}
	/>
{/snippet}
{#snippet lines(form: FormState, book: LineBook)}
	{#snippet batchCell({ row }: { field: string; row: Row })}
		{@const childForm = form.child_forms.get(`lines:${row.id}`)}
		{@const group = childForm
			? childForm.id<'order_groups'>('group')
			: typeof row['group'] === 'string'
				? (row['group'] as Id<'order_groups'>)
				: null}
		{@const error = childForm?.field_errors.get('group')}
		<Stack gap="xs">
			{#if id && childForm && shipmentEditable && canEditChildField(form, childForm, 'group')}
				<Picker
					{ctx}
					of="order_groups"
					value={group}
					where={{ order: { eq: id } }}
					disabled={form.pending || childForm.pending}
					invalid={Boolean(error)}
					on_change={(next) => childForm.set('group', next)}
				/>
			{:else}
				<Show {ctx} kind={{ kind: 'ref', to: 'order_groups' }} value={group} readonly />
			{/if}
			{#if error}<p class="text-xs text-destructive">{error}</p>{/if}
		</Stack>
	{/snippet}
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
		{@render priceCell(form, book, row, 'total')}
	{/snippet}
	{#snippet floorCell({ row }: { field: string; row: Row })}
		{@render priceCell(form, book, row, 'floor')}
	{/snippet}
	{#snippet floorDeltaCell({ row }: { field: string; row: Row })}
		{@render priceCell(form, book, row, 'delta')}
	{/snippet}
	{@const isSales = form.get('direction') === 'sales'}
	{@const lineColumns: readonly Col<Row>[] = commercial
		? [
				{
					field: 'product',
					label: label(ctx, 'order_lines', 'product'),
					cell: productCell
				},
				{ field: 'group', label: label(ctx, 'order_lines', 'group'), cell: batchCell },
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
							},
							{
								field: 'floor_delta',
								label: ctx.t('component.floor_delta'),
								align: 'end' as const,
								cell: floorDeltaCell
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
				{ field: 'group', label: label(ctx, 'order_lines', 'group'), cell: batchCell },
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
{#snippet deliveriesTab()}{#if id}
		{@const isSalesOrder = view.mode !== 'create' && view.record.direction === 'sales'}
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
			where={{ order: { eq: id }, kind: { eq: 'delivery' } }}
			columns={[
				'reference',
				'status',
				...(commercial ? ['issued_on' as const] : []),
				...(isSalesOrder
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
			order_by={commercial ? { issued_on: 'desc' } : { source_updated_at: 'desc' }}
			toolbar={{ new: false }}
		>
			{#snippet empty()}
				<EmptyState
					title={ctx.t(
						isSalesOrder ? 'component.order_deliveries_empty' : 'component.order_receipts_empty'
					)}
					hint={sourceState && sourceState !== 'connected'
						? ctx.t('component.kingdee_empty_connect_hint')
						: fulfillmentSummary?.anyDelivered && view.mode !== 'create' && view.record.kingdee
							? ctx.t(
									isSalesOrder
										? 'component.order_issue_without_documents'
										: 'component.order_receipt_without_documents',
									{ progress: fulfillmentSummary.posted }
								)
							: ''}
				/>
			{/snippet}
		</Table>{/if}{/snippet}
{#snippet billingTab()}{#if id}
		{#if financialLedgerLoading}
			<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
		{:else if financialLedger}
			{@const isSalesOrder = view.mode !== 'create' && view.record.direction === 'sales'}
			{@const summary = financialLedger.summary}
			{#snippet ledgerTypeCell({
				row
			}: {
				field: string;
				row: (typeof financialLedger.rows)[number];
			})}
				{@const variant =
					row.status === 'void'
						? ('destructive' as const)
						: row.status === 'draft'
							? ('outline' as const)
							: row.rowKind === 'credit_note' || row.rowKind === 'refund'
								? ('warning' as const)
								: row.rowKind === 'offset'
									? ('info' as const)
									: row.rowKind === 'receipt' || row.rowKind === 'payment'
										? ('success' as const)
										: ('outline' as const)}
				{@const typeLabel = ctx.t(`component.order_ledger_kind_${row.rowKind}`)}
				<Inline align="center" gap="xs">
					<Badge {variant}>
						{row.status === 'void'
							? `${typeLabel} · ${ctx.t('component.order_ledger_void_suffix')}`
							: row.status === 'draft'
								? `${typeLabel} · ${ctx.t('models.transactions.fields.status.draft')}`
								: typeLabel}
					</Badge>
				</Inline>
			{/snippet}
			{@const ledgerColumns: readonly Col<(typeof financialLedger.rows)[number]>[] = [
				{ field: 'date', label: ctx.t('component.order_ledger_date'), kind: ledgerDateKind },
				{ field: 'rowKind', label: ctx.t('component.order_ledger_type'), cell: ledgerTypeCell },
				{ field: 'reference', label: ctx.t('component.order_ledger_document') },
				...(financialLedger.rows.some((r) => r.linkedInvoiceReference !== null)
					? [
							{
								field: 'linkedInvoiceReference' as const,
								label: ctx.t('component.order_ledger_applies_to')
							}
						]
					: []),
				{ field: 'dueOn', label: label(ctx, 'orders', 'due_on'), kind: ledgerDateKind },
				{
					field: 'amount',
					label: ctx.t('component.order_ledger_amount'),
					kind: ledgerMoneyKind,
					align: 'end'
				},
				{
					field: 'open',
					label: ctx.t('component.order_ledger_invoice_open'),
					kind: ledgerMoneyKind,
					align: 'end'
				}
			]}
			<Stack size="fill" gap="sm">
				{#if financialLedger.rows.length > 0 && !financialLedgerTruncated && !summary.hasForeignCurrency}
					<ReportTotals>
						<div>
							<dt>{ctx.t('component.order_ledger_invoiced_net')}</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.invoicedNet} row={summary} />
							</dd>
						</div>
						{#if ledgerNonZero(summary.creditNotes)}
							<div>
								<dt>{ctx.t('component.order_ledger_credits')}</dt>
								<dd>
									<Show {ctx} kind={ledgerMoneyKind} value={summary.creditNotes} row={summary} />
								</dd>
							</div>
						{/if}
						<div>
							<dt>
								{ctx.t(
									isSalesOrder
										? 'component.order_ledger_cash_sales'
										: 'component.order_ledger_cash_purchasing'
								)}
							</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.cashSettled} row={summary} />
							</dd>
						</div>
						{#if ledgerNonZero(summary.offsets)}
							<div>
								<dt>{ctx.t('component.order_ledger_offsets')}</dt>
								<dd><Show {ctx} kind={ledgerMoneyKind} value={summary.offsets} row={summary} /></dd>
							</div>
						{/if}
						{#if ledgerNonZero(summary.refunds)}
							<div>
								<dt>{ctx.t('component.order_ledger_refunds')}</dt>
								<dd><Show {ctx} kind={ledgerMoneyKind} value={summary.refunds} row={summary} /></dd>
							</div>
						{/if}
						<div>
							<dt>{ctx.t('component.order_ledger_open')}</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.openBalance} row={summary} />
							</dd>
						</div>
					</ReportTotals>
				{/if}
				<Table
					{ctx}
					of={financialLedger.rows}
					key="order_billing_ledger"
					columns={ledgerColumns}
					on_open={(row) => open_record(row.target.model, row.target.id)}
					toolbar={{ new: false }}
				>
					{#snippet empty()}
						<EmptyState title={ctx.t('component.order_billing_empty')} />
					{/snippet}
				</Table>
			</Stack>
		{/if}{/if}{/snippet}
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
{#snippet timelineTab()}{#if id}
		<Scroll name={ctx.t('section.order_timeline')} size="fill" inset>
			<Stack gap="md">
				{#if financialLedger && !financialLedgerTruncated && !financialLedger.summary.hasForeignCurrency}
					{@const summary = financialLedger.summary}
					<ReportTotals>
						<div>
							<dt>{ctx.t('component.order_ledger_ordered')}</dt>
							<dd><Show {ctx} kind={ledgerMoneyKind} value={summary.ordered} row={summary} /></dd>
						</div>
						<div>
							<dt>{ctx.t('component.order_ledger_invoiced_net')}</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.invoicedNet} row={summary} />
							</dd>
						</div>
						<div>
							<dt>{ctx.t('component.order_ledger_settled')}</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.totalSettled} row={summary} />
							</dd>
						</div>
						<div>
							<dt>{ctx.t('component.order_ledger_open')}</dt>
							<dd>
								<Show {ctx} kind={ledgerMoneyKind} value={summary.openBalance} row={summary} />
							</dd>
						</div>
					</ReportTotals>
				{/if}
				<Cluster align="center" justify="between" gap="sm">
					<SegmentedControl
						label={ctx.t('component.order_history_filter')}
						options={timelineFilterOptions}
						value={timelineFilter}
						on_change={(next) => (timelineFilter = next)}
					/>
					<Inline align="center" gap="xs">
						<Button
							variant="ghost"
							onclick={() => (timelineDirection = timelineDirection === 'desc' ? 'asc' : 'desc')}
						>
							<Icon
								name={timelineDirection === 'desc'
									? 'lucide:arrow-down-wide-narrow'
									: 'lucide:arrow-up-narrow-wide'}
							/>
							{ctx.t(
								timelineDirection === 'desc'
									? 'component.order_history_newest'
									: 'component.order_history_oldest'
							)}
						</Button>
						{#if ctx.catalog?.activities?.create && !archived}
							<Button
								variant="outline"
								onclick={() => open_record('activities', 'new', { values: { order: id } })}
							>
								{ctx.t('component.new_activity')}
							</Button>
						{/if}
					</Inline>
				</Cluster>
				<Timeline entries={historyTimelineEntries} label={ctx.t('section.order_timeline')}>
					{#snippet empty()}
						<EmptyState title={ctx.t('component.order_history_empty')} />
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
			readonly={!ctx.catalog?.orders?.update || managerViewingOtherSo}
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
	{@const effectiveLock =
		orderLock ?? (managerViewingOtherSo ? 'component.manager_other_so_readonly' : null)}
	{@const locked = effectiveLock !== null && view.mode !== 'create'}
	<RecordShell
		{ctx}
		of="orders"
		mode={view.mode}
		{...view.mode === 'create' ? { values: creationValues } : { id: view.record.id }}
		trailing={orderState}
		footer_actions={syncFooter}
		{...kingdee ? { footer: connectionBadge } : {}}
		on_done={(o) => {
			// a new order returns its sheet to the type choice and mints a fresh id for the next order
			if (view.mode === 'create' && (o.kind === 'committed' || o.kind === 'pending_approval')) {
				choice = null;
				partyPick = null;
			}
		}}
		{...locked && effectiveLock ? { lock: ctx.t(effectiveLock) } : {}}
		history={{
			fields: commercial
				? [
						'direction',
						'party',
						'owner',
						'warehouse',
						'linked',
						'archived',
						'total',
						'ordered_on',
						'estimated_delivery_date',
						'currency',
						'valid_until',
						'payment_terms',
						'trade',
						'payment_method',
						'buyer_contact',
						'customer_po_no',
						'delivery_address',
						'logistics_handler',
						'contract_remarks',
						'ai_remarks'
					]
				: [
						'direction',
						'party',
						'owner',
						'warehouse',
						'linked',
						'archived',
						'ordered_on',
						'estimated_delivery_date'
					],
			sources: id
				? (commercial
						? [
								'activities',
								'order_groups',
								'order_lines',
								'order_amendments',
								'transactions',
								'source_payments',
								'source_sales_lines',
								'order_files'
							]
						: ['activities']
					).map((of) => ({ of, where: { order: { eq: id } } }))
				: []
		}}
		tabs={id
			? [
					{ name: 'timeline', title: ctx.t('section.order_timeline'), body: timelineTab },
					{
						name: 'deliveries',
						title: ctx.t(
							view.mode !== 'create' && view.record.direction === 'purchasing'
								? 'section.order_receipts'
								: 'section.order_deliveries'
						),
						body: deliveriesTab
					},
					...(commercial && (ctx.catalog?.transactions || ctx.catalog?.source_payments)
						? [
								{
									name: 'billing',
									title: ctx.t('section.order_billing'),
									body: billingTab
								}
							]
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
			derive={{
				estimated_delivery_date: {
					fn: () => latestBatchDate,
					enabled: (f) => f.mode === 'create',
					source: ctx.t('orders.derive.latest_batch')
				}
			}}
		>
			{#snippet children(form)}
				{@const isSalesOrder = form.get('direction') !== 'purchasing'}
				{@const tradeData = tradeValue(form.get('trade'))}
				{@const tradeKind = tradeData.kind === 'foreign' ? 'foreign' : 'domestic'}
				{@const tradeEditable = canEditOrderField(form, 'trade')}
				<Section first name="order">
					<Stack gap="md">
						<Grid gap="md" minimum="compact">
							<!-- the page a new order is opened from fixes its direction (`open_record`) -->
							{#if view.mode === 'create'}
								<Field
									{ctx}
									name="direction"
									readonly={(view.values.direction ?? preset.direction) != null}
								/>
							{/if}
							<Field {ctx} name="party">
								{#snippet editor(field)}{@render party(form, field)}{/snippet}
							</Field>
							<Field
								{ctx}
								name="owner"
								readonly={isSalesOrder &&
									!isAdmin &&
									(ctx.policies.includes('sales') || ctx.policies.includes('manager'))}
							>
								{#snippet editor(field)}{@render salesOwner(form, field)}{/snippet}
							</Field>
							{#if commercial}
								<Field {ctx} name="logistics_handler">
									{#snippet editor(field)}{@render logisticsPicker(form, field)}{/snippet}
								</Field>
							{/if}
							<Field {ctx} name="ordered_on" />
							{#if commercial}
								{@render orderTypeField(form)}
								<Field {ctx} name="currency" />
								<Field {ctx} name="tax_inclusive" />
								<Field
									{ctx}
									name="payment_terms"
									{...view.mode === 'create'
										? { label: ctx.t('component.order_terms_required') }
										: {}}
								>
									{#snippet editor(field)}{@render paymentTerms(form, field)}{/snippet}
								</Field>
								<Field {ctx} name="warehouse">
									{#snippet editor(field)}{@render warehouse(form, field)}{/snippet}
								</Field>
								{@render deliveryDateField(form)}
								{#if isSalesOrder}
									<Field {ctx} name="customer_po_no" />
								{/if}
								<Field {ctx} name="buyer_contact">
									{#snippet editor(field)}{@render buyer(form, field)}{/snippet}
								</Field>
								<Field {ctx} name="payment_method" />
								<Field {ctx} name="valid_until" />
								{#if tradeKind === 'foreign'}
									{#each Object.entries(orderTrade.arms.foreign).filter(([n]) => n !== 'shipment') as [name, descriptor] (name)}
										{@const fieldId = `order-trade-${name}`}
										{@const value = tradeData[name] ?? null}
										{@const change = (next: Value) =>
											form.set('trade', { ...tradeValue(form.get('trade')), [name]: next })}
										{@const wideSub = name === 'other_terms'}
										<FieldControl
											id={fieldId}
											label={tradeFieldLabel(ctx, name)}
											readonly={!tradeEditable}
											wide={wideSub}
											class={wideSub ? 'col-span-full' : undefined}
											data-field={`trade-${name}`}
										>
											{#if !tradeEditable}<Show {ctx} kind={descriptor} {value} readonly />
											{:else}<Editor
													{ctx}
													kind={descriptor}
													{name}
													id={fieldId}
													{value}
													on_change={change}
													disabled={form.pending}
												/>{/if}
										</FieldControl>
									{/each}
								{/if}
								<Field {ctx} name="delivery_address" wide />
								<Field {ctx} name="contract_remarks" wide />
								<Field {ctx} name="ai_remarks" wide />
							{:else}
								<Field {ctx} name="warehouse" />
							{/if}
						</Grid>
						{#if commercial}
							{@render orderPrintDetails(form)}
						{/if}
					</Stack>
				</Section>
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
						on_logistics_handlers={(handlers) => {
							matchedLogisticsHandlers = handlers;
						}}
					>
						{#snippet children(book)}
							<Stack gap="md">
								{@render confirmationNotices(form, book)}
								{#if view.mode === 'create'}
									{@render batches(form, book, locked)}
								{:else}
									{@render lines(form, book)}
									<Section
										name="batches"
										icon="lucide:calendar-days"
										title={label(ctx, 'order_groups')}
									>
										{@render batches(form, book, locked)}
									</Section>
								{/if}
							</Stack>
						{/snippet}
					</OrderLineBook>
				</Section>
			{/snippet}
		</Form>
	</RecordShell>
{/if}
