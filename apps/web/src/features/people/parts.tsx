import type { Person } from '@tvm/shared';
import './people.css';

export function ErrorMessage({ error }: { error: Error | null }) {
  return error && <p className="error" role="alert">{error.message}</p>;
}

export function MaskedBadge({ person }: { person: Person }) {
  return person.masked && <span className="badge">마스크</span>;
}
