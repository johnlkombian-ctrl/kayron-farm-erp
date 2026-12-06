export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
export const bad = (m: string, code?: string) => new HttpError(400, m, code);
export const forbidden = (m = 'You do not have permission to do this.') => new HttpError(403, m, 'FORBIDDEN');
export const notFound = (m = 'Record not found.') => new HttpError(404, m, 'NOT_FOUND');
export const conflict = (m: string, code?: string) => new HttpError(409, m, code);
