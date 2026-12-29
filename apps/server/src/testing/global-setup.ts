import { checkTestServer } from './test-database.js'

export default async function setup(): Promise<void> {
  try {
    await checkTestServer()
  } catch (error) {
    throw new Error('The test Postgres cannot be reached. Start it with "mise run db:up".', { cause: error })
  }
}
