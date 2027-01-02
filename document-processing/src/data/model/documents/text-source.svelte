<!--
@component
A Word, Excel or text file beside its values: its words or sheets on a plain page, the selected value's words marked.
-->
<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContextFor } from '@norbital-ai/fuselage/page';
	import { EmptyState, Spinner } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { Center } from '@norbital-ai/ui/layout';

	let {
		ctx,
		source,
		quote
	}: {
		ctx: PageContextFor<{ run: ['show_source'] }>;
		source: Id<'source_files'>;
		quote: string | null;
	} = $props();

	const DROP_ELEMENTS = new Set([
		'applet',
		'audio',
		'base',
		'button',
		'embed',
		'form',
		'frame',
		'frameset',
		'head',
		'iframe',
		'input',
		'link',
		'math',
		'meta',
		'noscript',
		'object',
		'portal',
		'script',
		'select',
		'source',
		'style',
		'svg',
		'template',
		'textarea',
		'title',
		'track',
		'video'
	]);
	const ALLOWED_ELEMENTS = new Set([
		'a',
		'abbr',
		'article',
		'aside',
		'b',
		'blockquote',
		'br',
		'caption',
		'cite',
		'code',
		'col',
		'colgroup',
		'dd',
		'del',
		'details',
		'dfn',
		'div',
		'dl',
		'dt',
		'em',
		'figcaption',
		'figure',
		'footer',
		'h1',
		'h2',
		'h3',
		'h4',
		'h5',
		'h6',
		'header',
		'hr',
		'i',
		'img',
		'ins',
		'kbd',
		'li',
		'main',
		'mark',
		'nav',
		'ol',
		'p',
		'pre',
		'q',
		'rp',
		'rt',
		'ruby',
		's',
		'samp',
		'section',
		'small',
		'span',
		'strong',
		'sub',
		'summary',
		'sup',
		'table',
		'tbody',
		'td',
		'tfoot',
		'th',
		'thead',
		'time',
		'tr',
		'u',
		'ul',
		'var',
		'wbr'
	]);
	const ALLOWED_ATTRS = new Set([
		'alt',
		'colspan',
		'dir',
		'headers',
		'height',
		'lang',
		'open',
		'reversed',
		'rowspan',
		'scope',
		'start',
		'title',
		'width'
	]);
	const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
	const SAFE_HREF = /^(?:https?:\/\/|mailto:|#)/i;

	const sanitizeHtml = (raw: string): string => {
		if (raw === '' || typeof DOMParser === 'undefined') return '';
		const doc = new DOMParser().parseFromString(raw, 'text/html');
		const cleanNode = (node: Node): Node | DocumentFragment | null => {
			if (node.nodeType === Node.TEXT_NODE) return doc.createTextNode(node.textContent ?? '');
			if (!(node instanceof Element)) return null;
			const tag = node.tagName.toLowerCase();
			if (DROP_ELEMENTS.has(tag)) return null;
			if (!ALLOWED_ELEMENTS.has(tag)) {
				const frag = doc.createDocumentFragment();
				for (const child of node.childNodes) {
					const cleaned = cleanNode(child);
					if (cleaned !== null) frag.appendChild(cleaned);
				}
				return frag;
			}
			const out = doc.createElement(tag);
			for (const attr of node.attributes) {
				const name = attr.name.toLowerCase();
				const value = attr.value.trim();
				if (ALLOWED_ATTRS.has(name)) {
					out.setAttribute(name, attr.value);
				} else if (tag === 'a' && name === 'href' && SAFE_HREF.test(value)) {
					out.setAttribute('href', value);
					out.setAttribute('rel', 'noreferrer');
					out.setAttribute('target', '_blank');
				} else if (tag === 'img' && name === 'src' && SAFE_DATA_IMAGE.test(value)) {
					out.setAttribute('src', value);
				}
			}
			for (const child of node.childNodes) {
				const cleaned = cleanNode(child);
				if (cleaned !== null) out.appendChild(cleaned);
			}
			return out;
		};
		const container = doc.createElement('div');
		for (const child of doc.body.childNodes) {
			const cleaned = cleanNode(child);
			if (cleaned !== null) container.appendChild(cleaned);
		}
		return container.innerHTML;
	};

	const shown = observe_once(() => ctx.run('show_source', { source }));
	const safeBody = $derived(sanitizeHtml(shown.current?.html ?? ''));
	/** The file runs no script: the frame is sandboxed, CSP-locked, sanitized, and only this page reaches into it. */
	const page = $derived(
		`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:light dark}body{font:14px/1.5 system-ui,sans-serif;margin:0.75rem;color:#181816;background:#fff;overflow-wrap:anywhere}table{display:block;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;border-collapse:collapse}td,th{border:1px solid #d4d4d4;padding:.35rem .5rem;text-align:left}[data-marked]{background:#fde68a;color:#181816}@media(prefers-color-scheme:dark){body{color:#f7f8f8;background:#0f1011}td,th{border-color:#2a2c30}[data-marked]{background:#854d0e;color:#fef9c3}}</style>${safeBody}`
	);

	let frame = $state<HTMLIFrameElement | null>(null);
	let loads = $state(0);
	const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
	watch([() => quote, () => loads], ([words]) => {
		const held = frame?.contentDocument;
		if (held == null) return;
		for (const one of held.querySelectorAll('[data-marked]')) one.removeAttribute('data-marked');
		if (words === null || bare(words) === '') return;
		// the innermost element that holds the words
		const found = [...held.body.querySelectorAll('*')].findLast((one) =>
			bare(one.textContent ?? '').includes(bare(words))
		);
		found?.setAttribute('data-marked', '');
		found?.scrollIntoView({ block: 'center' });
	});
</script>

{#if shown.error !== undefined}
	<EmptyState
		title={ctx.t('viewer.failed')}
		hint={shown.error.message}
		icon="alert"
		tone="danger"
		size="fill"
	/>
{:else if shown.loading}
	<Center><Spinner class="size-5" /></Center>
{:else}
	<iframe
		bind:this={frame}
		title={ctx.t('viewer.files')}
		sandbox="allow-same-origin"
		srcdoc={page}
		class="block size-full border-0 bg-card"
		onload={() => (loads += 1)}
	></iframe>
{/if}
