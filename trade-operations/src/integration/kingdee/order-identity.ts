/** Imported orders keep their native UUID, scoped to the verified account set and branch. */
const guid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const imported = new RegExp(`^kingdee:(${guid}/${guid}):([^:]+):(${guid})$`, 'i');
export const importedOrderKey = (account: string, branch: string, uuid: string) =>
	`kingdee:${account.toLowerCase()}:${encodeURIComponent(branch)}:${uuid.toLowerCase()}`;
export function importedOrderIdentity(key: string): {
	readonly account: string;
	readonly branch: string;
	readonly uuid: string;
} | null {
	const match = imported.exec(key);
	if (!match) return null;
	const [, account, branch, uuid] = match;
	if (!account || !branch || !uuid) return null;
	return { account: account.toLowerCase(), branch, uuid: uuid.toLowerCase() };
}
