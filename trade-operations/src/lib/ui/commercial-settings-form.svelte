<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Form, RecordShell, type FormProps } from '@norbital-ai/ui';
	let {
		fields,
		ctx
	}: { fields: NonNullable<FormProps<'commercial_settings'>['fields']>; ctx: PageContext } =
		$props();
	const settings = ctx.query({
		commercial_settings: { where: { code: { eq: 'default' } }, limit: 1 }
	});
	const row = $derived(settings.current?.commercial_settings.rows[0]);
</script>

{#if row}
	<RecordShell {ctx} of="commercial_settings" id={row.id}
		><Form
			{ctx}
			of="commercial_settings"
			mode="update"
			id={row.id}
			record={row}
			{fields}
		/></RecordShell
	>
{:else if settings.error}
	<p role="alert" class="text-sm text-destructive">{settings.error.message}</p>
{:else if settings.loading}
	<p role="status" class="text-sm text-muted-foreground">{ctx.t('component.settings_loading')}</p>
{/if}
