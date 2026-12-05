import { AppError } from '../../plugins/errors.js';

export type LocationErrorCode =
  | 'LOCATION_UNAVAILABLE'
  | 'WEATHER_UNAVAILABLE';

export class LocationError extends AppError {
  constructor(
    readonly reason: string,
    code: LocationErrorCode = 'LOCATION_UNAVAILABLE',
    readonly attemptedIndices?: readonly number[],
  ) {
    super(503, reason, code);
  }
}
