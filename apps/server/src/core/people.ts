/** 영상 조회의 WHERE에 붙인다. v는 videos의 별칭이다. 없는 인물이면 아무것도 고르지 않는다. */
export function personFilter(personId: number): { sql: string; params: number[] } {
  return { sql: 'EXISTS (SELECT 1 FROM face_tracks ft WHERE ft.video_id = v.id AND ft.person_id = ?)', params: [personId] };
}
