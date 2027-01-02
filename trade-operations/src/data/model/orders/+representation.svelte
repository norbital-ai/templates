<script lang="ts">
	import { workspaceCurrency } from '../../../service/period/+service.js';
	import type { Snippet } from 'svelte';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Effect, Schema } from 'effect';
	import { id_of, PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import { fork } from '@norbital-ai/ui/effect';
	import {
		defaultDeliveryAddress,
		isSelfPickupTerms,
		incoterms,
		orderTrade,
		partyCurrency,
		tradeStart,
		warehousePlace,
		type OrderTrade
	} from '../../../service/order_trade/+service.js';
	import {
		Alert,
		Field,
		FieldControl,
		Form,
		Editor,
		RecordShell,
		Section,
		type Value,
		Table,
		Tabs,
		Button,
		format,
		Picker,
		Combobox,
		Badge,
		Tooltip,
		Icon,
		NestedTable,
		type NestedTableColumn,
		label,
		create_values,
		use_record_controller,
		use_act,
		type Col,
		type FieldEditor,
		type FormState,
		type InsertOf,
		type Kind,
		type RecordAction,
		type RecordTab,
		type Row
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		orderMapping,
		orderSetup,
		orderSetupMessage
	} from '../../../integration/kingdee/configuration.js';
	import { ledgerBlocked, ledgersRead } from '../../../integration/kingdee/ledger.js';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		qtyToDisplay
	} from '../../../service/quantities/+service.js';
	import {
		orderCreditAssessment,
		releaseStatus
	} from '../../../service/credit_release/+service.js';
	import {
		evaluateSalesLineFloor,
		floorsFor,
		price
	} from '../../../service/commercial/+service.js';
	import {
		canDeleteOrderLine,
		orderAllows,
		orderFormLock,
		orderState,
		orderStateLook,
		worstSync
	} from '../../../service/order_state/+service.js';
	import {
		deliveredByLine,
		fulfillmentLine,
		fulfillmentLines,
		orderDeliveries,
		orderFulfillmentTotals
	} from '../../../service/order_fulfillment/+service.js';
	import {
		buildOrderFinancialLedger,
		type DocumentItems
	} from '../../../service/order_history/+service.js';
	import OrderLineBook, { isCurrency, type LineBook } from './order-line-book.svelte';
	import OrderGroupsEditor, {
		type CreateWarehouseStock,
		type LineFigure,
		type LineReservationInfo
	} from './order-groups-editor.svelte';
	import OrderImpact from './order-impact.svelte';
	import OrderProblems, { type OrderRelease } from './order-problems.svelte';
	import {
		reservableQty,
		reservationActions,
		stockReadFor,
		type ReservationKind
	} from '../../../lib/cover.js';
	import { DECIMAL_ZERO, cmpDecimal, formatDecimalPlain } from '@norbital-ai/fuselage/pure';
	import { openOf, type OrderNow } from '../../../service/order_impact/+service.js';
	import { orderImpact } from '../../../lib/order-impact.svelte.js';
	import {
		freshAt,
		stockProjection,
		type ProjectedStock
	} from '../../../service/stock_availability/+service.js';
	import type { SellingNow } from '../../../lib/selling-limit.svelte.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import type { ReservationIntent } from '../../../lib/ui/reservation-dialog.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'orders'>;
		ctx: ModelPageContext<'orders'>;
	} = $props();
	// a narrower query (logistics) carries no commercial terms
	const mode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders',
				'$approval'
			],
			logistics: ['logistics']
		})
	);
	const commercial = $derived(mode.kind === 'commercial');
	const commercialView = $derived(mode.kind === 'commercial' ? view.for(mode.ctx) : null);
	const commercialRec = $derived(
		commercialView !== null && commercialView.mode !== 'create' ? commercialView.record : null
	);
	const isAdmin = $derived(ctx.for('admin') !== null);
	const isManager = $derived(!isAdmin && ctx.for('manager') !== null);
	const isSalesPolicy = $derived(!isAdmin && ctx.for('sales', 'sales_all_orders') !== null);
	const isFinance = $derived(!isAdmin && ctx.for('finance') !== null);
	const canUpdateOrder = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales',
			'sales_all_orders',
			'procurement',
			'procurement_all_orders',
			'logistics'
		) !== null
	);
	const linkCtx = $derived(ctx.with({ update: { orders: ['linked'] } }));
	const kingdeeActionCtx = $derived(ctx.with({ update: { orders: ['kingdee_action'] } }));
	const sysTeamCtx = $derived(ctx.with({ query: { sys_team: 'default' } }));
	const orderFilesCtx = $derived(ctx.with({ query: { order_files: 'default' } }));
	const orderFilesCreateCtx = $derived(
		ctx.with({ query: { order_files: 'default' }, create: ['order_files'] })
	);
	const canCreateCarrier = $derived(ctx.with({ create: ['logistics_carriers'] }) !== null);
	const orderSources = ['sales_contract', 'customer_po'] as const;
	type OrderSource = (typeof orderSources)[number];
	const releasesCommercialCtx = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales',
			'sales_all_orders',
			'procurement_all_orders',
			'$approval'
		)
	);
	const recordController = use_record_controller();
	const roundDisplay = (value: string | null, unit: string | null, abs = false): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		const base = abs ? BigDecimal.abs(parsed.value) : parsed.value;
		return BigDecimal.format(BigDecimal.scale(BigDecimal.round(base, { scale }), scale));
	};
	type LineFloorCheck =
		| { readonly status: 'no_warehouse' }
		| { readonly status: 'no_currency' }
		| {
				readonly status: 'missing' | 'guide' | 'below' | 'met';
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
		if (!book.floors) return null;
		const productVal = row['product'];
		const productId = typeof productVal === 'string' && productVal !== '' ? productVal : null;
		if (!productId) return null;
		const groupCode = book.group_code;
		const orderedOnRaw = form.get('ordered_on');
		const ordered_on =
			typeof orderedOnRaw === 'string' && orderedOnRaw.trim() !== '' ? orderedOnRaw : day.today;
		const currencyRaw = form.get('currency') ?? row['currency'];
		const orderCurrency =
			typeof currencyRaw === 'string' && currencyRaw !== '' ? currencyRaw : null;
		if (!groupCode || !orderCurrency)
			return { status: !groupCode ? 'no_warehouse' : 'no_currency' };
		const floors = floorsFor(book.floors, groupCode, productId);
		if (!floors) return null;
		const rowUnit =
			(typeof row['unit'] === 'string' && row['unit'].trim() !== '' ? row['unit'] : null) ??
			book.units.get(productId) ??
			null;
		const rawPrice = row['unit_price'];
		const rawDiscount = row['discount_pct'];
		const rawTax = row['tax_rate'];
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
		const parsedDelta = deltaNet !== null ? BigDecimal.fromString(deltaNet.trim()) : null;
		return {
			status: evaluation.status,
			currency: orderCurrency,
			rowUnit,
			displayFloorNet:
				floorNet !== null ? roundDisplay(priceToDisplay(floorNet, rowUnit), rowUnit) : null,
			displayDeltaAbs:
				deltaNet !== null ? roundDisplay(priceToDisplay(deltaNet, rowUnit), rowUnit, true) : null,
			deltaSign:
				parsedDelta && parsedDelta._tag === 'Some'
					? BigDecimal.isNegative(parsedDelta.value)
						? 'negative'
						: BigDecimal.isPositive(parsedDelta.value)
							? 'positive'
							: 'zero'
					: null,
			displayFloorUnit: displayUnit(rowUnit ?? floor?.unit, ctx.locale),
			effectiveOn
		};
	}
	const pricingCells = ['quantity', 'unit_price', 'discount_pct', 'tax_rate'] as const;
	const decimalOf = (value: unknown) => {
		const text = value == null ? '' : String(value).trim();
		const parsed = BigDecimal.fromString(text);
		return text === '' || parsed._tag === 'None' ? null : parsed.value;
	};
	/** A line's total: the stored one while its pricing stands, else what its save will price it at. */
	function lineTotal(form: FormState, row: Row): string | null {
		const stored = decimalOf(row['total']);
		if (stored) return BigDecimal.format(stored);
		const [quantity, unit_price, discount, tax_rate] = pricingCells.map((cell) =>
			decimalOf(row[cell])
		);
		const currency = form.get('currency');
		if (!isCurrency(currency) || !quantity || !unit_price || !tax_rate) return null;
		return price(
			{ currency, tax_inclusive: form.get('tax_inclusive') === true },
			{
				quantity: BigDecimal.format(quantity),
				unit_price: BigDecimal.format(unit_price),
				discount_pct: discount ? BigDecimal.format(discount) : '0',
				tax_rate: BigDecimal.format(tax_rate)
			}
		).total;
	}
	const canEditTrade = (form: FormState) =>
		recordController?.historical !== true &&
		(form.mode === 'edit' || form.mode === 'create') &&
		!form.locked('trade') &&
		(form.capabilities == null ||
			Boolean(
				form.capabilities.fields['trade']?.writable || form.capabilities.fields['trade']?.proposal
			));
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const documentsOf = {
		order_by: [{ issued_on: 'desc' }, { id: 'desc' }],
		limit: 200
	} as const;
	const pricedDocumentsRead = $derived(
		id !== null && mode.kind === 'commercial'
			? mode.ctx.query.transactions({ name: 'row', where: { order: { eq: id } }, ...documentsOf })
			: null
	);
	/** The same documents for logistics, which reads no price and no line of them. */
	const plainDocumentsRead = $derived(
		id !== null && mode.kind === 'logistics'
			? mode.ctx.query.transactions({
					name: 'logistics',
					where: { order: { eq: id } },
					omit: ['order'],
					...documentsOf
				})
			: null
	);
	const orderTransactionsRead = $derived(pricedDocumentsRead ?? plainDocumentsRead);
	const orderPaymentsRead = $derived(
		id !== null && mode.kind === 'commercial'
			? mode.ctx.query.source_payments({
					name: 'row',
					where: { order: { eq: id }, active: { eq: true } },
					order_by: [{ settled_on: 'desc' }, { id: 'desc' }],
					limit: 200
				})
			: null
	);
	const orderReleasesRead = $derived(
		id !== null && releasesCommercialCtx !== null
			? releasesCommercialCtx.query.credit_releases({
					name: 'released',
					where: { order_links: { some: { order: { eq: id } } } },
					order_by: { observed_at: 'desc' },
					limit: 50,
					omit: ['party']
				})
			: id !== null && mode.kind === 'logistics'
				? mode.ctx.query.credit_releases({
						name: 'logistics',
						where: { order_links: { some: { order: { eq: id } } } },
						order_by: { observed_at: 'desc' },
						limit: 50,
						omit: ['party']
					})
				: null
	);
	const financialLedgerLoading = $derived(
		commercial &&
			((orderTransactionsRead !== null && orderTransactionsRead.current === undefined) ||
				(orderPaymentsRead !== null && orderPaymentsRead.current === undefined))
	);
	const financialLedgerTruncated = $derived(
		Boolean(orderTransactionsRead?.current?.next || orderPaymentsRead?.current?.next)
	);
	const financialLedger = $derived.by(() => {
		if (commercialRec === null || financialLedgerLoading) return null;
		const orderCurrency = commercialRec.currency || workspaceCurrency;
		return buildOrderFinancialLedger({
			orderCurrency,
			transactions: pricedDocumentsRead?.current?.rows ?? [],
			payments: orderPaymentsRead?.current?.rows ?? []
		});
	});
	/** An order's deliveries, or receipts, each with what it moved. */
	const deliveries = $derived(
		[
			...(pricedDocumentsRead?.current?.rows ?? []),
			...(plainDocumentsRead?.current?.rows ?? []).map((document) => ({ ...document, items: null }))
		].flatMap((document) =>
			document.kind === 'delivery'
				? [
						{
							id: document.id,
							reference: document.reference,
							status: document.status,
							issued_on: document.issued_on,
							items: document.items ?? []
						}
					]
				: []
		)
	);
	type DocumentItem = DocumentItems[number];
	/** An invoice line may name no delivery or lot, and a delivery bills nothing: an empty column says nothing. */
	const itemColumns = (items: DocumentItems): readonly NestedTableColumn<DocumentItem>[] => {
		const names = (field: 'delivery' | 'lot_number' | 'net_amount') =>
			items.some((item) => item[field] != null);
		return [
			{
				key: 'product',
				label: ctx.t('models.order_lines.fields.product_name'),
				cell: itemProduct
			},
			...(names('delivery')
				? [
						{
							key: 'delivery',
							label: ctx.t('models.transactions.fields.kind.delivery'),
							cell: itemDelivery
						}
					]
				: []),
			...(names('lot_number')
				? [
						{
							key: 'lot',
							label: ctx.t('models.stock_snapshots.fields.lot_number'),
							cell: itemLot
						}
					]
				: []),
			{
				key: 'quantity',
				label: ctx.t('models.orders.fields.quantity'),
				align: 'end',
				cell: itemQuantity
			},
			...(names('net_amount')
				? [
						{
							key: 'net',
							label: ctx.t('models.order_lines.fields.net'),
							align: 'end' as const,
							cell: itemNet
						}
					]
				: [])
		];
	};
	const ledgerMoneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const ledgerDateKind: Kind = { kind: 'date', optional: true };
	const ledgerExtra = {
		creditNotes: 'component.order_ledger_credits',
		debitNotes: 'component.order_ledger_debits',
		offsets: 'component.order_ledger_offsets',
		refunds: 'component.order_ledger_refunds'
	} as const;
	type LedgerRow = NonNullable<typeof financialLedger>['rows'][number];
	type Settlement = LedgerRow['settledBy'][number];
	const settlementColumns = $derived<readonly NestedTableColumn<Settlement>[]>([
		{ key: 'date', label: ctx.t('component.order_ledger_date'), cell: settlementDate },
		{ key: 'kind', label: ctx.t('component.order_ledger_type'), cell: settlementKind },
		{ key: 'document', label: ctx.t('component.order_ledger_document'), cell: settlementDocument },
		{
			key: 'amount',
			label: ctx.t('component.order_ledger_amount'),
			align: 'end',
			cell: settlementAmount
		}
	]);
	const ledgerColumns = $derived<readonly Col<LedgerRow>[]>([
		{ field: 'date', label: ctx.t('component.order_ledger_date'), kind: ledgerDateKind },
		{ field: 'rowKind', label: ctx.t('component.order_ledger_type'), cell: ledgerTypeCell },
		{
			field: 'reference',
			label: ctx.t('component.order_ledger_document'),
			cell: ledgerRefCell
		},
		{ field: 'state', label: ctx.t('component.order_ledger_state'), cell: ledgerStateCell },
		{ field: 'dueOn', label: label(ctx, 'orders', 'due_on'), kind: ledgerDateKind },
		{
			field: 'amount',
			label: ctx.t('component.order_ledger_amount'),
			kind: ledgerMoneyKind,
			align: 'end',
			cell: ledgerAmountCell
		},
		{
			field: 'open',
			label: ctx.t('component.order_ledger_invoice_open'),
			kind: ledgerMoneyKind,
			align: 'end'
		}
	]);
	const day = ctx.clock('day');
	const isOwner = Schema.is(id_of('sys_user'));
	const preset = create_values<InsertOf<'orders'>>();
	// an order that opens with its type (a write Norbius proposes, or a restored local create draft) is past the choice
	const restoredTradeKind = $derived.by((): OrderTrade['kind'] | null => {
		if (view.mode !== 'create' || !recordController?.current?.restored) return null;
		const k = tradeValue(recordController.current.get('trade'))['kind'];
		return k === 'foreign' ? 'foreign' : 'domestic';
	});
	let pickedChoice = $state<OrderTrade['kind'] | null>(
		view.mode === 'create' ? (view.values.trade?.kind ?? null) : null
	);
	let pickedOrderSource = $state<OrderSource>(
		view.mode === 'create' && view.values.order_source === 'customer_po'
			? 'customer_po'
			: 'sales_contract'
	);
	let clearedChoice = $state(false);
	const choice = $derived<OrderTrade['kind'] | null>(
		clearedChoice ? pickedChoice : (pickedChoice ?? restoredTradeKind)
	);
	let latestBatchDate = $state<PlainDate | null>(null);
	const creationValues = $derived.by(() => {
		if (view.mode !== 'create') return {};
		const supplied = { ...preset, ...view.values };
		const createDir = supplied.direction;
		return {
			ordered_on: day.today,
			...(ctx.actor?.kind === 'member' && isOwner(ctx.actor.id) ? { owner: ctx.actor.id } : {}),
			...(createDir === 'sales' ? { order_source: pickedOrderSource } : {}),
			...supplied,
			...(choice ? tradeStart(choice, supplied) : {})
		};
	});
	const tradeValue = (value: Value) =>
		Schema.is(Schema.Record(Schema.String, Schema.Json))(value) ? value : {};
	const kinds = ['domestic', 'foreign'] as const;
	const draft = $derived(view.mode === 'create' || !view.record.linked);
	const archived = $derived(view.mode !== 'create' && view.record.archived);
	const orderLock = $derived(view.mode !== 'create' ? orderFormLock(view.record) : null);
	const changeable = $derived(view.mode === 'create' || orderAllows(view.record, 'edit'));
	const ended = $derived(!changeable);
	const canDeleteLine = (row: Row) => {
		if (view.mode === 'create') return true;
		return canDeleteOrderLine(view.record, row['shipped_quantity']);
	};
	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);
	const managerViewingOtherSo = $derived(
		view.mode !== 'create' &&
			view.record.direction === 'sales' &&
			actorId !== null &&
			isManager &&
			view.record.owner !== actorId
	);
	let matchedLogisticsHandlers = $state<readonly Id<'sys_user'>[]>([]);
	const staffTeamsRead = $derived(
		sysTeamCtx !== null ? sysTeamCtx.query.sys_team({ name: 'default', limit: 200 }) : null
	);
	const salesTeamIds = $derived(
		(staffTeamsRead?.current?.rows ?? [])
			.filter(
				(team) => team.policies.includes('sales') || team.policies.includes('sales_all_orders')
			)
			.map((team) => team.id)
	);
	const logisticsTeamIds = $derived(
		(staffTeamsRead?.current?.rows ?? [])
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
			kingdeeActionCtx !== null &&
			(isAdmin || isFinance || (isManager && !managerViewingOtherSo))
		)
	);
	const ledgers = $derived(
		id && mode.kind === 'commercial' ? mode.ctx.query.sys_integration(ledgersRead) : null
	);
	const termsRead = $derived(
		id && mode.kind === 'commercial'
			? mode.ctx.query.orders({ name: 'terms', where: { id: { eq: id } }, limit: 1 })
			: null
	);
	// both are needed to say anything of the connection
	const held = $derived(ledgers?.current ? termsRead?.current?.rows[0] : undefined);
	const ledger = $derived(held?.ledger ?? null);
	// Logistics does not request the commercial ledger. An unread ledger says nothing about connectivity.
	const ledgerLoaded = $derived(ledgers?.current !== undefined && termsRead?.current !== undefined);
	/** Why Kingdee takes nothing of this order now; null while its ledger is connected, or not read. */
	const disconnected = $derived(ledgerLoaded ? ledgerBlocked(ctx, ledger) : null);
	const setup = $derived(
		orderSetup(ledgers?.current?.rows.find((row) => row.id === ledger?.id)?.configuration)
	);
	const settlement = $derived(held?.payment_terms);
	// a line a commercial manager has yet to decide holds the sync; confirmed orders also track fulfilled qty
	const linesRead = $derived(id ? ctx.query.order_lines(fulfillmentLines(id)) : null);
	const linesPending = $derived(Boolean(linesRead?.current?.rows.some((line) => line.$approval)));
	const needsDeliveryFallback = $derived(
		Boolean(linesRead?.current?.rows.some((line) => line.shipped_quantity == null))
	);
	const deliveriesRead = $derived.by(() => {
		if (!id || draft || mode.kind !== 'commercial' || !needsDeliveryFallback) return null;
		// fuselage-check:allow page-read-waterfall -- the deliveries stand in only for lines Kingdee gave no shipped quantity, which only the lines tell: most orders never read them
		return mode.ctx.query.transactions(orderDeliveries(id));
	});
	const deliveredMap = $derived(deliveredByLine(deliveriesRead?.current?.rows ?? []));
	const formatDisplayQty = (stored: string | null, unit: string | null): string => {
		const shown = qtyToDisplay(stored, unit);
		if (shown === null) return '0';
		const frac = shown.includes('.') ? Math.min(6, shown.split('.')[1]?.length ?? 0) : 0;
		return format({ kind: 'decimal', scale: frac }, shown, { locale: ctx.locale });
	};
	const fulfillmentSummary = $derived.by(() => {
		if (!id || draft) return null;
		const rows = linesRead?.current?.rows;
		if (!rows || rows.length === 0 || linesRead?.current?.next) return null;
		const totals = orderFulfillmentTotals(rows, deliveredMap, ended);
		const progress = totals.groups
			.map((group) => {
				const unitText = displayUnit(group.unit, ctx.locale);
				const del = formatDisplayQty(formatDecimalPlain(group.delivered), group.unit);
				const agr = formatDisplayQty(formatDecimalPlain(group.agreed), group.unit);
				return unitText ? `${del} / ${agr} ${unitText}` : `${del} / ${agr}`;
			})
			.join(' · ');
		const posted = totals.groups
			.map((group) =>
				[
					formatDisplayQty(formatDecimalPlain(group.delivered), group.unit),
					displayUnit(group.unit, ctx.locale)
				]
					.filter(Boolean)
					.join(' ')
			)
			.join(' · ');
		return { ...totals, progress, posted };
	});
	const orderReleases = $derived.by(() => {
		const seen = new Set<string>();
		const found: (OrderRelease & { readonly delivery: string | null })[] = [];
		for (const row of orderReleasesRead?.current?.rows ?? []) {
			for (const d of row.deliveries) {
				if (d.order !== id) continue;
				if (d.status !== 'blocked' && d.status !== 'bypassed') continue;
				const key = d.fid || d.bill_number;
				if (seen.has(key)) continue;
				seen.add(key);
				found.push({
					id: row.id,
					fid: d.fid,
					bill_number: d.bill_number,
					delivery: d.delivery ?? null,
					source_status: d.status,
					approval_status: row.approval_status,
					...(row.$approval ? { $approval: row.$approval } : {})
				});
			}
		}
		return found;
	});
	let partyPick = $state<{ key: Id<'orders'> | null; id: Id<'parties'> | null } | null>(null);
	const initialPartyId = $derived<Id<'parties'> | null>(
		view.mode !== 'create' ? view.record.party : (view.values.party ?? preset.party ?? null)
	);
	const activePartyId = $derived<Id<'parties'> | null>(
		partyPick && partyPick.key === id ? partyPick.id : initialPartyId
	);
	const partyCreditRead = $derived(
		activePartyId && mode.kind === 'commercial'
			? mode.ctx.query.credit_snapshots({
					name: 'row',
					where: { party: { eq: activePartyId } },
					limit: 5
				})
			: null
	);
	const partyCreditRows = $derived(partyCreditRead?.current?.rows ?? []);
	// a read that failed is said: no notice is shown as if its records were absent
	const readError = $derived(
		linesRead?.error ??
			deliveriesRead?.error ??
			orderReleasesRead?.error ??
			orderTransactionsRead?.error ??
			orderPaymentsRead?.error ??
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
	/** Where the order stands, its lines' own writes with it. */
	const stands = $derived(
		view.mode === 'create'
			? null
			: orderState({
					...view.record,
					sync: worstSync([
						view.record.$sync?.kingdee?.status,
						...(linesRead?.current?.rows ?? []).map((line) => line.$sync?.kingdee?.status)
					])
				})
	);
	/** Why an order that is to be in Kingdee is not there yet, where the connection is the reason. */
	const unsent = $derived.by(() => {
		if (disconnected !== null)
			return ledger?.state === 'error'
				? {
						label: ctx.t('component.kingdee_connection_error'),
						variant: 'destructive' as const,
						detail: disconnected
					}
				: {
						label: ctx.t(ledger ? 'component.kingdee_off' : 'component.kingdee_not_configured'),
						variant: 'outline' as const,
						detail: disconnected
					};
		return commercialRec !== null && !commercialRec.write_target
			? {
					label: ctx.t('component.kingdee_not_sent'),
					variant: 'destructive' as const,
					detail: ctx.t('component.kingdee_not_sent_detail')
				}
			: null;
	});
	// the Kingdee SO or PO as last read, or why there is none yet
	const kingdee = $derived.by(() => {
		if (view.mode === 'create' || stands === null || !view.record.linked) return null;
		const so = view.record.kingdee;
		const { label, variant } = orderStateLook[stands];
		const look = { label: ctx.t(label), variant };
		if (stands === 'refused') {
			const refused = linesRead?.current?.rows.find(
				(line) => line.$sync?.kingdee?.status === 'failed'
			);
			const own = view.record.$sync?.kingdee;
			const reason =
				own?.status === 'failed'
					? (own.message ?? '')
					: `${refused?.product_name ?? ''}: ${refused?.$sync?.kingdee?.message ?? ''}`;
			return { ...look, detail: ctx.t('component.kingdee_refused_detail', { reason }) };
		}
		if (!so) return unsent ?? { ...look, detail: ctx.t('component.kingdee_waiting') };
		if (stands === 'sending') return { ...look, detail: ctx.t('component.kingdee_waiting') };
		return {
			...look,
			detail: [
				`${ctx.t('component.kingdee')} · ${so.reference} · ${ctx.t('component.kingdee_version')} ${so.version}`,
				...(stands === 'unaudited' ? [ctx.t('component.kingdee_draft_detail')] : [])
			].join(' · ')
		};
	});
	// once: from then on the order and its Kingdee SO or PO stay in step
	function syncOrder() {
		if (!id || view.mode === 'create' || archived || linkCtx === null) return;
		save.run(
			linkCtx.update.orders([
				{ target: { id, revision: view.record.revision }, set: { linked: true } }
			])
		);
	}
	// the warehouse, party and terms fill the delivery address while the form still holds their previous default
	const followAddress = (form: FormState, was: string | null, next: string | null) => {
		if (!form.get('delivery_address') || form.get('delivery_address') === was)
			form.set('delivery_address', next);
	};
	/** What a pick defaults from, applied while the pick stands; a read that fails says so instead. */
	function defaultsFrom<A, E>(
		form: FormState,
		stands: () => boolean,
		read: Effect.Effect<A, E>,
		apply: (answer: A) => void
	) {
		fork(
			read.pipe(
				Effect.map((answer) => {
					if (!stands()) return;
					if (form.notice?.text === 'component.order_defaults_unavailable') form.notice = null;
					apply(answer);
				})
			),
			() => {
				if (stands())
					form.notice = { tone: 'danger', text: 'component.order_defaults_unavailable' };
			}
		);
	}
	let pickedWarehouse = $state<{ readonly id: Id<'warehouses'>; readonly name: string } | null>(
		null
	);
	const initialWarehouseId = $derived<Id<'warehouses'> | null>(
		view.mode !== 'create'
			? view.record.warehouse
			: (view.values.warehouse ?? preset.warehouse ?? null)
	);
	const activeWarehouseRead = $derived(
		initialWarehouseId !== null && pickedWarehouse?.id !== initialWarehouseId
			? ctx.query.warehouses({
					name: 'row',
					where: { id: { eq: initialWarehouseId } },
					limit: 1
				})
			: null
	);
	const warehouseLabelOf = (form: FormState): string | null => {
		const whId = form.id<'warehouses'>('warehouse');
		if (!whId) return null;
		if (pickedWarehouse && pickedWarehouse.id === whId) return pickedWarehouse.name;
		const loaded = activeWarehouseRead?.current?.rows[0];
		if (loaded && loaded.id === whId) return loaded.name;
		return (
			reservationStockRead?.current?.answer.warehouses.rows.find((w) => w.id === whId)?.name ?? null
		);
	};
	function pickWarehouse(form: FormState, field: FieldEditor, next: Id<'warehouses'> | null) {
		const before = form.id<'warehouses'>('warehouse');
		if (next === null) pickedWarehouse = null;
		field.on_change(next);
		if (mode.kind !== 'commercial') return;
		const commercialCtx = mode.ctx;
		const direction = form.get('direction') === 'purchasing' ? 'purchasing' : 'sales';
		const partyId = form.id<'parties'>('party');
		const termsId = form.id<'settlements'>('payment_terms');
		defaultsFrom(
			form,
			() => form.id<'warehouses'>('warehouse') === next,
			Effect.all(
				{
					warehouses: commercialCtx.query.warehouses({
						name: 'row',
						where: { id: { in: [before, next].flatMap((w) => (w ? [w] : [])) } },
						limit: 2
					}),
					parties: partyId
						? commercialCtx.query.parties({
								name: 'default',
								where: { id: { eq: partyId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] }),
					settlements: termsId
						? commercialCtx.query.settlements({
								name: 'default',
								where: { id: { eq: termsId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] })
				},
				{ concurrency: 'unbounded' }
			),
			(answer) => {
				const nextWh = answer.warehouses.rows.find((row) => row.id === next);
				if (next && nextWh) pickedWarehouse = { id: next, name: nextWh.name };
				const place = (w: Id<'warehouses'> | null) =>
					warehousePlace(answer.warehouses.rows.find((row) => row.id === w));
				const partyAddress = answer.parties.rows[0]?.address ?? null;
				const selfPickup = isSelfPickupTerms(answer.settlements.rows[0]?.name);
				const addressAt = (w: Id<'warehouses'> | null) =>
					defaultDeliveryAddress(direction, { warehouse: place(w), partyAddress, selfPickup });
				followAddress(form, addressAt(before), addressAt(next));
			}
		);
	}
	function pickPaymentTerms(form: FormState, field: FieldEditor, next: Id<'settlements'> | null) {
		const before = form.id<'settlements'>('payment_terms');
		field.on_change(next);
		if (next === before || form.get('direction') === 'purchasing' || mode.kind !== 'commercial')
			return;
		const commercialCtx = mode.ctx;
		const partyId = form.id<'parties'>('party');
		const warehouseId = form.id<'warehouses'>('warehouse');
		if (!partyId && !warehouseId) return;
		defaultsFrom(
			form,
			() => form.id<'settlements'>('payment_terms') === next,
			Effect.all(
				{
					settlements: commercialCtx.query.settlements({
						name: 'default',
						where: { id: { in: [before, next].flatMap((s) => (s ? [s] : [])) } },
						limit: 2
					}),
					parties: partyId
						? commercialCtx.query.parties({
								name: 'default',
								where: { id: { eq: partyId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] }),
					warehouses: warehouseId
						? commercialCtx.query.warehouses({
								name: 'row',
								where: { id: { eq: warehouseId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] })
				},
				{ concurrency: 'unbounded' }
			),
			(answer) => {
				const termsName = (s: Id<'settlements'> | null) =>
					answer.settlements.rows.find((row) => row.id === s)?.name ?? null;
				const partyAddress = answer.parties.rows[0]?.address ?? null;
				const whPlace = warehousePlace(answer.warehouses.rows[0]);
				followAddress(
					form,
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
			}
		);
	}
	function pickParty(form: FormState, field: FieldEditor, next: Id<'parties'> | null) {
		const before = form.id<'parties'>('party');
		partyPick = { key: id, id: next };
		field.on_change(next);
		if (next === before || mode.kind !== 'commercial') return;
		const commercialCtx = mode.ctx;
		form.set('contact', null);
		const takesCurrency = view.mode === 'create' && !(view.values.currency ?? preset.currency);
		if (next === null && !before) return;
		const warehouseId = form.id<'warehouses'>('warehouse');
		const termsId = form.id<'settlements'>('payment_terms');
		defaultsFrom(
			form,
			() => form.id<'parties'>('party') === next,
			Effect.all(
				{
					parties: commercialCtx.query.parties({
						name: 'default',
						where: { id: { in: [before, next].flatMap((p) => (p ? [p] : [])) } },
						limit: 2
					}),
					contacts: commercialCtx.query.contacts({
						name: 'row',
						where: { party: { in: next ? [next] : [] }, primary: { eq: true } },
						limit: 1
					}),
					warehouses: warehouseId
						? commercialCtx.query.warehouses({
								name: 'row',
								where: { id: { eq: warehouseId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] }),
					settlements: termsId
						? commercialCtx.query.settlements({
								name: 'default',
								where: { id: { eq: termsId } },
								limit: 1
							})
						: Effect.succeed({ rows: [] })
				},
				{ concurrency: 'unbounded' }
			),
			(answer) => {
				const address = (p: Id<'parties'> | null) =>
					answer.parties.rows.find((row) => row.id === p)?.address ?? null;
				if (form.get('direction') !== 'purchasing') {
					const whPlace = warehousePlace(answer.warehouses.rows[0]);
					const selfPickup = isSelfPickupTerms(answer.settlements.rows[0]?.name);
					followAddress(
						form,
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
				if (takesCurrency) {
					const currencyOf = (p: Id<'parties'> | null) =>
						answer.parties.rows.find((row) => row.id === p)?.currency;
					const currency = partyCurrency(
						{
							trade: tradeValue(form.get('trade')).kind,
							currency: form.get('currency'),
							typed: form.field_dirty('currency')
						},
						currencyOf(before),
						currencyOf(next)
					);
					if (currency !== null) form.set('currency', currency);
				}
				if (!form.get('contact') && answer.contacts.rows[0])
					form.set('contact', answer.contacts.rows[0].id);
			}
		);
	}
	/** A new order is named by the direction its page gives it. */
	const newTitle = $derived.by(() => {
		const direction =
			view.mode === 'create' ? (view.values.direction ?? preset.direction) : undefined;
		return direction === 'sales' || direction === 'purchasing'
			? ctx.t(`component.new_order_${direction}`)
			: null;
	});
	/** An order's effect on the others, for whoever reads stock: as it is committed, or as its form would leave it. */
	let written = $state.raw<OrderNow['written']>(null);
	/** What the sales order being written comes to, in tonnes. */
	let sells = $state.raw<ScaledDecimal | null>(null);
	const sellingNow = (form: FormState): SellingNow | null => {
		const owner = form.id<'sys_user'>('owner');
		return sells === null || owner === null
			? null
			: {
					order: id,
					owner,
					on: PlainDate.parse(String(form.get('ordered_on') ?? '')) ?? day.today,
					asked: sells
				};
	};
	const closedPostDeliveryEditable = $derived(
		view.mode !== 'create' &&
			!archived &&
			view.record.kingdee?.closed === true &&
			view.record.kingdee?.status !== 'void' &&
			canUpdateOrder &&
			!managerViewingOtherSo
	);
	const effectiveLock = $derived(
		closedPostDeliveryEditable
			? null
			: (orderLock ?? (managerViewingOtherSo ? 'component.manager_other_so_readonly' : null))
	);
	const locked = $derived(effectiveLock !== null && view.mode !== 'create');
	const editingOrder = $derived(view.mode === 'edit' && !locked && changeable);
	const openLines = $derived(
		(linesRead?.current?.rows ?? []).filter(
			(line) =>
				openOf({
					quantity: line.quantity,
					shipped: line.shipped_quantity,
					closed: line.line_closed
				}) !== null
		)
	);
	/** Its effect on the others is shown while it is not committed: being written, being changed, or awaiting approval. */
	const weighed = $derived.by(() => {
		if (view.mode === 'create') return true;
		if (!view.record.active) return false;
		if (editingOrder) return openLines.length > 0 || (written?.lines.length ?? 0) > 0;
		return (Boolean(view.record.$approval) || linesPending) && openLines.length > 0;
	});
	const direction = $derived(
		view.mode === 'create' ? (view.values.direction ?? preset.direction) : view.record.direction
	);
	const impact = orderImpact(ctx, () =>
		weighed
			? { order: id, direction: direction === 'purchasing' ? 'purchasing' : 'sales', written }
			: null
	);
	const minuteClock = ctx.clock('minute');
	const showLineReservations = $derived(
		view.mode !== 'create' && view.record.direction === 'sales' && view.record.active
	);
	const showCreateStock = $derived(view.mode === 'create' && direction === 'sales');
	const reservationStockRead = $derived(
		showLineReservations || showCreateStock ? stockReadFor(ctx) : null
	);
	const reservationProjected = $derived.by(() => {
		if (!showLineReservations || !reservationStockRead?.current || !id) return null;
		const lineProducts = new Set(
			reservationStockRead.current.answer.order_lines.rows
				.filter((line) => line.order?.id === id)
				.map((line) => line.product)
		);
		if (lineProducts.size === 0) return null;
		return stockProjection(reservationStockRead.current.answer, {
			today: day.today,
			only: lineProducts,
			others: reservationStockRead.current.others.rows
		});
	});
	const createProjected = $derived(
		showCreateStock && reservationStockRead?.current
			? stockProjection(reservationStockRead.current.answer, {
					today: day.today,
					others: reservationStockRead.current.others.rows
				})
			: null
	);
	const createStockFor = (warehouseId: Id<'warehouses'> | null): CreateWarehouseStock | null => {
		if (!showCreateStock || !createProjected || !reservationStockRead?.current) return null;
		if (warehouseId === null) {
			return { warehouseSelected: false, fresh: true, products: new Map() };
		}
		const key = `warehouse:${warehouseId}`;
		const warehouseRow = reservationStockRead.current.answer.warehouses.rows.find(
			(w) => w.id === warehouseId
		);
		const warehouseSource = warehouseRow?.source ?? null;
		const nowMs = Date.parse(minuteClock.now);
		let fresh = true;
		let sawStock = false;
		const products = new Map<
			Id<'products'>,
			{
				readonly available: ScaledDecimal;
				readonly reserved: ScaledDecimal;
				readonly unit: string | null;
			}
		>();
		for (const product of createProjected.products) {
			const reg = product.projection.regions.find((r) => r.regionKey === key);
			const belongsToLedger =
				warehouseSource !== null ? product.source_id === warehouseSource : reg !== undefined;
			if (!belongsToLedger) continue;
			const checked = freshAt(product, createProjected.freshness, nowMs);
			if (product.stock_as_of !== null) {
				sawStock = true;
				if (!checked.stock_fresh) fresh = false;
			}
			if (
				reg &&
				product.projection.known &&
				(cmpDecimal(reg.available, DECIMAL_ZERO) > 0 || cmpDecimal(reg.reserved, DECIMAL_ZERO) > 0)
			) {
				products.set(product.$id, {
					available: reg.available,
					reserved: reg.reserved,
					unit: product.parts.unit
				});
			}
		}
		return { warehouseSelected: true, fresh: sawStock ? fresh : false, products };
	};
	const canTransferReservation = $derived(ctx.for('manager') !== null);
	const lineReservations = $derived.by(() => {
		const map = new Map<Id<'order_lines'>, Omit<LineReservationInfo, 'stockFresh'>>();
		if (!reservationProjected || !id) return map;
		for (const product of reservationProjected.products) {
			for (const delivery of product.projection.deliveries) {
				if (delivery.line.kind !== 'order' || delivery.line.orderId !== id || !delivery.line.line)
					continue;
				const actions = reservationActions(delivery, actorId, canTransferReservation);
				const region = product.projection.regions.find(
					(r) => r.regionKey === delivery.line.regionKey
				);
				const warehouseName =
					product.regions.find((r) => r.region_key === delivery.line.regionKey)?.region ??
					ctx.t('stock.availability.no_region');
				map.set(delivery.line.line, {
					product,
					delivery,
					actions,
					reservable: reservableQty(delivery, region, day.today),
					warehouseName
				});
			}
		}
		return map;
	});
	const reservationFor = (lineId: Id<'order_lines'>): LineReservationInfo | null => {
		const info = lineReservations.get(lineId);
		if (!info || !reservationProjected) return null;
		return {
			...info,
			stockFresh: freshAt(info.product, reservationProjected.freshness, Date.parse(minuteClock.now))
				.stock_fresh
		};
	};
	let activeReservation = $state<{
		readonly product: ProjectedStock;
		readonly intent: ReservationIntent;
	} | null>(null);
	let documentPreview = $state<'quotation' | 'contract' | null>(null);
	const activeReservationProduct = $derived(
		activeReservation && reservationProjected
			? freshAt(
					activeReservation.product,
					reservationProjected.freshness,
					Date.parse(minuteClock.now)
				)
			: null
	);
	function openReservation(
		product: ProjectedStock,
		kind: ReservationKind,
		delivery: ReservationIntent['delivery']
	) {
		activeReservation = { product, intent: { kind, delivery } };
	}
	/** Always the last tab, and red while a delivery in it is short. */
	const impactTabs = $derived<RecordTab[]>(
		weighed
			? [
					{
						name: 'impact',
						icon: 'lucide:activity',
						title: ctx.t('cover.impact.tab'),
						...(impact.short > 0 ? { count: impact.short, tone: 'danger' } : {}),
						body: impactTab
					}
				]
			: []
	);
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (view.mode === 'create') return [];
		const list: RecordAction[] = [];
		const rec = view.record;
		if (
			draft &&
			commercialRec !== null &&
			!managerViewingOtherSo &&
			linkCtx !== null &&
			!rec.$approval
		) {
			const activeForm = recordController?.current ?? null;
			const mapping = orderMapping(
				setup,
				commercialRec.direction,
				commercialRec.currency,
				settlement?.active ? settlement.code : ''
			);
			const blocked = archived
				? ctx.t('component.order_archived')
				: activeForm?.dirty
					? ctx.t('component.sync_save_first')
					: rec.$approval || linesPending
						? ctx.t('component.sync_pending_approval')
						: !rec.line_count
							? ctx.t('errors.lines_required')
							: !commercialRec.payment_terms
								? ctx.t('errors.payment_terms')
								: !ledgerLoaded
									? ''
									: (disconnected ??
										(mapping.kind === 'incomplete'
											? ctx.t(orderSetupMessage(mapping.field))
											: null));
			list.push({
				key: 'sync_kingdee',
				icon: 'lucide:link',
				label: ctx.t('component.sync_kingdee'),
				group: 'actions',
				disabled: blocked !== null ? blocked || true : disabled || Boolean(activeForm?.pending),
				run: syncOrder
			});
		}
		if (commercialRec !== null && (rec.line_count ?? 0) > 0) {
			if (rec.direction === 'sales') {
				list.push({
					key: 'preview_quotation',
					icon: 'lucide:file-text',
					label: ctx.t('component.preview_quotation'),
					group: 'documents',
					disabled,
					run: () => {
						documentPreview = 'quotation';
					}
				});
			}
			list.push({
				key: 'preview_contract',
				icon: 'lucide:file-down',
				label: ctx.t('component.preview_contract'),
				group: 'documents',
				disabled,
				run: () => {
					documentPreview = 'contract';
				}
			});
		}
		if (canManageKingdeeStatus && commercialRec !== null && commercialRec.kingdee) {
			const ends = (['void', 'close'] as const).find((move) => orderAllows(commercialRec, move));
			if (ends) {
				const unavailable =
					ledger?.state !== 'connected'
						? ctx.t(!ledgerLoaded ? 'dashboard.loading' : 'component.kingdee_status_unavailable')
						: commercialRec.kingdee_action != null
							? ctx.t('component.kingdee_sending')
							: null;
				list.push({
					key: `kingdee_${ends}`,
					icon: ends === 'void' ? 'lucide:ban' : 'lucide:archive',
					label: ctx.t(`component.kingdee_${ends}`),
					group: 'danger',
					destructive: ends === 'void',
					disabled: unavailable ?? disabled,
					confirm: {
						title: ctx.t(`component.kingdee_${ends}_confirm`, { number: rec.number }),
						confirm_label: ctx.t(`component.kingdee_${ends}`),
						cancel_label: ctx.t('component.cancel'),
						destructive: true
					},
					run: () => {
						if (
							!id ||
							archived ||
							ledger?.state !== 'connected' ||
							disabled ||
							commercialRec.kingdee_action != null ||
							kingdeeActionCtx === null
						)
							return;
						save.run(
							kingdeeActionCtx.update.orders([
								{ target: { id, revision: view.record.revision }, set: { kingdee_action: ends } }
							])
						);
					}
				});
			}
		}
		return list;
	});
</script>

{#snippet salesOwner(form: FormState, field: FieldEditor)}
	{@const isSales = form.get('direction') !== 'purchasing'}
	<Picker
		{ctx}
		of="sys_user"
		id={field.id}
		value={form.id<'sys_user'>('owner')}
		where={isSales && (salesTeamIds.length > 0 || (actorId !== null && isManager))
			? {
					active: { eq: true },
					or: [
						...(salesTeamIds.length > 0 ? [{ team: { in: salesTeamIds } }] : []),
						...(actorId !== null && isManager ? [{ id: { eq: actorId } }] : [])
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
	{@const currentWh = form.id<'warehouses'>('warehouse')}
	{@const missingFromKingdee =
		view.mode !== 'create' &&
		currentWh === null &&
		(view.record.linked || view.record.kingdee !== null)}
	{#if missingFromKingdee && !field.error}
		<div
			class="flex items-center gap-1.5 rounded-control border border-tone-warning-border bg-tone-warning-bg/25 p-1"
			data-warehouse-missing-kingdee
		>
			<div class="min-w-0 flex-1">
				<Picker
					{ctx}
					of="warehouses"
					id={field.id}
					value={currentWh}
					where={{ active: { eq: true } }}
					disabled={field.disabled}
					invalid={Boolean(field.error)}
					on_change={(next) => pickWarehouse(form, field, next)}
				/>
			</div>
			<Tooltip
				text={ctx.t('component.order_warehouse_kingdee_missing')}
				side="top"
				content_class="max-w-72 whitespace-normal"
			>
				{#snippet trigger({ props })}
					<button
						{...props}
						type="button"
						aria-label={ctx.t('component.order_warehouse_kingdee_missing')}
						class="inline-flex shrink-0 cursor-help items-center justify-center rounded-sm p-1 text-warning outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<Icon name="lucide:triangle-alert" class="size-4 shrink-0" />
					</button>
				{/snippet}
			</Tooltip>
		</div>
	{:else}
		<Picker
			{ctx}
			of="warehouses"
			id={field.id}
			value={currentWh}
			where={{ active: { eq: true } }}
			disabled={field.disabled}
			invalid={Boolean(field.error)}
			on_change={(next) => pickWarehouse(form, field, next)}
		/>
	{/if}
{/snippet}
{#snippet warehouseMissingReadonly()}
	<div
		class="inline-flex w-full items-center justify-between gap-2 rounded-control border border-tone-warning-border bg-tone-warning-bg/25 px-2.5 py-1.5 text-sm text-tone-warning-text"
		data-warehouse-missing-kingdee
	>
		<span>{ctx.t('component.order_warehouse_unset')}</span>
		<Tooltip
			text={ctx.t('component.order_warehouse_kingdee_missing')}
			side="top"
			content_class="max-w-72 whitespace-normal"
		>
			{#snippet trigger({ props })}
				<button
					{...props}
					type="button"
					aria-label={ctx.t('component.order_warehouse_kingdee_missing')}
					class="inline-flex shrink-0 cursor-help items-center justify-center rounded-sm text-warning outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					<Icon name="lucide:triangle-alert" class="size-4 shrink-0" />
				</button>
			{/snippet}
		</Tooltip>
	</div>
{/snippet}
{#snippet paymentTerms(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="settlements"
		id={field.id}
		value={form.id<'settlements'>('payment_terms')}
		where={{ active: { eq: true }, archived: { eq: false } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={(next) => pickPaymentTerms(form, field, next)}
	/>
{/snippet}
{#snippet carrierPicker(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="logistics_carriers"
		id={field.id}
		value={form.id<'logistics_carriers'>('logistics_carrier')}
		where={{ active: { eq: true } }}
		inline_create={canCreateCarrier ? { field: 'name' } : undefined}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
	/>
{/snippet}
{#snippet contactPicker(form: FormState, field: FieldEditor)}
	{@const party = form.id<'parties'>('party')}
	<Picker
		{ctx}
		of="contacts"
		id={field.id}
		value={form.id<'contacts'>('contact')}
		where={party ? { party: { eq: party } } : { id: { in: [] } }}
		inline_create={party
			? { field: 'name', values: { party }, fields: ['phone', 'email'] }
			: undefined}
		disabled={field.disabled || !party}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
	/>
{/snippet}
{#snippet orderTypeField(form: FormState)}
	{@const data = tradeValue(form.get('trade'))}
	{@const kind = data.kind === 'foreign' ? 'foreign' : 'domestic'}
	{@const editable = canEditTrade(form)}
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
				disabled={form.pending}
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
			<Inline><Badge variant="outline">{ctx.t(`component.order_${kind}`)}</Badge></Inline>
		{/if}
	</FieldControl>
{/snippet}
{#snippet problems(form: FormState, book: LineBook)}
	{@const orderCurrency =
		typeof form.get('currency') === 'string' ? String(form.get('currency')) : null}
	<OrderProblems
		{ctx}
		{impact}
		selling={sellingNow(form)}
		failure={(readError ?? book.error)?.message ?? null}
		credit={form.get('direction') === 'sales'
			? orderCreditAssessment(
					partyCreditRows.find((row) => row.currency === orderCurrency) ??
						partyCreditRows[0] ??
						null,
					orderCurrency,
					draft && commercialRec !== null && commercialRec.total != null
						? String(commercialRec.total)
						: null
				)
			: null}
		releases={orderReleases}
	/>
{/snippet}
{#snippet lineFigure(form: FormState, book: LineBook, row: Row, show: LineFigure)}
	{#if show === 'posted' || show === 'open'}
		{@render stockFigure(row, show)}
	{:else if show === 'floor'}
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
{#snippet stockFigure(row: Row, show: 'posted' | 'open')}
	{@const unit = typeof row['unit'] === 'string' ? row['unit'] : null}
	{@const agreed = row['quantity'] == null ? null : String(row['quantity'])}
	{@const {
		delivered,
		remaining: left,
		complete,
		over
	} = fulfillmentLine(
		agreed,
		typeof row['shipped_quantity'] === 'string' ? row['shipped_quantity'] : null,
		unit ? deliveredMap.get(`${row.id}/${unit}`) : undefined,
		ended || row['line_closed'] === true
	)}
	{@const unitText = displayUnit(unit, ctx.locale)}
	{#if show === 'posted'}
		<span
			class={over
				? 'font-medium tabular-nums text-warning'
				: complete
					? 'font-medium tabular-nums text-success'
					: cmpDecimal(delivered, DECIMAL_ZERO) > 0
						? 'font-medium tabular-nums'
						: 'tabular-nums text-muted-foreground'}
		>
			{formatDisplayQty(formatDecimalPlain(delivered), unit)}
			{unitText}
		</span>
	{:else}
		<span
			class={cmpDecimal(left, DECIMAL_ZERO) > 0
				? 'font-medium tabular-nums'
				: 'tabular-nums text-muted-foreground'}
		>
			{formatDisplayQty(formatDecimalPlain(left), unit)}
			{unitText}
		</span>
	{/if}
{/snippet}
{#snippet batches(form: FormState, book: LineBook, locked: boolean)}
	{#snippet figure(row: Row, show: LineFigure)}
		{@render lineFigure(form, book, row, show)}
	{/snippet}
	<OrderGroupsEditor
		{ctx}
		{form}
		mode={locked ? 'view' : view.mode}
		order_id={id}
		{commercial}
		{changeable}
		can_delete_line={canDeleteLine}
		{figure}
		floors={commercial}
		stock={!draft}
		line_count={view.mode === 'create' ? 0 : (view.record.line_count ?? 0)}
		reservation_of={showLineReservations ? reservationFor : undefined}
		create_stock={showCreateStock ? createStockFor(form.id<'warehouses'>('warehouse')) : undefined}
		on_reserve={openReservation}
		on_written={(next) => (written = next)}
		on_sells={(next) => (sells = next)}
		on_latest_date={(date) => {
			latestBatchDate = date;
		}}
	/>
{/snippet}
{#snippet deliveriesTab()}{#if id}
		{@const isSalesOrder = view.mode !== 'create' && view.record.direction === 'sales'}
		<!-- what credit says of a delivery is its release's: one Kingdee would audit as it stands has none -->
		{#snippet deliveryStatus({ row }: { field: string; row: (typeof deliveries)[number] })}
			{@const matched = (orderReleasesRead?.current?.rows ?? [])
				.flatMap((rel) =>
					rel.deliveries
						.filter((d) => d.delivery === row.id)
						.map((d) => ({
							source_status: d.status,
							approval_status: rel.approval_status,
							$approval: rel.$approval
						}))
				)
				.at(0)}
			<Inline align="center" gap="xs">
				<Badge
					variant={row.status === 'void'
						? 'destructive'
						: row.status === 'draft'
							? 'warning'
							: 'outline'}
				>
					{ctx.t(`models.transactions.fields.status.${row.status}`)}
				</Badge>
				{#if matched && matched.source_status !== 'cleared' && matched.source_status !== 'withdrawn'}
					{@const stands = releaseStatus(matched)}
					<Badge
						inline
						variant={stands === 'blocked' || stands === 'bypassed'
							? 'destructive'
							: stands === 'awaiting'
								? 'warning'
								: 'success'}
					>
						{ctx.t(`models.credit_releases.fields.status.${stands}`)}
					</Badge>
				{/if}
			</Inline>
		{/snippet}
		<Table
			{ctx}
			of={deliveries}
			key="order_deliveries"
			columns={[
				{ field: 'reference', label: label(ctx, 'transactions', 'reference') },
				{ field: 'status', label: label(ctx, 'transactions', 'status'), cell: deliveryStatus },
				{
					field: 'issued_on',
					label: label(ctx, 'transactions', 'issued_on'),
					kind: ledgerDateKind
				}
			]}
			row_detail={itemsDetail}
			has_row_detail={(row) => row.items.length > 0}
			collapsible_detail
			on_open={(row) => ctx.open('transactions', row.id)}
			toolbar={{
				title: ctx.t(isSalesOrder ? 'section.order_deliveries' : 'section.order_receipts'),
				new: false
			}}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					loading={orderTransactionsRead !== null && orderTransactionsRead.current === undefined}
					title={ctx.t(
						isSalesOrder ? 'component.order_deliveries_empty' : 'component.order_receipts_empty'
					)}
					hint={disconnected !== null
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
{#snippet ledgerKind(kind: LedgerRow['rowKind'])}
	{@const side =
		view.mode !== 'create' && view.record.direction === 'purchasing' ? 'purchasing' : 'sales'}
	<Badge
		variant={kind === 'credit_note' || kind === 'refund'
			? 'warning'
			: kind === 'debit_note' || kind === 'offset'
				? 'info'
				: 'outline'}
	>
		{ctx.t(
			kind === 'invoice' || kind === 'credit_note' || kind === 'debit_note'
				? (`component.order_ledger_kind_${side}_${kind}` as const)
				: (`component.order_ledger_kind_${kind}` as const)
		)}
	</Badge>
{/snippet}
{#snippet ledgerTypeCell({ row }: { field: string; row: LedgerRow })}
	{@render ledgerKind(row.rowKind)}
{/snippet}
{#snippet ledgerRefCell({ row }: { field: string; row: LedgerRow })}
	<Stack gap="none">
		<span class="font-medium">{row.reference}</span>
		{#if (row.rowKind === 'credit_note' || row.rowKind === 'debit_note') && row.originalInvoice}
			<span class="text-xs text-muted-foreground">
				{ctx.t(
					row.rowKind === 'credit_note'
						? 'component.order_ledger_credits_ref'
						: 'component.order_ledger_debits_ref',
					{ invoice: row.originalInvoice }
				)}
			</span>
		{/if}
	</Stack>
{/snippet}
{#snippet ledgerAmountCell({ row }: { field: string; row: LedgerRow })}
	<span
		class={row.rowKind === 'credit_note' || row.amount.startsWith('-')
			? 'font-medium tabular-nums text-warning'
			: row.rowKind === 'debit_note'
				? 'font-medium tabular-nums'
				: 'tabular-nums'}
	>
		{format({ kind: 'money' }, row.amount, { locale: ctx.locale, currency: row.currency })}
	</span>
{/snippet}
{#snippet ledgerStateCell({ row }: { field: string; row: LedgerRow })}
	{#if row.rowKind === 'credit_note'}
		<Badge
			variant={row.docStatus === 'void'
				? 'destructive'
				: row.docStatus === 'draft'
					? 'warning'
					: 'success'}
		>
			{ctx.t(`models.transactions.fields.status.${row.docStatus}`)}
		</Badge>
	{:else}
		<Inline align="center" gap="xs">
			{#if (row.rowKind === 'invoice' || row.rowKind === 'debit_note') && row.docStatus !== 'issued'}
				<Badge variant={row.docStatus === 'void' ? 'destructive' : 'warning'}>
					{ctx.t(`models.transactions.fields.status.${row.docStatus}`)}
				</Badge>
			{:else}
				<Badge
					variant={row.state === 'settled'
						? 'success'
						: row.state === 'void'
							? 'destructive'
							: row.state === 'part' || row.state === 'unmatched'
								? 'warning'
								: 'outline'}
				>
					{ctx.t(`component.order_ledger_state_${row.state}`)}
				</Badge>
			{/if}
		</Inline>
	{/if}
{/snippet}
{#snippet settlementDate({ row }: { row: Settlement })}
	{format({ kind: 'date' }, row.date, { locale: ctx.locale })}
{/snippet}
{#snippet settlementKind({ row }: { row: Settlement })}
	{@render ledgerKind(row.rowKind)}
{/snippet}
{#snippet settlementDocument({ row }: { row: Settlement })}{row.reference}{/snippet}
{#snippet settlementAmount({ row }: { row: Settlement })}
	{format({ kind: 'money' }, row.amount, { locale: ctx.locale, currency: row.currency })}
{/snippet}
{#snippet itemProduct({ row }: { row: DocumentItem })}{row.product_name}{/snippet}
{#snippet itemDelivery({ row }: { row: DocumentItem })}{row.delivery ?? '—'}{/snippet}
{#snippet itemLot({ row }: { row: DocumentItem })}{row.lot_number ?? '—'}{/snippet}
{#snippet itemQuantity({ row }: { row: DocumentItem })}
	<Quantity
		{ctx}
		value={qtyToDisplay(row.quantity, row.unit)}
		unit={displayUnit(row.unit, ctx.locale)}
	/>
{/snippet}
{#snippet itemNet({ row }: { row: DocumentItem })}
	{row.net_amount == null
		? '—'
		: format({ kind: 'decimal', scale: 2 }, row.net_amount, { locale: ctx.locale })}
{/snippet}
{#snippet itemsDetail({ items }: { readonly items: DocumentItems })}
	<NestedTable columns={itemColumns(items)} rows={items} />
{/snippet}
<!-- what a document bills, then what settled it: all there is of it, so nothing opens -->
{#snippet ledgerDetail(row: LedgerRow)}
	{#if row.items.length > 0}{@render itemsDetail(row)}{/if}
	{#if row.settledBy.length > 0}
		<NestedTable columns={settlementColumns} rows={row.settledBy} />
	{/if}
{/snippet}
{#snippet billingTab()}{#if id}
		{@const summary = financialLedger?.summary}
		{@const cash = ctx.t(
			view.mode !== 'create' && view.record.direction === 'sales'
				? 'component.order_ledger_cash_sales'
				: 'component.order_ledger_cash_purchasing'
		)}
		{@const figure = (label: string, value: string) => ({
			label,
			value: format({ kind: 'money' }, value, {
				locale: ctx.locale,
				...(summary?.currency ? { currency: summary.currency } : {})
			})
		})}
		{#snippet billingSummary()}
			<ReportTotals
				rows={!summary || financialLedgerTruncated || summary.hasForeignCurrency
					? null
					: [
							{
								key: 'order',
								figures: [
									figure(ctx.t('component.order_ledger_invoiced_net'), summary.invoicedNet),
									figure(cash, summary.cashSettled),
									figure(ctx.t('component.order_ledger_open'), summary.openBalance),
									...(['creditNotes', 'debitNotes', 'offsets', 'refunds'] as const).flatMap(
										(field) =>
											BigDecimal.isZero(BigDecimal.fromStringUnsafe(summary[field]))
												? []
												: [figure(ctx.t(ledgerExtra[field]), summary[field])]
									)
								]
							}
						]}
				labels={[
					ctx.t('component.order_ledger_invoiced_net'),
					cash,
					ctx.t('component.order_ledger_open')
				]}
			/>
		{/snippet}
		<Table
			{ctx}
			of={financialLedger?.rows ?? []}
			key="order_billing_ledger"
			columns={ledgerColumns}
			row_detail={ledgerDetail}
			has_row_detail={(row) => row.items.length > 0 || row.settledBy.length > 0}
			collapsible_detail
			summary={billingSummary}
			toolbar={{
				title: ctx.t(
					view.mode !== 'create' && view.record.direction === 'purchasing'
						? 'section.order_purchase_invoices'
						: 'section.order_sales_invoices'
				),
				new: false
			}}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					loading={financialLedgerLoading}
					title={ctx.t(
						view.mode !== 'create' && view.record.direction === 'purchasing'
							? 'component.order_billing_empty_purchasing'
							: 'component.order_billing_empty_sales'
					)}
				/>
			{/snippet}
		</Table>
	{/if}{/snippet}
{#snippet impactTab()}
	{@const activeForm = recordController?.current ?? null}
	{@const orderCurrency =
		activeForm && typeof activeForm.get('currency') === 'string'
			? String(activeForm.get('currency'))
			: (commercialRec?.currency ?? null)}
	<OrderImpact
		{ctx}
		{impact}
		selling={activeForm ? sellingNow(activeForm) : null}
		credit={direction !== 'purchasing'
			? orderCreditAssessment(
					partyCreditRows.find((row) => row.currency === orderCurrency) ??
						partyCreditRows[0] ??
						null,
					orderCurrency,
					draft && commercialRec !== null && commercialRec.total != null
						? String(commercialRec.total)
						: null
				)
			: null}
	/>
{/snippet}
{#snippet filed()}{#if id && orderFilesCtx !== null}<Table
			ctx={orderFilesCtx}
			of="order_files"
			where={{ order: { eq: id } }}
			columns={['title', 'file', 'created_at']}
			toolbar={{
				new:
					orderFilesCreateCtx !== null && !archived
						? () => orderFilesCreateCtx.open('order_files', 'new', { values: { order: id } })
						: false
			}}
		/>{/if}{/snippet}
{#snippet connectionBadge()}
	{#if kingdee}
		<Tooltip text={kingdee.detail || kingdee.label}>
			{#snippet trigger({ props })}<Badge {...props} tabindex={0} variant={kingdee.variant}>
					{kingdee.label}
				</Badge>{/snippet}
		</Tooltip>
	{/if}
{/snippet}
{#snippet stateBadges()}
	{#if view.mode === 'create' && choice !== null}
		<Button
			variant="ghost"
			type="button"
			onclick={() => {
				clearedChoice = true;
				pickedChoice = null;
			}}
		>
			<Icon name="lucide:arrow-left" />
			{ctx.t('component.change_order_type')}
		</Button>
	{:else if view.mode !== 'create'}
		{#if archived}<Badge variant="outline">{ctx.t('component.order_archived')}</Badge>{/if}
	{/if}
{/snippet}
{#if view.mode === 'create' && choice === null}
	<RecordShell
		{ctx}
		of="orders"
		mode="create"
		values={{ ...preset, ...view.values }}
		{...newTitle === null ? {} : { title: newTitle, eyebrow: false }}
		create={false}
	>
		<Form {ctx} of="orders" mode="create" values={{ ...preset, ...view.values }}>
			{#snippet children(form)}
				{@const createSales = (view.values.direction ?? preset.direction) === 'sales'}
				<Stack gap="lg">
					{#if createSales}
						<Stack gap="xs">
							<p class="text-sm text-muted-foreground">{ctx.t('component.choose_order_source')}</p>
							<Grid minimum="card" gap="md">
								{#each orderSources as source (source)}
									{@const selected = pickedOrderSource === source}
									<Bound
										as="button"
										type="button"
										pad="md"
										aria-pressed={selected}
										class={selected
											? 'cursor-pointer rounded-control border border-brand bg-brand/5 text-start transition-colors active:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
											: 'cursor-pointer rounded-control border border-border bg-surface-card text-start transition-colors hover:bg-surface-hover active:bg-accent focus-visible:outline-2 focus-visible:outline-ring'}
										onclick={() => {
											pickedOrderSource = source;
										}}
									>
										<Inline as="span" align="start" gap="sm">
											<span
												class={selected
													? 'rounded-control bg-brand/15 p-2 text-brand'
													: 'rounded-control bg-surface-muted p-2 text-muted-foreground'}
											>
												<Icon
													name={source === 'customer_po'
														? 'lucide:file-up'
														: 'lucide:file-signature'}
													class="size-4"
												/>
											</span>
											<Stack as="span" gap="none">
												<span class="text-sm font-medium">
													{ctx.t(`models.orders.fields.order_source.${source}`)}
												</span>
												<span class="text-meta">
													{ctx.t(`component.order_source_${source}_hint`)}
												</span>
											</Stack>
										</Inline>
									</Bound>
								{/each}
							</Grid>
						</Stack>
					{/if}
					<Stack gap="xs">
						<p class="text-sm text-muted-foreground">{ctx.t('component.choose_order_type')}</p>
						<Grid minimum="card" gap="md">
							{#each kinds as kind (kind)}
								<Bound
									as="button"
									type="button"
									pad="lg"
									class="cursor-pointer rounded-control border border-border bg-surface-card text-start transition-colors hover:bg-surface-hover active:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
									onclick={() => {
										if (tradeValue(form.get('trade')).kind !== kind) form.set('trade', { kind });
										if (createSales) form.set('order_source', pickedOrderSource);
										clearedChoice = false;
										pickedChoice = kind;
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
				</Stack>
			{/snippet}
		</Form>
	</RecordShell>
{:else}
	<RecordShell
		{ctx}
		of="orders"
		mode={view.mode}
		{...newTitle === null ? {} : { title: newTitle, eyebrow: false }}
		{...view.mode === 'create' ? { values: creationValues } : { id: view.record.id }}
		trailing={stateBadges}
		record_actions={recordActions}
		{...kingdee ? { footer: connectionBadge } : {}}
		on_done={(o) => {
			// a new order returns its sheet to the type choice and mints a fresh id for the next order
			if (view.mode === 'create' && (o.kind === 'committed' || o.kind === 'pending_approval')) {
				clearedChoice = true;
				pickedChoice = null;
				pickedOrderSource = 'sales_contract';
				partyPick = null;
				pickedWarehouse = null;
			}
		}}
		{...locked && effectiveLock ? { lock: ctx.t(effectiveLock) } : {}}
		history={{
			fields: [
				'direction',
				'party',
				'owner',
				'warehouse',
				'linked',
				'archived',
				...(commercial ? ['total'] : []),
				'ordered_on',
				'estimated_delivery_date',
				'logistics_carrier',
				'logistics_fee',
				'other_freight',
				...(commercial
					? [
							'currency',
							'payment_method',
							'order_source',
							'customer_po_files',
							'payment_terms',
							'payment_time',
							'trade',
							'contact',
							'party_order_no',
							'delivery_address',
							'logistics_handler',
							'contract_remarks',
							'internal_memo',
							'acceptance_discount_fee',
							'estimated_fx_rate'
						]
					: [])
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
								'order_files'
							]
						: ['activities']
					).map((of) => ({ of, where: { order: { eq: id } } }))
				: []
		}}
		tabs={id
			? [
					{
						name: 'deliveries',
						icon: 'lucide:truck',
						title: ctx.t(
							view.mode !== 'create' && view.record.direction === 'purchasing'
								? 'section.order_receipts'
								: 'section.order_deliveries'
						),
						body: deliveriesTab
					},
					...(commercial
						? [
								{
									name: 'billing',
									icon: 'lucide:receipt',
									title: ctx.t(
										view.mode !== 'create' && view.record.direction === 'purchasing'
											? 'section.order_purchase_invoices'
											: 'section.order_sales_invoices'
									),
									body: billingTab
								}
							]
						: []),
					...(commercial && orderFilesCtx !== null
						? [
								{
									name: 'files',
									icon: 'lucide:paperclip',
									title: ctx.t('models.order_files.label'),
									body: filed
								}
							]
						: []),
					...impactTabs
				]
			: []}
	>
		<!-- a new order fills the sheet: its Order and Impact tabs scroll their own panel, and nothing around them scrolls -->
		<Form
			{ctx}
			of="orders"
			mode={locked ? 'view' : view.mode}
			readonly={locked}
			size={view.mode === 'create' ? 'fill' : 'content'}
			{...view.mode === 'create'
				? { values: creationValues }
				: { id: view.record.id, record: view.record }}
			derive={{
				estimated_delivery_date: {
					fn: () => latestBatchDate ?? undefined,
					enabled: (f) => f.mode !== 'view' && changeable,
					source: ctx.t('orders.derive.latest_batch')
				}
			}}
		>
			{#snippet children(form)}
				{@const isSalesOrder = form.get('direction') !== 'purchasing'}
				{@const tradeData = tradeValue(form.get('trade'))}
				{@const side = isSalesOrder ? 'sales' : 'purchasing'}
				{@const tradeEditable = canEditTrade(form)}
				{#snippet order()}
					{@const fixedDirection =
						view.mode !== 'create' || (view.values.direction ?? preset.direction) != null}
					{#if view.mode !== 'create' && view.record.kingdee?.owner_verified === false && view.record.kingdee.status !== 'void'}
						<Alert.Root variant="warning" size="sm">
							<Alert.Description>
								{ctx.t('component.kingdee_owner_review_detail', {
									employee: view.record.kingdee.employee_id ?? '—'
								})}
							</Alert.Description>
						</Alert.Root>
					{/if}
					<Section first name="order" icon="lucide:file-text" title={ctx.t('section.details')}>
						<!-- every field takes one equal column; only long text takes a row of its own, remarks last -->
						<Grid gap="md" minimum="compact">
							<!-- the page a new order is opened from fixes its direction -->
							{#if !fixedDirection}<Field {ctx} name="direction" readonly={!changeable} />{/if}
							<Field {ctx} name="party" readonly={!changeable}>
								{#snippet editor(field)}{@render party(form, field)}{/snippet}
							</Field>
							{#if commercial}
								<Field
									{ctx}
									name="contact"
									label={ctx.t(`component.order_contact_${side}`)}
									readonly={!changeable}
								>
									{#snippet editor(field)}{@render contactPicker(form, field)}{/snippet}
								</Field>
								<Field
									{ctx}
									name="party_order_no"
									label={ctx.t(`component.party_order_no_${side}`)}
									readonly={!changeable}
								/>
							{/if}
							<Field
								{ctx}
								name="owner"
								readonly={!changeable || (isSalesOrder && (isSalesPolicy || isManager))}
							>
								{#snippet editor(field)}{@render salesOwner(form, field)}{/snippet}
							</Field>
							<Field {ctx} name="ordered_on" readonly={!changeable} />
							{#if commercial}
								<Field
									{ctx}
									name="estimated_delivery_date"
									label={ctx.t(
										isSalesOrder
											? 'orders.groups.estimated_delivery_date'
											: 'orders.groups.estimated_arrival_date'
									)}
									readonly={!changeable}
								/>
								{@const warehouseMissingFromKingdee =
									view.mode !== 'create' &&
									!form.id<'warehouses'>('warehouse') &&
									(view.record.linked || view.record.kingdee !== null)}
								<Field
									{ctx}
									name="warehouse"
									readonly={!changeable}
									{...view.mode === 'create'
										? { label: ctx.t('component.order_warehouse_required') }
										: {}}
									{...warehouseMissingFromKingdee ? { view: warehouseMissingReadonly } : {}}
								>
									{#snippet editor(field)}{@render warehouse(form, field)}{/snippet}
								</Field>
								<Field
									{ctx}
									name="payment_terms"
									readonly={!changeable}
									{...view.mode === 'create'
										? { label: ctx.t('component.order_terms_required') }
										: {}}
								>
									{#snippet editor(field)}{@render paymentTerms(form, field)}{/snippet}
								</Field>
								<Field {ctx} name="currency" readonly={!changeable} />
								<Field {ctx} name="tax_inclusive" readonly={!changeable} />
								<Field {ctx} name="payment_method" readonly={!changeable} />
								<!-- a new order's type was chosen before the form, and its heading changes it -->
								{#if view.mode !== 'create'}{@render orderTypeField(form)}{/if}
								{#if tradeData.kind === 'foreign'}
									<FieldControl
										id="order-trade-shipping-terms"
										label={ctx.t('models.orders.fields.shipping_terms')}
										readonly={!changeable || !tradeEditable}
										data-field="trade-shipping_terms"
									>
										{#if changeable && tradeEditable}
											<Editor
												{ctx}
												kind={orderTrade.arms.foreign.shipping_terms}
												name="shipping_terms"
												id="order-trade-shipping-terms"
												value={tradeData['shipping_terms'] ?? null}
												on_change={(next: Value) =>
													form.set('trade', {
														kind: 'foreign',
														...(next === null ? {} : { shipping_terms: next })
													})}
												disabled={form.pending}
											/>
										{:else}
											{@const term = incoterms.find((one) => one === tradeData['shipping_terms'])}
											<Inline>
												{#if term}
													<Badge variant="outline">
														{ctx.t(`models.orders.fields.shipping_terms.${term}`)}
													</Badge>
												{:else}—{/if}
											</Inline>
										{/if}
									</FieldControl>
								{/if}
								{@const existingPoFiles = form.get('customer_po_files')}
								{#if isSalesOrder && (form.get('order_source') === 'customer_po' || (Array.isArray(existingPoFiles) && existingPoFiles.length > 0))}
									<Field {ctx} name="customer_po_files" wide />
								{/if}
							{:else}
								<Field
									{ctx}
									name="party_order_no"
									label={ctx.t(`component.party_order_no_${side}`)}
									readonly
								/>
								<Field
									{ctx}
									name="estimated_delivery_date"
									label={ctx.t(
										isSalesOrder
											? 'orders.groups.estimated_delivery_date'
											: 'orders.groups.estimated_arrival_date'
									)}
									readonly
								/>
								{@const logisticsWarehouseMissing =
									view.mode !== 'create' &&
									!form.id<'warehouses'>('warehouse') &&
									(view.record.linked || view.record.kingdee !== null)}
								<Field
									{ctx}
									name="warehouse"
									readonly
									{...logisticsWarehouseMissing ? { view: warehouseMissingReadonly } : {}}
								/>
								<Field {ctx} name="logistics_handler" readonly />
								{#if view.mode !== 'create'}{@render orderTypeField(form)}{/if}
								{#if tradeData.kind === 'foreign'}
									<FieldControl
										id="order-trade-shipping-terms-logistics"
										label={ctx.t('models.orders.fields.shipping_terms')}
										readonly
										data-field="trade-shipping_terms"
									>
										{@const term = incoterms.find((one) => one === tradeData['shipping_terms'])}
										<Inline>
											{#if term}
												<Badge variant="outline">
													{ctx.t(`models.orders.fields.shipping_terms.${term}`)}
												</Badge>
											{:else}—{/if}
										</Inline>
									</FieldControl>
								{/if}
							{/if}
						</Grid>
					</Section>
					{#if commercial}
						{@const rawSource = form.get('order_source')}
						{@const secondarySummary = [
							...(isSalesOrder && (rawSource === 'sales_contract' || rawSource === 'customer_po')
								? [ctx.t(`models.orders.fields.order_source.${rawSource}`)]
								: []),
							...(typeof form.get('payment_time') === 'string' && form.get('payment_time') !== ''
								? [
										format({ kind: 'date' }, String(form.get('payment_time')), {
											locale: ctx.locale
										})
									]
								: []),
							...(typeof form.get('delivery_address') === 'string' &&
							String(form.get('delivery_address')).trim() !== ''
								? [ctx.t('models.orders.fields.delivery_address')]
								: []),
							...(typeof form.get('contract_remarks') === 'string' &&
							String(form.get('contract_remarks')).trim() !== ''
								? [ctx.t('models.orders.fields.contract_remarks')]
								: []),
							...(typeof form.get('internal_memo') === 'string' &&
							String(form.get('internal_memo')).trim() !== ''
								? [ctx.t('models.orders.fields.internal_memo')]
								: [])
						].join(' · ')}
						<Section
							name="commercial_details"
							icon="lucide:sliders-horizontal"
							title={ctx.t('section.commercial_details')}
							default_open={false}
							{...secondarySummary ? { summary: secondarySummary } : {}}
						>
							<Grid gap="md" minimum="compact">
								<Field {ctx} name="logistics_handler" readonly={!changeable}>
									{#snippet editor(field)}{@render logisticsPicker(form, field)}{/snippet}
								</Field>
								<Field {ctx} name="payment_time" help={ctx.t('component.payment_time_help')} />
								{#if isSalesOrder}
									<Field {ctx} name="order_source" readonly={!changeable} />
								{/if}
								<Field {ctx} name="delivery_address" wide readonly={!changeable} />
								<Field {ctx} name="contract_remarks" wide />
								<Field
									{ctx}
									name="internal_memo"
									wide
									help={ctx.t('component.internal_memo_help')}
								/>
							</Grid>
						</Section>
					{/if}
					<OrderLineBook
						{ctx}
						{form}
						order={id}
						priced={commercial}
						on_logistics_handlers={(handlers) => {
							matchedLogisticsHandlers = handlers;
						}}
					>
						{#snippet children(book)}
							{#snippet linesActions()}
								{@const currentWarehouseLabel = warehouseLabelOf(form)}
								<Cluster gap="xs" align="center">
									{#if currentWarehouseLabel}
										<Badge variant="outline" class="gap-1">
											<Icon name="lucide:warehouse" class="size-3 shrink-0" />
											{currentWarehouseLabel}
										</Badge>
									{/if}
									{@render problems(form, book)}
									{#if fulfillmentSummary}
										<Badge
											variant={fulfillmentSummary.complete
												? 'success'
												: fulfillmentSummary.anyDelivered
													? 'info'
													: 'outline'}
										>
											{ctx.t('component.order_fulfilled_summary', {
												progress: fulfillmentSummary.progress
											})}
										</Badge>
									{/if}
								</Cluster>
							{/snippet}
							<Section
								name="lines"
								icon="lucide:list"
								title={ctx.t('section.lines')}
								actions={linesActions}
							>
								{@render batches(form, book, locked)}
							</Section>
						{/snippet}
					</OrderLineBook>
					{@const showDiscountFee = commercial && isSalesOrder}
					{@const showEstFx =
						commercial && !isSalesOrder && form.get('currency') !== workspaceCurrency}
					{@const chargesWarehouseLabel = warehouseLabelOf(form)}
					<Section name="charges" icon="lucide:wallet" title={ctx.t('section.charges')}>
						<Grid gap="md" minimum="compact">
							<Field {ctx} name="logistics_carrier">
								{#snippet editor(field)}{@render carrierPicker(form, field)}{/snippet}
							</Field>
							<FieldControl
								id="order-charges-warehouse"
								label={ctx.t('models.orders.fields.warehouse')}
								readonly
							>
								<span class={chargesWarehouseLabel ? 'text-sm' : 'text-sm text-muted-foreground'}>
									{chargesWarehouseLabel ?? '—'}
								</span>
							</FieldControl>
							<Field {ctx} name="logistics_fee" />
							<Field {ctx} name="other_freight" />
							{#if showDiscountFee}
								<Field {ctx} name="acceptance_discount_fee" />
							{/if}
							{#if showEstFx}
								<Field {ctx} name="estimated_fx_rate" />
							{/if}
						</Grid>
					</Section>
				{/snippet}
				{#if view.mode === 'create'}
					<Tabs
						tabs={[
							{
								name: 'order',
								icon: 'lucide:file-text',
								title: ctx.t('models.orders.singular'),
								body: order,
								keep_alive: true
							},
							...impactTabs
						]}
					/>
				{:else}{@render order()}{/if}
			{/snippet}
		</Form>
	</RecordShell>
	{#if activeReservation && activeReservationProduct}
		{#await import('../../../lib/ui/reservation-dialog.svelte') then { default: ReservationDialog }}
			<ReservationDialog
				{ctx}
				product={activeReservationProduct}
				intent={activeReservation.intent}
				on_close={() => (activeReservation = null)}
			/>
		{/await}
	{/if}
	{#if documentPreview !== null && id !== null && mode.kind === 'commercial'}
		{@const previewMode = documentPreview}
		{#await import('../../../lib/ui/order-document-dialog.svelte') then { default: OrderDocumentDialog }}
			<OrderDocumentDialog
				ctx={mode.ctx}
				orders={[id]}
				mode={previewMode}
				on_close={() => (documentPreview = null)}
			/>
		{/await}
	{/if}
{/if}
