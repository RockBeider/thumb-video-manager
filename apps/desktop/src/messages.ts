/** 서버 프로세스가 창 프로세스에 보내는 소식 */
export type ServerMessage = { type: 'ready'; url: string } | { type: 'failed'; reason: string };
