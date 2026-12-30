export type FieldKind = 'text' | 'secret' | 'port' | 'date' | 'choice'

export type Field = {
  key: string
  label: string
  spokenLabel: string | null
  kind: FieldKind
  options: { value: string; label: string }[]
  default: string | null
  missing: string | null
  labelWhen: { field: string; labels: Record<string, string> } | null
  help: { text: string; link: string | null }[] | null
}

export function field(entry: Pick<Field, 'key' | 'label'> & Partial<Field>): Field {
  return {
    spokenLabel: null,
    kind: 'text',
    options: [],
    default: null,
    missing: null,
    labelWhen: null,
    help: null,
    ...entry,
  }
}

export function nameField(): Field {
  return field({ key: 'name', label: 'Name', missing: 'Enter a name' })
}

export function addressField(label = 'Server address'): Field {
  return field({
    key: 'address',
    label,
    missing: 'Enter the address of the server, such as https://example.com',
  })
}

export function accountField(label: string, missing: string): Field {
  return field({ key: 'account', label, missing })
}

export function secretField(label: string, missing: string): Field {
  return field({ key: 'secret', label, kind: 'secret', missing })
}

export function expiryField(label = 'Token expires (optional)'): Field {
  return field({ key: 'tokenExpiresAt', label, kind: 'date' })
}
