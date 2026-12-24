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
  exceptId?: number;
  taggedIds?: number[];
  onCreate?: (name: string) => void;
  onPick: (person: Person) => void;
  onClose: () => void;
}

/** 얼굴을 보고 인물 하나를 고르는 창 */
export function PersonPicker({ title, exceptId, taggedIds, onCreate, onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const people = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const word = search.trim().toLowerCase();
  const all = visiblePeople(people.data ?? [], 'all', true).filter((person) => person.id !== exceptId && !taggedIds?.includes(person.id) && personLabel(person).toLowerCase().includes(word));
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
      <input type="search" autoFocus aria-label="이름이나 번호 검색" placeholder={onCreate ? '기존 인물 검색 또는 새 이름 입력' : '이름이나 번호 검색'} value={search} onChange={(event) => setSearch(event.target.value)} />
      {onCreate && people.data && word && !people.data.some(({ name }) => name?.toLowerCase() === word) && (
        <button className="primary" disabled={search.trim().length > 50} onClick={() => onCreate(search.trim())}>
          {search.trim().length > 50 ? '이름은 50자까지 쓸 수 있습니다.' : '새 인물로 만들어 지정'}
        </button>
      )}
      <ErrorMessage error={people.error} />
      {people.data && shown.length === 0 && <p className="hint">{onCreate ? '선택할 기존 인물이 없습니다. 새 이름을 입력해 지정할 수 있습니다.' : '고를 수 있는 인물이 없습니다.'}</p>}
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
