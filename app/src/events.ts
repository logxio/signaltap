import { OsEventTypeList } from '@evenrealities/even_hub_sdk';
export function eventTypeOf(envelope?: { eventType?: OsEventTypeList } | null): OsEventTypeList | null {
  if (!envelope) return null;
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT;
}
