import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => ({
  test: {
    environment: 'node',
    include: mode === 'e2e'
      ? ['tests/e2e/**/*.test.ts']
      : ['tests/{unit,integration,contract}/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['**/*.d.ts', '**/*.test.ts', '**/*.generated.ts'],
      thresholds: {
        lines: 90,
        statements: 90,
        functions: 90,
        branches: 85,
        'src/core/permissions/**/*.ts': { lines: 100, branches: 100 },
        'src/core/tasks/**/*.ts': { lines: 100, branches: 95 },
        'src/core/cancellation/**/*.ts': { lines: 100, branches: 95 },
        'src/mcp/**/*.ts': { lines: 95, branches: 90 },
        'src/backend/**/*.ts': { lines: 95, branches: 90 },
        'src/adapters/**/*.ts': { lines: 90, branches: 85 }
      }
    }
  }
}))
