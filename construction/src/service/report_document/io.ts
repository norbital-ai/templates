import type { FileRef } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import * as Base64 from 'effect/encoding/Base64';
import {
	applyFallbackArtwork,
	buildProjectReportDocument,
	isValidPngArtwork,
	renderReportLayout,
	type BuiltReportDocument,
	type ProjectReportAnswer,
	type ProjectReportCatalog,
	type ReportKind,
	type ReportLocale
} from './+service.ts';

export class ReportUnavailable extends Schema.TaggedError<ReportUnavailable>()(
	'ReportUnavailable',
	{
		message: Schema.String
	}
) {}

export const buildProjectReport = Effect.fnUntraced(function* (
	answer: ProjectReportAnswer,
	catalog: ProjectReportCatalog,
	kind: ReportKind,
	locale: ReportLocale,
	generatedOn: string
) {
	const built = buildProjectReportDocument(answer, catalog, kind, locale, generatedOn);
	if (!built.ok) return yield* new ReportUnavailable({ message: built.message });
	return built.document;
});

function imageUri(png: Uint8Array) {
	if (!isValidPngArtwork(png)) {
		return Effect.fail(new ReportUnavailable({ message: 'errors.report_artwork_png' }));
	}
	return Effect.succeed(`data:image/png;base64,${Base64.encode(png)}`);
}

function decodeUtf8Layout(bytes: Uint8Array) {
	return Effect.try({
		try: () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
		catch: (error) =>
			new ReportUnavailable({
				message: error instanceof Error ? error.message : 'errors.report_layout_unavailable'
			})
	});
}

export function reportConvertSource<E>(
	document: BuiltReportDocument,
	includeStamp: boolean,
	read: (file: FileRef, max: '512KiB' | '3MiB') => Effect.Effect<Uint8Array, E>
) {
	return Effect.gen(function* () {
		const letterhead = document.letterhead
			? yield* imageUri(yield* read(document.letterhead, '512KiB'))
			: '';
		const stamp =
			includeStamp && document.stamp ? yield* imageUri(yield* read(document.stamp, '512KiB')) : '';

		if (document.print_layout) {
			const bytes = yield* read(document.print_layout, '3MiB');
			const layout = yield* decodeUtf8Layout(bytes);
			const rendered = renderReportLayout(
				layout,
				{ ...document.fields, letterhead, stamp },
				document.sections
			);
			if (!rendered.ok) return yield* new ReportUnavailable({ message: rendered.error });
			return { layout_html: rendered.html };
		}

		return { html: applyFallbackArtwork(document.fallback_html, letterhead, stamp) };
	});
}
