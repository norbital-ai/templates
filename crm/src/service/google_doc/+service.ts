/** A Google Docs document's link: what a document's `google_doc` holds, the viewer shows and a meeting is written into. */
const LINK = /^https:\/\/docs\.google\.com\/document\/d\/[\w-]{20,}/;

/** Where Google's editor opens the document a link names, or `null` when it is no Google Docs document link. */
export const editorOf = (link: string): string | null => {
	const document = LINK.exec(link)?.[0];
	return document === undefined ? null : `${document}/edit`;
};

/** The first write whose `google_doc` is no such link, or -1. */
export const wrongLink = (
	writes: readonly { readonly set: { readonly google_doc?: string | null | undefined } }[]
) => writes.findIndex(({ set }) => set.google_doc != null && editorOf(set.google_doc) === null);
