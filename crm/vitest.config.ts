import { defineConfig } from 'vitest/config';

export default defineConfig({
	// `fuselage test` brings svelte, the kit's resolution, `$fuselage`, the DOM conditions and the timeouts
	test: {
		// Node's own `localStorage` (empty without a file) shadows happy-dom's
		execArgv: ['--no-experimental-webstorage'],
		include: ['tests/**/*.test.ts']
	}
});
