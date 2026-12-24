/** 영상 조회의 WHERE에 붙인다. v는 videos의 별칭이다. 없는 인물이면 아무것도 고르지 않는다. */
export function personFilter(personId: number): { sql: string; params: number[] } {
  return {
    sql: `v.id IN (SELECT video_id FROM face_tracks WHERE person_id = ?
                   UNION SELECT video_id FROM video_people WHERE person_id = ?)`,
    params: [personId, personId],
  };
}
