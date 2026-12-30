<script lang="ts" module>
	import type { ReservationKind } from '../cover.js';
	import type { Delivery } from '../../service/projection/+service.js';

	/** What is done with reserved goods, and the delivery it starts from. */
	export type ReservationIntent = {
		readonly kind: ReservationKind;
		readonly delivery: Delivery;
	};
</script>

<script lang="ts">
	// Reserve, Release, and Manager-only Transfer (Give) for one delivery of one product, each with live Impact preview.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, Combobox, Dialog, FieldControl, format, use_act } from '@norbital-ai/ui';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		DECIMAL_ZERO,
		addDecimal,
		cmpDecimal,
		negDecimal,
		parseDecimal,
		parseDecimalUnsafe,
		subDecimal,
		type ScaledDecimal
	} from '@norbital-ai/fuselage/pure';
	import {
		answerText,
		lineName,
		reservableQty,
		reserve,
		shownText,
		shownUnit,
		type StockViewerCtx
	} from '../cover.js';
	import { impact, project, type OpenLine } from '../../service/projection/+service.js';
	import type { ProductStock } from '../../service/stock_availability/+service.js';
	import { formatQty, toBaseQty } from '../../service/quantities/+service.js';
	import UnitQuantityInput from './unit-quantity-input.svelte';

	let {
		ctx,
		product,
		intent,
		on_close
	}: {
		ctx: StockViewerCtx;
		product: ProductStock;
		intent: ReservationIntent;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const act = use_act(ctx);
	const giveCtx = $derived(ctx.for('manager'));
	const reserveCtx = $derived(
		ctx.with({ query: { order_lines: 'schedule' }, update: { order_lines: ['reserved'] } })
	);
	const { kind, delivery } = $derived(intent);
	const unit = $derived(product.parts.unit);
	const region = $derived(
		product.projection.regions.find((count) => count.regionKey === delivery.line.regionKey)
	);
	const dated = (line: Delivery['line']) =>
		line.date ? format({ kind: 'date' }, line.date, { locale: ctx.locale }) : '';
	const named = (other: Delivery) =>
		[lineName(ctx, other.line), dated(other.line)].filter(Boolean).join(' · ');
	const lineOf = ({ line }: Delivery) => (line.kind === 'order' ? line.line : null);

	/**
	 * For Manager Transfer (`give`), fetch all eligible active sales deliveries in the same product and warehouse
	 * via `give_targets` so the manager can transfer reserved stock to an urgent sales order.
	 */
	const fromLineId = $derived(kind === 'give' ? lineOf(delivery) : null);
	const giveTargets = observe_once(() =>
		fromLineId === null || giveCtx === null
			? null
			: giveCtx.run('give_targets', { from_line: fromLineId })
	);
	type GiveTarget = NonNullable<typeof giveTargets.current>['targets'][number];
	type GiveState =
		| { readonly kind: 'loading' }
		| { readonly kind: 'error'; readonly message: string }
		| { readonly kind: 'ready'; readonly targets: readonly GiveTarget[] };
	const giveState: GiveState = $derived.by(() => {
		if (giveTargets.error) return { kind: 'error', message: giveTargets.error.message };
		if (giveTargets.current) return { kind: 'ready', targets: giveTargets.current.targets };
		return { kind: 'loading' };
	});
	const targetLabel = (target: GiveTarget) => {
		const ref = [target.order_number, target.batch_label].filter(Boolean).join(' ');
		const on = format({ kind: 'date' }, target.date, { locale: ctx.locale });
		return [ref, on, target.owner_name].filter(Boolean).join(' · ');
	};

	let picked = $state<string | null>(null);
	const giveTarget = $derived(
		giveState.kind === 'ready'
			? (giveState.targets.find((candidate) => candidate.line === picked) ??
					giveState.targets[0] ??
					null)
			: null
	);
	const least = (a: ScaledDecimal, b: ScaledDecimal) => (cmpDecimal(a, b) < 0 ? a : b);
	const reservable = $derived(reservableQty(delivery, region, day.today));
	const otherDue = $derived.by(() => {
		if (!region) return DECIMAL_ZERO;
		const diff = delivery.day === day.today ? subDecimal(region.due, delivery.rest) : region.due;
		return cmpDecimal(diff, DECIMAL_ZERO) > 0 ? diff : DECIMAL_ZERO;
	});
	const giveRest = $derived(
		giveTarget && unit ? toBaseQty(giveTarget.rest, giveTarget.unit, unit) : null
	);
	/** The most this can be: what is Available, what is reserved, or what the recipient delivery still wants. */
	const most = $derived(
		kind === 'reserve'
			? least(delivery.rest, reservable)
			: kind === 'release'
				? delivery.reserved
				: giveRest
					? least(delivery.reserved, giveRest)
					: DECIMAL_ZERO
	);
	const regionName = $derived(
		product.regions.find(({ region_key }) => region_key === delivery.line.regionKey)?.region ??
			ctx.t('stock.availability.no_region')
	);
	/** Why nothing can be sent at all, in place of the form. */
	const blocked = $derived.by(() => {
		if (kind === 'reserve') {
			if (!product.projection.known) return ctx.t('errors.reserve_unknown');
			if (!product.stock_fresh) return ctx.t('errors.reserve_stale');
		}
		if (kind === 'give') {
			if (giveState.kind === 'error') return giveState.message;
			if (giveState.kind === 'ready' && !giveTarget) return ctx.t('cover.dialog.give_nobody');
			return null;
		}
		if (kind === 'reserve' && region && cmpDecimal(most, DECIMAL_ZERO) <= 0) {
			const values = {
				region: regionName,
				stock: shownText(ctx, region.stock, unit) ?? '',
				reserved: shownText(ctx, region.reserved, unit) ?? '',
				due: shownText(ctx, otherDue, unit) ?? '',
				unit: shownUnit(ctx, unit)
			};
			return cmpDecimal(otherDue, DECIMAL_ZERO) > 0
				? ctx.t('cover.dialog.reserve_none', values)
				: ctx.t('cover.dialog.reserve_none_plain', values);
		}
		return null;
	});
	const loadingGive = $derived(kind === 'give' && giveState.kind === 'loading');
	let typed = $state<string | null | undefined>(undefined);
	const amount = $derived.by(() => {
		if (typed === undefined) return most;
		if (typed === null || typed.trim() === '') return DECIMAL_ZERO;
		return parseDecimal(typed.trim()) ?? DECIMAL_ZERO;
	});
	const amountError = $derived.by((): string | undefined => {
		if (loadingGive || unit === null) return undefined;
		if (cmpDecimal(amount, DECIMAL_ZERO) <= 0) return ctx.t('errors.give_positive');
		if (cmpDecimal(amount, most) <= 0) return undefined;
		const u = shownUnit(ctx, unit);
		if (kind === 'reserve') {
			if (cmpDecimal(amount, delivery.rest) > 0) {
				return ctx.t('cover.dialog.exceeds_line', {
					rest: shownText(ctx, delivery.rest, unit) ?? '',
					unit: u
				});
			}
			return ctx.t('cover.dialog.exceeds_available', {
				region: regionName,
				available: shownText(ctx, reservable, unit) ?? '',
				unit: u
			});
		}
		if (kind === 'release') {
			return ctx.t('cover.dialog.exceeds_reserved', {
				reserved: shownText(ctx, delivery.reserved, unit) ?? '',
				unit: u
			});
		}
		return ctx.t('cover.dialog.exceeds_max', {
			most: shownText(ctx, most, unit) ?? '',
			unit: u
		});
	});
	const valid = $derived(
		!loadingGive &&
			cmpDecimal(amount, DECIMAL_ZERO) > 0 &&
			cmpDecimal(amount, most) <= 0 &&
			unit !== null
	);
	/** The change to one line (Reserve or Release), in the stock's unit. */
	const changes = $derived.by(() => {
		const own = lineOf(delivery);
		if (own === null) return [];
		if (kind === 'reserve') return [{ line: own, by: amount }];
		if (kind === 'release') return [{ line: own, by: negDecimal(amount) }];
		return [];
	});
	/** What this would do: the source delivery as it leaves it, and the others it makes short, or short by more. */
	const effect = $derived.by(() => {
		if (!valid || !unit || !product.projection.known) return null;
		const basis = {
			today: day.today,
			stock: product.parts.stock,
			unit
		};
		const isSelf = ({ line }: Delivery) => line.lineId === delivery.line.lineId;
		if (kind === 'give') {
			if (fromLineId === null || !giveTarget) return null;
			const hasDirectTarget = product.parts.lines.some(
				(line) => line.kind === 'order' && line.line === giveTarget.line
			);
			const matchesOther = (line: OpenLine, strict: boolean) =>
				line.kind === 'others' &&
				line.direction === 'sales' &&
				line.regionKey === delivery.line.regionKey &&
				line.date === giveTarget.date &&
				line.unit === giveTarget.unit &&
				(!strict ||
					((line.orderedOn ?? '') === giveTarget.ordered_on &&
						line.createdAt === giveTarget.created_at));
			const exactIndex = hasDirectTarget
				? -1
				: product.parts.lines.findIndex((line) => matchesOther(line, true));
			const targetOtherIndex =
				hasDirectTarget || exactIndex >= 0
					? exactIndex
					: product.parts.lines.findIndex((line) => matchesOther(line, false));
			const lines = product.parts.lines.map((line, index) => {
				if (line.kind === 'order' && line.line === fromLineId) {
					const drop = toBaseQty(negDecimal(amount), unit, line.unit);
					return drop
						? {
								...line,
								reserved: formatQty(addDecimal(parseDecimalUnsafe(line.reserved), drop), 6)
							}
						: line;
				}
				if (
					(hasDirectTarget && line.kind === 'order' && line.line === giveTarget.line) ||
					(!hasDirectTarget && index === targetOtherIndex)
				) {
					const add = toBaseQty(amount, unit, line.unit);
					return add
						? {
								...line,
								reserved: formatQty(addDecimal(parseDecimalUnsafe(line.reserved), add), 6)
							}
						: line;
				}
				return line;
			});
			const becomes = project({ ...basis, lines });
			return {
				own: becomes.deliveries.find(isSelf) ?? null,
				hit: impact(project({ ...basis, lines: product.parts.lines }), becomes).filter(
					({ worse, becomes: after }) => worse && !isSelf(after)
				)
			};
		}
		if (changes.length === 0) return null;
		const lines = product.parts.lines.map((line) => {
			const change = line.kind === 'order' && changes.find((one) => one.line === line.line);
			const by = change && toBaseQty(change.by, unit, line.unit);
			return by
				? {
						...line,
						reserved: formatQty(addDecimal(parseDecimalUnsafe(line.reserved), by), 6)
					}
				: line;
		});
		const becomes = project({ ...basis, lines });
		return {
			own: kind === 'reserve' ? null : (becomes.deliveries.find(isSelf) ?? null),
			hit: impact(project({ ...basis, lines: product.parts.lines }), becomes).filter(
				({ worse, becomes: after }) => worse && !isSelf(after)
			)
		};
	});

	function send() {
		if (!valid || unit === null) return;
		if (kind === 'give') {
			if (fromLineId === null || !giveTarget || giveCtx === null) return;
			act.run(
				giveCtx.run('give_reserved', {
					from_line: fromLineId,
					to_line: giveTarget.line,
					amount: formatQty(amount, 6),
					unit
				}),
				{ saved: ctx.t('cover.dialog.given'), then: on_close }
			);
			return;
		}
		if (reserveCtx === null) return;
		act.run(reserve(reserveCtx, changes, unit), { then: on_close });
	}
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Dialog.Content class="max-h-[85dvh] max-w-lg overflow-y-auto">
		<Dialog.Title>{ctx.t(`cover.dialog.${kind}_title`)}</Dialog.Title>
		<Dialog.Description>
			{product.product} · {named(delivery)}
		</Dialog.Description>
		<Stack gap="md">
			{#if blocked}
				<Alert.Root variant="warning" size="sm">
					<Alert.Description>{blocked}</Alert.Description>
				</Alert.Root>
			{:else if loadingGive}
				<Alert.Root variant="info" size="sm">
					<Alert.Description>{ctx.t('cover.dialog.give_loading')}</Alert.Description>
				</Alert.Root>
			{:else}
				{#if kind === 'give' && giveState.kind === 'ready'}
					<FieldControl id="reservation-other" label={ctx.t('cover.dialog.give_other')}>
						<Combobox
							id="reservation-other"
							value={giveTarget?.line ?? null}
							options={giveState.targets.map((candidate) => ({
								value: candidate.line,
								label: targetLabel(candidate)
							}))}
							on_change={(next) => {
								picked = next;
								typed = undefined;
							}}
						/>
					</FieldControl>
				{/if}
				{#if unit !== null}
					<Surface tone="subtle" padding="sm" radius="control">
						<Stack gap="xs" class="text-xs tabular-nums">
							<Inline justify="between" gap="sm">
								<span class="text-muted-foreground">{ctx.t('cover.dialog.line_reserved')}</span>
								<span class="font-medium text-foreground">
									{shownText(ctx, delivery.reserved, unit) ?? '0'} / {shownText(
										ctx,
										delivery.open,
										unit
									) ?? '0'}
									{shownUnit(ctx, unit)}
								</span>
							</Inline>
							{#if kind === 'reserve' && region}
								<Inline justify="between" gap="sm">
									<span class="text-muted-foreground">
										{ctx.t('cover.dialog.region_available', { region: regionName })}
									</span>
									<span class="font-medium text-foreground">
										{shownText(ctx, reservable, unit) ?? '0'}
										{shownUnit(ctx, unit)}
									</span>
								</Inline>
							{/if}
						</Stack>
					</Surface>
				{/if}
				<FieldControl
					id="reservation-amount"
					label={ctx.t('cover.dialog.amount', {
						most: shownText(ctx, most, unit) ?? '',
						unit: shownUnit(ctx, unit)
					})}
					help={ctx.t(`cover.dialog.${kind}_most`)}
					{...amountError !== undefined ? { error: amountError } : {}}
				>
					<UnitQuantityInput
						{ctx}
						id="reservation-amount"
						value={typed === undefined ? formatQty(most) : typed}
						{unit}
						invalid={!valid}
						on_change={(next) =>
							(typed = next === null || next === undefined ? null : String(next))}
					/>
				</FieldControl>
				{#if effect}
					<Alert.Root
						variant={effect.hit.length > 0 || effect.own?.answer.kind === 'short'
							? 'warning'
							: 'info'}
						size="sm"
					>
						<Alert.Description>
							{#if effect.own}
								{ctx.t('cover.dialog.own_after', {
									answer: answerText(ctx, effect.own.answer, unit)
								})}<br />
							{/if}
							{#if effect.hit.length === 0}
								{ctx.t('cover.impact.nobody')}
							{:else}
								<Stack gap="xs">
									<div>{ctx.t('cover.impact.makes_short', { count: effect.hit.length })}</div>
									<ul class="flex max-h-48 flex-col gap-0.5 overflow-y-auto tabular-nums">
										{#each effect.hit as { becomes } (becomes.line.lineId)}
											<li>{named(becomes)} · {answerText(ctx, becomes.answer, unit)}</li>
										{/each}
									</ul>
								</Stack>
							{/if}
						</Alert.Description>
					</Alert.Root>
				{/if}
			{/if}
		</Stack>
		<Dialog.Footer>
			<Button variant="outline" onclick={on_close}>{ctx.t('cover.dialog.cancel')}</Button>
			<Button
				variant="brand"
				disabled={blocked !== null || loadingGive || !valid || act.pending}
				onclick={send}
			>
				{ctx.t(`cover.dialog.${kind}_send`)}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
