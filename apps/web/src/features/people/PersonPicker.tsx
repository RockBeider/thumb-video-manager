import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Person } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { personLabel } from '../../components/person.ts';
import { visiblePeople } from './logic.ts';
import { ErrorMessage } from './parts.tsx';
import { PersonVideos } from './PersonVideos.tsx';

interface Props {
  /** 합칠 때 왼쪽에 고정해 둘 원본. 있으면 고른 인물의 영상을 먼저 보여준다. */
  mergeInto?: Person | undefined;
  title: string;
  /** 고를 수 없는 인물 */
  exceptId?: number;
  taggedIds?: number[];
  onCreate?: (name: string) => void;
  onPick: (person: Person) => void;
  onClose: () => void;
}

/** 얼굴을 보고 인물 하나를 고르는 창 */
export function PersonPicker({ title, mergeInto, exceptId, taggedIds, onCreate, onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const [candidate, setCandidate] = useState<Person | null>(null);
  const people = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const word = search.trim().toLowerCase();
  const all = visiblePeople(people.data ?? [], 'all', true, { search }).filter((person) => person.id !== exceptId && !taggedIds?.includes(person.id));
  const shown = [...all.filter(({ name }) => name !== null), ...all.filter(({ name }) => name === null)];
  const choices = (
    <>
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
            <button onClick={() => mergeInto ? setCandidate(person) : onPick(person)}>
              {person.cover && <FaceTile face={person.cover} />}
              <strong className={person.name === null ? 'unnamed' : undefined}>{personLabel(person)}</strong>
              <span className="count">영상 {person.videoCount.toLocaleString()}개{person.masked && ' · 마스크'}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <dialog
      ref={dialog}
      className={mergeInto ? 'picker merge-picker' : 'picker'}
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
      {mergeInto ? (
        <div className="merge-columns">
          <MergePerson person={mergeInto} original />
          {candidate ? (
            <MergePerson person={candidate}>
              <button autoFocus onClick={() => setCandidate(null)}>다시 고르기</button>
              <button className="primary" onClick={() => onPick(candidate)}>합치기</button>
            </MergePerson>
          ) : (
            <div className="merge-choices">{choices}</div>
          )}
        </div>
      ) : choices}
    </dialog>
  );
}

function MergePerson({ person, original = false, children }: { person: Person; original?: boolean; children?: ReactNode }) {
  const label = original ? '원본 인물' : '합칠 인물';
  return (
    <div className="merge-person" role="group" aria-label={label}>
      <div className="row">
        {person.cover && <FaceTile face={person.cover} size={original ? 160 : undefined} />}
        <div>
          <p className="hint">{label}</p>
          <strong>{personLabel(person)}</strong>
          <p className="count">영상 {person.videoCount.toLocaleString()}개</p>
        </div>
      </div>
      <div className="merge-list">
        <PersonVideos person={person} showPath />
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  );
}
