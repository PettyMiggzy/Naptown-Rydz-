module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src/core'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/src/core/tsconfig.json' }] },
};
