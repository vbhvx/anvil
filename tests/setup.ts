const user = process.env.USER ?? 'postgres'
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? `postgresql://${user}@localhost:5432/build_anvil`
process.env.SESSION_PEPPER = 'test-pepper-0123456789abcdef0123456789abcdef'
process.env.ENCRYPTION_KEY = 'test-encryption-key-0123456789abcdef0123'
process.env.APP_URL = 'http://localhost:3000'
process.env.ANVIL_ROOT = process.cwd()
