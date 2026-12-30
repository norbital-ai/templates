<script lang="ts">
	// Where an order of a list stands. The sheet shows the same state, with more to say about it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Option, Schema } from 'effect';
	import { Badge, Tooltip, type Row } from '@norbital-ai/ui';
	import { orderState, orderStateLook } from '../../service/order_state/+service.js';

	let { ctx, row }: { ctx: PageContext; row: Row } = $props();

	const Facts = Schema.Struct({
		linked: Schema.Boolean,
		archived: Schema.optionalKey(Schema.Boolean),
		kingdee: Schema.optionalKey(
			Schema.NullOr(
				Schema.Struct({
					status: Schema.Literals(['draft', 'issued', 'void']),
					closed: Schema.Boolean,
					owner_verified: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
				})
			)
		),
		$sync: Schema.optionalKey(
			Schema.Struct({
				kingdee: Schema.optionalKey(
					Schema.Struct({
						status: Schema.Literals(['pending', 'ok', 'failed']),
						message: Schema.optionalKey(Schema.String)
					})
				)
			})
		)
	});
	const facts = $derived(Option.getOrNull(Schema.decodeUnknownOption(Facts)(row)));
	const sync = $derived(facts?.$sync?.kingdee);
	const state = $derived(
		facts &&
			orderState({
				linked: facts.linked,
				archived: facts.archived ?? false,
				// who is not shown what Kingdee holds of an order is told that it is there
				kingdee:
					facts.kingdee !== undefined
						? facts.kingdee
							? { ...facts.kingdee, owner_verified: facts.kingdee.owner_verified ?? null }
							: null
						: { status: 'issued', closed: false, owner_verified: null },
				sync: sync?.status
			})
	);
</script>

{#if state}
	{@const look = orderStateLook[state]}
	{#if state === 'refused'}
		<Tooltip text={sync?.message?.trim() || ctx.t(look.label)}>
			{#snippet trigger({ props })}
				<Badge {...props} tabindex={0} variant={look.variant}>{ctx.t(look.label)}</Badge>
			{/snippet}
		</Tooltip>
	{:else}
		<Badge variant={look.variant}>{ctx.t(look.label)}</Badge>
	{/if}
{/if}
