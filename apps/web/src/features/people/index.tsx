import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { Job } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys, suggestionsKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { mergeJobSnapshot } from '../../components/jobs.ts';
import { isMaskedSingle, personLabel } from '../../components/person.ts';
import { SUGGESTION_COUNT, summarizeFacesJob, visiblePeople, type NameFilter } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';

const FILTERS: [NameFilter, string][] = [['all', '전체'], ['named', '이름 있음'], ['unnamed', '이름 없음']];
const NO_FACES_JOB = summarizeFacesJob([]);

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
  const change = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const maskedCount = people.data?.filter(isMaskedSingle).length ?? 0;
  const shown = visiblePeople(people.data ?? [], name, withMasked);
  const totals = suggestions.data?.totals;
  const suggested = totals ? totals.bare + totals.masked : 0;
  const visibleProblem = problem && !dismissed.includes(problem.id) ? problem : null;
  return (
    <div className="people">
      <div className="row">
        <h1>인물</h1>
        <button className="primary" disabled={active !== null || analyze.isPending} onClick={() => analyze.mutate()}>
          {active?.status === 'running' ? '인물 분석 중' : active ? '인물 분석 대기 중' : '인물 분석'}
        </button>
        {!!people.data?.length && (
          <Link className="button" to="/people/suggestions">합치기 제안{totals && ` ${suggested.toLocaleString()}쌍`}</Link>
        )}
      </div>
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
          {shown.length === 0 && <p className="empty hint">{name === 'named' ? '이름을 지은 인물이 없습니다.' : '조건에 맞는 인물이 없습니다.'}</p>}
          <ul className="cards">
            {shown.map((person) => (
              <li key={person.id}>
                <Link to={`/people/${person.id}`}>
                  {person.cover && <FaceTile face={person.cover} />}
                  <strong className={person.name === null ? 'unnamed' : undefined} title={personLabel(person)}>{personLabel(person)}</strong>
                  <span className="count">영상 {person.videoCount.toLocaleString()}개</span>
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
