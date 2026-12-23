/** 라우트에서 던지면 해당 상태 코드와 {error: message}로 응답한다. */
export class HttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const notImplemented = (task: string) => new HttpError(501, `아직 구현되지 않았습니다 (${task})`);
