import { defineConfig } from 'jest'

export default defineConfig({
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  coverageThreshold: {
    global: {
      branches: 95,
      functions: 95,
      lines: 95,
      statements: 95
    }
  },
  testMatch: ['**/*.spec.ts', '**/*.test.ts', '**/*.spec.tsx', '**/*.test.tsx'],
  testPathIgnorePatterns: ['/node_modules/', '/fumadocs/'],
  transform: {
    '^.+\\.(t|j)sx?$': ['@oxsun/jest', { sourcemap: false }]
  },
  moduleNameMapper: {
    '^#/(.+)$': '<rootDir>/src/$1',
    '^@/(.+)$': '<rootDir>/src/$1'
  }
})
