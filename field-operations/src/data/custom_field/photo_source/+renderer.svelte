<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import { format, type UiContext } from '@norbital-ai/ui';
	import { senderName } from '../../../service/dispatch/+service.js';

	let {
		ctx,
		view
	}: {
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
		view: CustomFieldView<'photo_source'>;
	} = $props();
	const t = (key: Parameters<PageContext['t']>[0]) => (ctx.t ? ctx.t(key) : key);
	const source = $derived(view.value);
</script>

{#if source?.kind === 'message'}
	<div class="min-w-0">
		<p class="truncate text-sm font-medium">
			{senderName(source.sender_id, []) ?? t('component.whatsapp_sender')}
		</p>
		{#if source.sent_at}
			<p class="truncate text-meta">
				{format({ kind: 'instant' }, source.sent_at, {
					...(ctx.ui.kinds.locale === undefined ? {} : { locale: ctx.ui.kinds.locale }),
					...(ctx.ui.kinds.zone === undefined ? {} : { zone: ctx.ui.kinds.zone })
				})}
			</p>
		{/if}
	</div>
{:else if source?.kind === 'workspace_upload'}
	<span class="text-sm">{t('component.workspace_upload')}</span>
{:else}
	<span class="text-sm text-muted-foreground">—</span>
{/if}
