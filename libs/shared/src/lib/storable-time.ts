export const EARLIEST_STORABLE_TIME = new Date('0001-01-01T00:00:00.000Z');
export const LATEST_STORABLE_TIME = new Date('9999-12-31T23:59:59.999Z');

export function isStorableTime(time: Date): boolean {
  return time >= EARLIEST_STORABLE_TIME && time <= LATEST_STORABLE_TIME;
}
