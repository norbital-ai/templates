/** A code less what never decides a match: case, spaces and punctuation. */
const token = (code: string) =>
	code
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');

/** The one of `codes` a cell names, however it is typed; the cell's own text where none does, for its reader to refuse. */
export const codeNamed = (codes: readonly string[], typed: string): string =>
	codes.find((code) => token(code) === token(typed)) ?? typed;
