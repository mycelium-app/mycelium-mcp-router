import { type Person, ServiceError } from './service.js'

const MOST_PEOPLE = 10

export function bestMatches(people: Person[], query: string): Person[] {
  const entered = query.toLowerCase()
  const unique = [...new Map(people.toReversed().map((person) => [person.id, person])).values()].toReversed()
  const isExact = (person: Person) => person.id === query || person.username.toLowerCase() === entered

  return [...unique.filter(isExact), ...unique.filter((person) => !isExact(person))].slice(0, MOST_PEOPLE)
}

export async function fromEverySource(searches: (() => Promise<Person[]>)[]): Promise<Person[]> {
  const found: Person[] = []
  const failures: ServiceError[] = []

  for (const search of searches) {
    try {
      found.push(...(await search()))
    } catch (error) {
      if (!(error instanceof ServiceError)) {
        throw error
      }

      failures.push(error)
    }
  }

  if (failures[0] && failures.length === searches.length) {
    throw failures[0]
  }

  return found
}
