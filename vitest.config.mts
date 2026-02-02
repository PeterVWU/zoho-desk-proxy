import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
	test: {
		poolOptions: {
			workers: {
				main: './src/index.ts',
				miniflare: {
					// Don't use service bindings in tests - we mock them
					serviceBindings: {},
				},
			},
		},
	},
});
