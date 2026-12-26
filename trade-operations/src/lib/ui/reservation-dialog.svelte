<script lang="ts" module>
	import type { ReservationKind } from '../cover.js';
	import type { Delivery } from '../projection.js';

	/** What is done with reserved goods, and the delivery it starts from. */
	export type ReservationIntent = {
		/**
		 * `ask` starts from goods someone else has reserved, and asks whoever has reserved them in that region; the others
		 * from a delivery of one's own.
		 */
		readonly kind: ReservationKind;
		readonly delivery: Delivery;
	};
</script>

<script lang="ts">
	// Reserve, Release, Give and Ask for one delivery of one product, each with what it does to the other deliveries
	// before it is sent.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, Combobox, Dialog, FieldControl, format, use_act } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal } from 'effect';
	import {
		answerText,
		isOwn,
		lineName,
		reserve,
		shownText,
		shownUnit,
		wantsFrom
	} from '../cover.js';
	import { impact, project, type OrderLine } from '../projection.js';
	import type { ProductStock } from '../stock-availability.js';
	import { formatQty, toBaseQty } from '../quantities.js';
	import UnitQuantityInput from './unit-quantity-input.svelte';

	let {
		ctx,
		product,
		intent,
		on_close
	}: {
		ctx: PageContext;
		product: ProductStock;
		intent: ReservationIntent;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const act = use_act(ctx);
	const ZERO = BigDecimal.fromBigInt(0n);
	const { kind, delivery } = $derived(intent);
	const unit = $derived(product.parts.unit);
	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);
	const region = $derived(
		product.projection.regions.find((count) => count.regionKey === delivery.line.regionKey)
	);
	const dated = (line: Delivery['line']) =>
		line.date ? format({ kind: 'date' }, line.date, { locale: ctx.locale }) : '';
	const named = (other: Delivery) =>
		[lineName(ctx, other.line), dated(other.line)].filter(Boolean).join(' · ');
	const ownerOf = ({ line }: Delivery) => (line.kind === 'order' ? line.ownerName : null);

	/**
	 * A Give goes to a delivery of the same region that still wants goods, of an order the giver may read; an Ask is for
	 * one of one's own.
	 */
	const others = $derived(
		kind === 'give' || kind === 'ask'
			? product.projection.deliveries.filter(
					(other) =>
						other.line.lineId !== delivery.line.lineId &&
						wantsFrom(other, delivery.line.regionKey) &&
						(kind === 'give' || isOwn(other, actorId))
				)
			: []
	);
	/** What others have reserved in the region: what an Ask can be answered from. */
	const theirs = $derived(
		BigDecimal.sumAll(
			product.projection.deliveries.flatMap((one) =>
				one.line.regionKey === delivery.line.regionKey && !isOwn(one, actorId) ? [one.reserved] : []
			)
		)
	);
	let picked = $state<string | null>(null);
	const other = $derived(
		others.find((candidate) => candidate.line.lineId === picked) ?? others[0] ?? null
	);
	const least = (a: BigDecimal.BigDecimal, b: BigDecimal.BigDecimal) =>
		BigDecimal.isLessThan(a, b) ? a : b;
	/**
	 * What its own region can still give it. A delivery due today is itself among what is due there, so while Available is
	 * not negative its own unreserved quantity is not held against it (reserving moves it from due to reserved). Once
	 * Available is negative, reserving anything still leaves Available negative and is refused.
	 */
	const reservable = $derived.by(() => {
		if (!region || BigDecimal.isNegative(region.available)) return ZERO;
		return delivery.day === day.today
			? BigDecimal.sum(region.available, delivery.rest)
			: region.available;
	});
	/** The most this can be: what is Available, what is reserved, or what the other delivery still wants. */
	const most = $derived(
		kind === 'reserve'
			? least(delivery.rest, reservable)
			: kind === 'release'
				? delivery.reserved
				: other
					? least(kind === 'ask' ? theirs : delivery.reserved, other.rest)
					: ZERO
	);
	/** Why nothing can be sent at all, in place of the form. */
	const blocked = $derived.by(() => {
		if (kind === 'reserve' || kind === 'give') {
			if (!product.projection.known) return ctx.t('errors.reserve_unknown');
			if (!product.stock_fresh) return ctx.t('errors.reserve_stale');
		}
		if ((kind === 'give' || kind === 'ask') && !other) return ctx.t(`cover.dialog.${kind}_nobody`);
		return kind === 'reserve' && region && !BigDecimal.isPositive(most)
			? ctx.t('cover.dialog.reserve_none', {
					stock: shownText(ctx, region.stock, unit) ?? '',
					reserved: shownText(ctx, region.reserved, unit) ?? '',
					due: shownText(ctx, region.due, unit) ?? '',
					unit: shownUnit(ctx, unit)
				})
			: null;
	});
	let typed = $state<string | null | undefined>(undefined);
	const amount = $derived.by(() => {
		if (typed === undefined) return most;
		if (typed === null || typed.trim() === '') return ZERO;
		return BigDecimal.fromStringUnsafe(typed);
	});
	const valid = $derived(
		BigDecimal.isPositive(amount) && !BigDecimal.isGreaterThan(amount, most) && unit !== null
	);
	const lineOf = ({ line }: Delivery) => (line.kind === 'order' ? line.line : null);
	/** The change to each line, in the stock's unit. */
	const changes = $derived.by(() => {
		const own = lineOf(delivery);
		const to = other ? lineOf(other) : null;
		if (own === null) return [];
		if (kind === 'reserve') return [{ line: own, by: amount }];
		if (kind === 'release') return [{ line: own, by: BigDecimal.negate(amount) }];
		return kind === 'give' && to !== null
			? [
					{ line: own, by: BigDecimal.negate(amount) },
					{ line: to, by: amount }
				]
			: [];
	});
	/** What this would do: the giver's own delivery as it leaves it, and the others it makes short, or short by more. */
	const effect = $derived.by(() => {
		if (!valid || changes.length === 0) return null;
		const lines = product.parts.lines.map((line) => {
			const change = line.kind === 'order' && changes.find((one) => one.line === line.line);
			const by = change && toBaseQty(change.by, unit, line.unit);
			return by
				? {
						...line,
						reserved: formatQty(BigDecimal.sum(BigDecimal.fromStringUnsafe(line.reserved), by), 6)
					}
				: line;
		});
		const basis = {
			today: day.today,
			stock: product.parts.stock,
			unit
		};
		const becomes = project({ ...basis, lines });
		const isOwn = ({ line }: Delivery) => line.lineId === delivery.line.lineId;
		return {
			own: kind === 'reserve' ? null : (becomes.deliveries.find(isOwn) ?? null),
			hit: impact(project({ ...basis, lines: product.parts.lines }), becomes).filter(
				({ worse, becomes: after }) => worse && !isOwn(after)
			)
		};
	});

	function send() {
		if (!valid) return;
		if (kind === 'ask') {
			const region = delivery.line.regionKey;
			const mine: OrderLine | null = other?.line.kind === 'order' ? other.line : null;
			if (!mine || region === null) return;
			act.run(
				ctx.run('ask_for_goods', {
					region,
					for_order: mine.orderNumber,
					product: product.$id,
					quantity: `${shownText(ctx, amount, unit) ?? ''} ${shownUnit(ctx, unit)}`
				}),
				{ saved: ctx.t('cover.dialog.asked'), then: on_close }
			);
			return;
		}
		act.run(reserve(ctx, changes, unit), { then: on_close });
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
		<!-- an Ask goes to whoever has goods reserved in the region, so it names the region -->
		<Dialog.Description>
			{product.product} · {kind === 'ask'
				? (product.regions.find(({ region_key }) => region_key === delivery.line.regionKey)
						?.region ?? '')
				: named(delivery)}
		</Dialog.Description>
		<Stack gap="md">
			{#if blocked}
				<Alert.Root variant="warning" size="sm">
					<Alert.Description>{blocked}</Alert.Description>
				</Alert.Root>
			{:else}
				{#if kind === 'give' || kind === 'ask'}
					<FieldControl id="reservation-other" label={ctx.t(`cover.dialog.${kind}_other`)}>
						<Combobox
							id="reservation-other"
							value={other?.line.lineId ?? null}
							options={others.map((candidate) => ({
								value: candidate.line.lineId,
								label: [named(candidate), ownerOf(candidate)].filter(Boolean).join(' · ')
							}))}
							on_change={(next) => {
								picked = next;
								typed = undefined;
							}}
						/>
					</FieldControl>
				{/if}
				<FieldControl
					id="reservation-amount"
					label={ctx.t('cover.dialog.amount', {
						most: shownText(ctx, most, unit) ?? '',
						unit: shownUnit(ctx, unit)
					})}
					help={ctx.t(`cover.dialog.${kind}_most`)}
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
			<Button variant="brand" disabled={blocked !== null || !valid || act.pending} onclick={send}>
				{ctx.t(`cover.dialog.${kind}_send`)}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
