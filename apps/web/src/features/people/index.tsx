import { useLayoutEffect, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { Job } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys, suggestionsKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { mergeJobSnapshot } from '../../components/jobs.ts';
import { isMaskedSingle, personLabel } from '../../components/person.ts';
import { SUGGESTION_COUNT, summarizeFacesJob, visiblePeople, type NameFilter, type PeopleSort } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';

const FILTERS: [NameFilter, string][] = [['all', '전체'], ['named', '이름 있음'], ['unnamed', '이름 없음']];
const SORTS: [PeopleSort, string][] = [['videoCount', '영상 수'], ['faceCount', '인식된 얼굴 수'], ['name', '이름 (가나다·ABC)']];
/** 목록에서 보여줄 얼굴 크기(px) */
const FACE_SIZE = 160;
const NO_FACES_JOB = summarizeFacesJob([]);

/** 주소는 한 박자 늦게 바뀐다. 입력란에 바로 연결하면 한글 조합이 끊기므로 입력값을 따로 둔다. */
function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  const applied = useRef(value);

  // 상단 메뉴나 뒤로 가기로 주소가 바뀌면 입력란도 맞춘다.
  useLayoutEffect(() => {
    if (value === applied.current) return;
    applied.current = value;
    setText(value);
  }, [value]);

  return (
    <input
      type="search"
      aria-label="이름이나 번호 검색"
      placeholder="이름이나 번호 검색"
      value={text}
      onChange={(event) => {
        applied.current = event.target.value;
        setText(event.target.value);
        onChange(event.target.value);
      }}
    />
  );
}

export function PeoplePage() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const people = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  const { data: { active, problem } = NO_FACES_JOB } = useQuery({ queryKey: queryKeys.jobs, queryFn: api.jobs, select: summarizeFacesJob });
  const analyze = useMutation({
    mutationFn: () => api.analyzePeople(),
    onSuccess: (job) => {
      client.setQueryData<Job[]>(queryKeys.jobs, (prev = []) => mergeJobSnapshot(prev, job));
      void client.invalidateQueries({ queryKey: queryKeys.jobs });
    },
  });
  const suggestions = useQuery({
    queryKey: suggestionsKey('bare', SUGGESTION_COUNT),
    queryFn: () => api.suggestions('bare', SUGGESTION_COUNT),
    placeholderData: keepPreviousData,
  });
  const name = FILTERS.find(([value]) => value === params.get('name'))?.[0] ?? 'all';
  const withMasked = params.get('masked') === '1';
  const search = params.get('q') ?? '';
  const sort = SORTS.find(([value]) => value === params.get('sort'))?.[0] ?? 'videoCount';
  const reversed = params.get('reverse') === '1';
  const order = (sort === 'name') !== reversed ? 'asc' : 'desc';
  const change = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (key === 'sort') next.delete('reverse');
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const maskedCount = people.data?.filter(isMaskedSingle).length ?? 0;
  const shown = visiblePeople(people.data ?? [], name, withMasked, { search, sort, order });
  const totals = suggestions.data?.totals;
  const suggested = totals ? totals.bare + totals.masked : 0;
  const visibleProblem = problem && !dismissed.includes(problem.id) ? problem : null;
  return (
    <div className="people">
      <header className="page-head">
        <h1>인물</h1>
        <div className="end">
          {!!people.data?.length && (
            <Link className="button" to="/people/suggestions">합치기 제안{totals && ` ${suggested.toLocaleString()}쌍`}</Link>
          )}
          <button className="primary" disabled={active !== null || analyze.isPending} onClick={() => analyze.mutate()}>
            {active?.status === 'running' ? '인물 분석 중' : active ? '인물 분석 대기 중' : '인물 분석'}
          </button>
        </div>
      </header>
      <p className="hint">얼굴이 닮은 영상을 자동으로 묶은 결과입니다. 인물을 눌러 이름을 짓거나 잘못 묶인 영상을 옮기세요.</p>
      <ErrorMessage error={analyze.error ?? people.error ?? suggestions.error} />
      {visibleProblem && (
        <div className="notice row" role="alert">
          <span>{visibleProblem.text}</span>
          <button className="end" onClick={() => setDismissed((ids) => [...ids, visibleProblem.id])}>닫기</button>
        </div>
      )}
      {people.isPending && <p className="hint">인물을 불러오는 중입니다.</p>}
      {people.data?.length === 0 && (
        <p className="empty hint">{active ? '인물을 분석하는 중입니다.' : '아직 찾은 인물이 없습니다.'}</p>
      )}
      {!!people.data?.length && (
        <>
          <div className="row filters">
            <SearchBox value={search} onChange={(value) => change('q', value || null)} />
            <div className="row">
              <select aria-label="정렬 기준" value={sort} onChange={(event) => change('sort', event.target.value === 'videoCount' ? null : event.target.value)}>
                {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <button onClick={() => change('reverse', reversed ? null : '1')}>{order === 'asc' ? '오름차순' : '내림차순'}</button>
            </div>
            <div className="row" role="group" aria-label="이름으로 거르기">
              {FILTERS.map(([value, label]) => (
                <button key={value} aria-pressed={name === value} onClick={() => change('name', value === 'all' ? null : value)}>{label}</button>
              ))}
            </div>
            {maskedCount > 0 && name !== 'named' && (
              <label>
                <input type="checkbox" checked={withMasked} onChange={(event) => change('masked', event.target.checked ? '1' : null)} />
                마스크 인물 {maskedCount.toLocaleString()}명 보기
              </label>
            )}
            <span className="count" role="status">{shown.length.toLocaleString()}명</span>
          </div>
          {shown.length === 0 && <p className="empty hint">{search.trim() ? '검색 결과가 없습니다.' : name === 'named' ? '이름을 지은 인물이 없습니다.' : '조건에 맞는 인물이 없습니다.'}</p>}
          <ul className="cards large">
            {shown.map((person) => (
              <li key={person.id}>
                <Link to={{ pathname: `/people/${person.id}`, search: params.toString() }}>
                  {person.cover && <FaceTile face={person.cover} size={FACE_SIZE} single />}
                  <strong className={person.name === null ? 'unnamed' : undefined} title={personLabel(person)}>{personLabel(person)}</strong>
                  <span className="count">영상 {person.videoCount.toLocaleString()}개</span>
                  {sort === 'faceCount' && <span className="count">얼굴 {person.faceCount.toLocaleString()}개</span>}
                  <MaskedBadge person={person} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
