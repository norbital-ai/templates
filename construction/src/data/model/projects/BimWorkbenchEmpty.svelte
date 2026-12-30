<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Badge, Button, EmptyState, Icon, RunStatus, Spinner } from '@norbital-ai/ui';
	import { Bound, Center, Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';

	let {
		ctx,
		projectBimFile,
		bimVersion,
		canUpdateProject,
		canRunAnalyze,
		bimUploading,
		isRunning,
		bimStreamNotice,
		activeRun,
		runError,
		onUploadClick,
		onStartAnalyze
	}: {
		ctx: ModelPageContext<'projects'>;
		projectBimFile: FileRef | null;
		bimVersion: string | null;
		canUpdateProject: boolean;
		canRunAnalyze: boolean;
		bimUploading: boolean;
		isRunning: boolean;
		bimStreamNotice: string | null;
		activeRun: { readonly id: string } | null;
		runError: string | null;
		onUploadClick: () => void;
		onStartAnalyze: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
</script>

<Bound size="fill" inset>
	<Center measure="reading">
		{#if !projectBimFile}
			<EmptyState
				variant="card"
				icon="file"
				title={t('component.no_ifc_model')}
				hint={t('bim_bench.empty_upload_hint')}
			>
				{#if canUpdateProject}
					<Button variant="brand" disabled={bimUploading} onclick={onUploadClick}>
						{#if bimUploading}
							<Spinner class="size-3.5" />
						{:else}
							<Icon name="lucide:upload" class="size-3.5" />
						{/if}
						{t('component.upload_ifc_model')}
					</Button>
				{/if}
			</EmptyState>
		{:else if isRunning}
			<Surface tone="card" padding="md" radius="control">
				<Stack gap="sm">
					<Inline gap="sm" align="center" aria-live="polite">
						<Spinner class="size-4 shrink-0" />
						<span class="text-label">{t('bim_workflow.step1_running_title')}</span>
					</Inline>
					{#if bimStreamNotice}
						<p class="text-xs text-muted-foreground">{bimStreamNotice}</p>
					{/if}
					{#if activeRun}
						<RunStatus {ctx} automation="analyze_bim_file" run={activeRun} />
					{/if}
				</Stack>
			</Surface>
		{:else if runError}
			<Surface tone="card" padding="md" radius="control">
				<Stack gap="md">
					<Alert.Root variant="destructive">
						<Alert.Title>{t('bim_workflow.step1_failed_title')}</Alert.Title>
						<Alert.Description>{runError}</Alert.Description>
					</Alert.Root>
					<Cluster gap="xs">
						{#if canRunAnalyze}
							<Button variant="brand" onclick={onStartAnalyze}>
								<Icon name="lucide:refresh-cw" class="size-3.5" />
								{t('bim_workflow.retry_step1')}
							</Button>
						{/if}
						{#if canUpdateProject}
							<Button variant="outline" onclick={onUploadClick}>
								<Icon name="lucide:upload" class="size-3.5" />
								{t('component.replace_ifc_model')}
							</Button>
						{/if}
					</Cluster>
				</Stack>
			</Surface>
		{:else}
			<EmptyState
				variant="card"
				icon="file"
				title={t('bim_bench.start_classify_title')}
				hint={t('bim_bench.start_classify_hint')}
			>
				<Stack gap="sm" align="center">
					<Badge variant="outline" class="font-mono text-tiny">
						<Icon name="lucide:file-box" class="size-3" />
						{projectBimFile.name}{#if bimVersion}
							· {bimVersion}{/if}
					</Badge>
					<Cluster gap="xs">
						{#if canRunAnalyze}
							<Button variant="brand" onclick={onStartAnalyze}>
								<Icon name="lucide:sparkles" class="size-3.5" />
								{t('bim_bench.start_classify_cta')}
							</Button>
						{/if}
						{#if canUpdateProject}
							<Button variant="outline" onclick={onUploadClick}>
								<Icon name="lucide:upload" class="size-3.5" />
								{t('component.replace_ifc_model')}
							</Button>
						{/if}
					</Cluster>
				</Stack>
			</EmptyState>
		{/if}
	</Center>
</Bound>
