import { defineConfig } from 'vitest/config';

// `fuselage test` brings svelte, the kit's resolution, `$fuselage`, the DOM conditions and the timeouts.
export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		// Node's own `localStorage` (undefined without a file) shadows the DOM environment's in the sweep
		execArgv: ['--no-experimental-webstorage']
	}
});
