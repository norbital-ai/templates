/** Where the release serves the workspace's `assets/`, under its workspace base. */
export const ASSET_BASE = `${typeof document === 'undefined' ? '' : (document.querySelector('meta[name="fuselage-base"]')?.getAttribute('content') ?? '')}/assets`;
