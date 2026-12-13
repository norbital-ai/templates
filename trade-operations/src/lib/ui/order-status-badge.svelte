<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Schema } from 'effect';
	import { Badge, Tooltip, type Row } from '@norbital-ai/ui';

	let { ctx, row }: { ctx: PageContext; row: Row } = $props();

	const KingdeeMirror = Schema.Struct({
		status: Schema.Literals(['draft', 'issued', 'void']),
		closed: Schema.Boolean,
		owner_verified: Schema.optionalKey(Schema.Boolean)
	});
	const RowSync = Schema.Struct({
		kingdee: Schema.optionalKey(
			Schema.Struct({
				status: Schema.Literals(['pending', 'ok', 'failed']),
				message: Schema.optionalKey(Schema.String)
			})
		)
	});
	const decodeKingdee = Schema.decodeUnknownOption(KingdeeMirror);
	const decodeSync = Schema.decodeUnknownOption(RowSync);

	const syncState = $derived.by(() => {
		const decoded = decodeSync(row['$sync']);
		return decoded._tag === 'Some' ? decoded.value.kingdee : undefined;
	});
	const mirror = $derived(decodeKingdee(row['kingdee']));
</script>

{#if row['status'] === 'draft' && row['reviewed'] === true && !row['$approval']}
	<Badge variant="outline">{ctx.t('component.order_approved')}</Badge>
{:else if row['status'] === 'draft'}
	<Badge variant="outline">{ctx.t('models.orders.fields.status.draft')}</Badge>
{:else if syncState?.status === 'failed'}
	<Tooltip text={syncState.message?.trim() || ctx.t('component.confirmation_error')}>
		{#snippet trigger({ props })}
			<Badge {...props} tabindex={0} variant="destructive">
				{ctx.t('component.confirmation_error')}
			</Badge>
		{/snippet}
	</Tooltip>
{:else if syncState?.status === 'pending'}
	<Badge variant="warning">{ctx.t('component.kingdee_sending')}</Badge>
{:else if mirror._tag === 'Some'}
	{@const so = mirror.value}
	{@const badge = so.closed
		? { label: ctx.t('component.kingdee_status_closed'), variant: 'outline' as const }
		: so.status === 'issued' && so.owner_verified === false
			? { label: ctx.t('component.kingdee_owner_review'), variant: 'warning' as const }
			: so.status === 'issued'
				? { label: ctx.t('component.confirmation_confirmed'), variant: 'success' as const }
				: so.status === 'void'
					? { label: ctx.t('component.kingdee_status_void'), variant: 'destructive' as const }
					: { label: ctx.t('component.contract_pending'), variant: 'warning' as const }}
	<Badge variant={badge.variant}>{badge.label}</Badge>
{:else if ctx.catalog?.orders?.fields?.kingdee}
	<Badge variant="outline">{ctx.t('component.kingdee_unknown')}</Badge>
{:else}
	<Badge variant="success">{ctx.t('models.orders.fields.status.confirmed')}</Badge>
{/if}
