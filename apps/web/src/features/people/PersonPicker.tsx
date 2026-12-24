import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Person } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { personLabel } from '../../components/person.ts';
import { visiblePeople } from './logic.ts';
import { ErrorMessage } from './parts.tsx';

interface Props {
  title: string;
  /** 고를 수 없는 인물 */
  exceptId: number;
  onPick: (person: Person) => void;
  onClose: () => void;
}

/** 얼굴을 보고 인물 하나를 고르는 창 */
export function PersonPicker({ title, exceptId, onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const people = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const word = search.trim().toLowerCase();
  const all = visiblePeople(people.data ?? [], 'all', true).filter((person) => person.id !== exceptId && personLabel(person).toLowerCase().includes(word));
  const shown = [...all.filter(({ name }) => name !== null), ...all.filter(({ name }) => name === null)];
  return (
    <dialog
      ref={dialog}
      className="picker"
      aria-labelledby="people-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="row">
        <h2 id="people-picker-title">{title}</h2>
        <button onClick={onClose}>닫기</button>
      </div>
      <input type="search" autoFocus aria-label="이름이나 번호 검색" placeholder="이름이나 번호 검색" value={search} onChange={(event) => setSearch(event.target.value)} />
      <ErrorMessage error={people.error} />
      {people.data && shown.length === 0 && <p className="hint">고를 수 있는 인물이 없습니다.</p>}
      <ul className="cards">
        {shown.map((person) => (
          <li key={person.id}>
            <button onClick={() => onPick(person)}>
              {person.cover && <FaceTile face={person.cover} />}
              <strong className={person.name === null ? 'unnamed' : undefined}>{personLabel(person)}</strong>
              <span className="count">영상 {person.videoCount.toLocaleString()}개{person.masked && ' · 마스크'}</span>
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
